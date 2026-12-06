"""Prepare blinded manual review sheets or aggregate completed judgments."""

import argparse
import json
import random
from pathlib import Path
from statistics import mean

from run_evals import load_dataset

CRITERIA = ("correctness", "clarity", "tab_context", "conciseness")
FLAGS = ("unsupported_claims", "incorrect_citations", "missed_context", "unnecessary_context")


def read_results(paths):
    return [json.loads(line) for path in paths for line in path.read_text().splitlines() if line.strip()]


def prepare(results):
    examples = load_dataset()
    shuffled = results.copy()
    random.Random(15).shuffle(shuffled)
    reviews = []
    for index, row in enumerate(shuffled, 1):
        if row["error"]:
            continue
        example = examples[row["example_id"]]
        reviews.append({
            "review_id": index,
            "input": example.model_dump(),
            "action": row["action"],
            "target_language": row["target_language"],
            "expected_action": row["expected_action"],
            "explanation": row["explanation"],
            "used_tab_ids": row["used_tab_ids"],
            "invalid_tab_ids": sorted(set(row["used_tab_ids"]) - {tab.tab_id for tab in example.other_tabs}),
            "scores": dict.fromkeys(CRITERIA),
            "justifications": dict.fromkeys(CRITERIA, ""),
            "flags": dict.fromkeys(FLAGS, False),
        })
    return shuffled, reviews


def aggregate(results, review_sheet):
    shuffled, expected = prepare(results)
    review_by_id = {review["review_id"]: review for review in review_sheet}
    if len(review_by_id) != len(review_sheet) or set(review_by_id) != {case["review_id"] for case in expected}:
        raise ValueError("Review IDs do not match this batch of results.")
    for case in expected:
        review = review_by_id[case["review_id"]]
        for key in ("input", "action", "target_language", "explanation", "used_tab_ids"):
            if review.get(key) != case[key]:
                raise ValueError(f"Review {case['review_id']} does not match the original input and output.")
        flags = review.get("flags", {})
        if set(flags) != set(FLAGS) or any(type(value) is not bool for value in flags.values()):
            raise ValueError(f"Review {case['review_id']} requires boolean flags.")
    groups = {}
    for review_id, row in enumerate(shuffled, 1):
        key = row["prompt_version"] or row["action"]
        group = groups.setdefault(key, {"successes": [], "failures": []})
        if row["error"]:
            group["failures"].append(row)
            continue
        review = review_by_id[review_id]
        scores = review["scores"]
        if set(scores) != set(CRITERIA) or any(type(value) is not int or not 1 <= value <= 5 for value in scores.values()):
            raise ValueError(f"Review {review_id} requires integer scores from 1 to 5.")
        notes = review["justifications"]
        if any(not isinstance(notes.get(key), str) or not notes[key].strip() for key in CRITERIA):
            raise ValueError(f"Review {review_id} requires four justifications.")
        group["successes"].append({**row, "scores": scores, "justifications": notes, "flags": review["flags"]})
    for group in groups.values():
        successes = group["successes"]
        scores = {key: mean(row["scores"][key] for row in successes) if successes else None for key in CRITERIA}
        group["summary"] = {
            **scores,
            "overall": mean(scores.values()) if successes else None,
            "average_word_count": mean(row["word_count"] for row in successes) if successes else None,
            "successful_examples": len(successes),
            "failed_examples": len(group["failures"]),
        }
    if "v1" in groups and "v2" in groups:
        baseline, candidate = (groups[version]["summary"] for version in ("v1", "v2"))
        groups["v2_minus_v1"] = {
            metric: candidate[metric] - value if value is not None and candidate[metric] is not None else None
            for metric, value in baseline.items()
        }
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "aggregate"))
    parser.add_argument("results", nargs="+", type=Path)
    parser.add_argument("--reviews", type=Path, help="Completed sheet for aggregate mode.")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    rows = read_results(args.results)
    if args.mode == "prepare":
        _, output = prepare(rows)
    else:
        if not args.reviews:
            parser.error("--reviews is required when aggregating")
        output = aggregate(rows, json.loads(args.reviews.read_text()))
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(output, file, ensure_ascii=False, indent=2)
        file.write("\n")


if __name__ == "__main__":
    main()

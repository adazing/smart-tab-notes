"""Run the existing Explain graph on synthetic, fixed evaluation examples."""

import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Literal

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "backend"))

from pydantic import BaseModel, Field, model_validator

from app.agents.explain import EXPLAIN_PROMPTS, explain_graph
from app.config import get_settings
from app.schemas import ExplainRequest, TabInput


class Page(BaseModel):
    title: str = Field(min_length=1)
    synthetic: Literal[True]
    text: str = Field(min_length=1)


class Example(BaseModel):
    id: str = Field(min_length=1)
    category: Literal["academic_paper", "technical_documentation", "news_article", "educational_resource"]
    page: Page
    selected_text: str = Field(min_length=1)
    other_tabs: list[TabInput] = Field(min_length=1, max_length=2)
    expected_key_points: list[str] = Field(min_length=1)
    related_tabs_helpful: bool
    expected_supporting_tab_ids: list[int]
    evaluation_notes: str = Field(min_length=1)

    @model_validator(mode="after")
    def validate_context(self):
        ids = {tab.tab_id for tab in self.other_tabs}
        if len(ids) != len(self.other_tabs) or not set(self.expected_supporting_tab_ids) <= ids:
            raise ValueError("Supporting tabs must refer to unique supplied tab IDs.")
        if any(not all(value.strip() for value in (tab.title, tab.url, tab.text)) for tab in self.other_tabs):
            raise ValueError("Related tabs must have a title, URL and text.")
        if not self.page.text.strip() or any(not point.strip() for point in self.expected_key_points):
            raise ValueError("Page text and key points must be present.")
        if self.related_tabs_helpful != bool(self.expected_supporting_tab_ids):
            raise ValueError("Useful context must identify at least one supporting tab.")
        self.request()
        return self

    def request(self, **action_fields):
        return ExplainRequest(
            selected_text=self.selected_text, page_text=self.page.text,
            other_tabs=self.other_tabs, **action_fields,
        )


# Eight representative requests, including relevant and irrelevant tabs.
TARGETED = {
    "summarize": [
        ("news-01", None, "Keep the storage, rising inflow and larger losses in view."),
        ("academic-07", None, "Association shrank after moisture adjustment; avoid causal claims."),
    ],
    "define": [
        ("academic-01", None, "Define the token-weighting sense of attention."),
        ("news-06", None, "Explain both meanings and why the procedure is ambiguous."),
    ],
    "translate": [
        ("technical_documentation-06", "Spanish", "Preserve both paths and the filesystem meaning of mount."),
        ("education-04", "Spanish", "Preserve x = 0 and the statement that the derivative is zero."),
    ],
    "find_in_tabs": [
        ("technical_documentation-07", None, "Identify tab 1 and explain its traffic-router relevance."),
        ("news-03", None, "Return no relevant tabs; the fares bulletin does not support the maintenance notice."),
    ],
}


def load_dataset(path=ROOT / "dataset.json"):
    examples = [Example.model_validate(row) for row in json.loads(path.read_text())]
    if len(examples) != 30 or len({example.id for example in examples}) != 30:
        raise ValueError("Expected 30 examples with unique IDs.")
    counts = Counter(example.category for example in examples)
    if sorted(counts.values()) != [7, 7, 8, 8]:
        raise ValueError("Expected four balanced source categories.")
    return {example.id: example for example in examples}


def evaluate(example, version, action="explain", language=None, expected_action=None):
    request = example.request(action=action, target_language=language)
    start = perf_counter()
    result = {
        "example_id": example.id, "prompt_version": version if action == "explain" else None,
        "action": action, "target_language": language, "expected_action": expected_action,
    }
    try:
        state = explain_graph.invoke({**request.model_dump(), "prompt_version": version})
        answer = state["explanation"].strip()
        result.update(
            explanation=answer, used_tab_ids=state["used_tab_ids"], word_count=len(answer.split()),
            error=None if answer else "EmptyResponse",
        )
    except Exception as error:
        result.update(explanation=None, used_tab_ids=[], word_count=None, error=type(error).__name__)
    result["latency_seconds"] = round(perf_counter() - start, 3)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompt-version", choices=EXPLAIN_PROMPTS, default="v1")
    parser.add_argument("--example", action="append", help="Repeat to run only selected example IDs.")
    parser.add_argument("--targeted", action="store_true", help="Run the eight new-action checks.")
    parser.add_argument("--validate-only", action="store_true")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    examples = load_dataset()
    if args.validate_only:
        print(f"Validated {len(examples)} examples.")
        return
    if args.example and set(args.example) - examples.keys():
        parser.error("Unknown example ID.")
    if args.targeted:
        cases = [(id_, action, language, expected) for action, checks in TARGETED.items()
                 for id_, language, expected in checks if not args.example or id_ in args.example]
    else:
        cases = [(id_, "explain", None, None) for id_ in dict.fromkeys(args.example or examples)]
    if not cases:
        parser.error("No cases matched.")
    settings = get_settings()
    print(f"Planned model calls: up to {len(cases)} logical requests, plus provider retries.")
    if not settings.openai_api_key.get_secret_value():
        parser.exit(1, "OPENAI_API_KEY is unavailable. No live requests were made.\n")

    now = datetime.now(timezone.utc)
    suffix = "targeted" if args.targeted else args.prompt_version
    path = args.output or ROOT / "results" / f"{now:%Y%m%dT%H%M%S%fZ}-{suffix}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    config_fields = {
        "openai_model", "openai_timeout_s", "answer_max_tokens", "page_token_budget",
        "tabs_token_budget", "per_tab_token_budget", "selection_token_budget",
    }
    model_settings = {**settings.model_dump(include=config_fields), "temperature": 0.2, "max_retries": 1}
    failures = 0
    with path.open("x", encoding="utf-8") as output:
        for id_, action, language, expected in cases:
            row = evaluate(examples[id_], args.prompt_version, action, language, expected)
            row.update(model=settings.openai_model, model_settings=model_settings, run_at=now.isoformat())
            output.write(json.dumps(row, ensure_ascii=False) + "\n")
            output.flush()
            failures += bool(row["error"])
    print(f"Saved {len(cases)} results ({failures} failed) to {path}")
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    main()

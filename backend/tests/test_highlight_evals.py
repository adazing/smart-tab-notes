import json
from pathlib import Path

import pytest
from pydantic import ValidationError

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "evals"))

import run_evals
import score_evals


def test_dataset_and_invalid_records():
    examples = run_evals.load_dataset()
    assert len(examples) == 30
    example = next(iter(examples.values())).model_dump()
    with pytest.raises(ValidationError):
        run_evals.Example.model_validate({**example, "expected_supporting_tab_ids": [999]})


def test_runner_captures_errors_and_keeps_successes(monkeypatch, tmp_path):
    def invoke(state):
        assert state["prompt_version"] == "v2"
        if "atomic" in state["selected_text"]:
            raise TimeoutError
        return {"explanation": "A test explanation.", "used_tab_ids": [1]}

    monkeypatch.setattr(run_evals.explain_graph, "invoke", invoke)
    from pydantic import SecretStr

    monkeypatch.setattr(run_evals.get_settings(), "openai_api_key", SecretStr("fake-key-unused"))
    output = tmp_path / "results.jsonl"
    monkeypatch.setattr(sys, "argv", [
        "run_evals.py", "--prompt-version", "v2",
        "--example", "academic-01", "--example", "technical_documentation-02",
        "--output", str(output),
    ])
    with pytest.raises(SystemExit, match="1"):
        run_evals.main()
    rows = [json.loads(line) for line in output.read_text().splitlines()]
    assert rows[0]["word_count"] == 3
    assert rows[1]["error"] == "TimeoutError"
    assert "fake-key-unused" not in output.read_text()
    with pytest.raises(FileExistsError):
        run_evals.main()

    _, reviews = score_evals.prepare(rows)
    assert len(reviews) == 1
    assert "prompt_version" not in reviews[0]
    with pytest.raises(ValueError, match="integer scores"):
        score_evals.aggregate(rows, reviews)
    reviews[0]["scores"] = dict(zip(score_evals.CRITERIA, (5, 4, 3, 2)))
    reviews[0]["justifications"] = dict.fromkeys(score_evals.CRITERIA, "Reviewed.")
    summary = score_evals.aggregate(rows, reviews)["v2"]["summary"]
    assert summary["overall"] == 3.5
    assert summary["successful_examples"] == summary["failed_examples"] == 1

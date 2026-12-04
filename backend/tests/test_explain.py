import pytest
from fastapi.testclient import TestClient

from app.agents import explain as explain_agent
from app.main import app

client = TestClient(app)


def test_explain_returns_explanation_and_cited_tabs(monkeypatch):
    seen_messages = []

    def fake_llm(messages):
        seen_messages.append(messages)
        return (
            "Backpropagation is how a neural network learns from its mistakes. "
            "It works out how much each weight contributed to the error [tab:7]. "
            "Made-up citations are dropped [tab:999]."
        )

    monkeypatch.setattr(explain_agent, "call_llm", fake_llm)

    resp = client.post(
        "/explain",
        json={
            "selected_text": "backpropagation",
            "page_text": "Intro text. Networks are trained with backpropagation and gradient descent. More text.",
            "other_tabs": [
                {"tab_id": 7, "title": "Gradient descent", "url": "https://example.com/gd", "text": "Gradient descent updates weights."},
                {"tab_id": 8, "title": "Empty tab", "url": "https://example.com/empty", "text": ""},
            ],
        },
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["used_tab_ids"] == [7]
    assert "[tab:" not in body["explanation"]
    assert body["explanation"].startswith("Backpropagation is how")

    # The prompt included the selection and the tab with text, not the empty one.
    prompt = seen_messages[0][-1].content
    assert "backpropagation" in prompt
    assert "[tab:7]" in prompt
    assert "[tab:8]" not in prompt


def test_health():
    assert client.get("/health").json() == {"status": "ok"}


def test_explain_answers_the_readers_question(monkeypatch):
    seen_messages = []

    def fake_llm(messages):
        seen_messages.append(messages)
        return "It means the network adjusts each weight by its share of the error."

    monkeypatch.setattr(explain_agent, "call_llm", fake_llm)

    resp = client.post(
        "/explain",
        json={
            "selected_text": "backpropagation",
            "page_text": "Networks are trained with backpropagation.",
            "question": "  Why does it need the chain rule?  ",
        },
    )

    assert resp.status_code == 200
    assert resp.json()["explanation"].startswith("It means")
    system, human = seen_messages[0]
    assert "answer a reader's question" in system.content
    assert "Why does it need the chain rule?" in human.content


@pytest.mark.parametrize("question", [None, "", "   "])
def test_a_missing_or_blank_question_explains_the_selection(monkeypatch, question):
    seen_messages = []
    monkeypatch.setattr(explain_agent, "call_llm", lambda messages: seen_messages.append(messages) or "Plain.")

    body = {"selected_text": "backpropagation"}
    if question is not None:
        body["question"] = question
    assert client.post("/explain", json=body).status_code == 200
    system, human = seen_messages[0]
    assert system.content.startswith("You explain highlighted text")
    assert "Reader's question" not in human.content


def test_question_over_the_limit_is_rejected():
    assert client.post("/explain", json={"selected_text": "x", "question": "q" * 2_001}).status_code == 422


@pytest.mark.parametrize(("action", "language", "instruction"), [
    ("explain", None, "Explain the highlighted text"),
    ("summarize", None, "Condense the selected passage"),
    ("define", None, "Define the selected word"),
    ("translate", "Spanish", "Translate only the selection into Spanish"),
    ("find_in_tabs", None, "Find information about the selection"),
])
def test_highlight_actions_route_through_the_same_graph(monkeypatch, action, language, instruction):
    def fake_llm(messages):
        assert instruction in messages[0].content
        return "An answer [tab:7] [tab:123]."

    monkeypatch.setattr(explain_agent, "call_llm", fake_llm)
    result = client.post("/explain", json={
        "selected_text": "term", "action": action, "target_language": language,
        "other_tabs": [{"tab_id": 7, "text": "Relevant term."}],
    })
    assert result.status_code == 200
    assert result.json() == {"explanation": "An answer.", "used_tab_ids": [7]}


@pytest.mark.parametrize("fields", [
    {"action": "unknown"},
    {"action": "translate"},
    {"action": "translate", "target_language": "Unsupported"},
    {"action": "define", "target_language": "Spanish"},
    {"action": "summarize", "question": "Why?"},
    {"selected_text": "   "},
])
def test_action_validation(fields):
    assert client.post("/explain", json={"selected_text": "text", **fields}).status_code == 422


def test_find_with_no_tabs_skips_the_model(monkeypatch):
    def unexpected_call(messages):
        pytest.fail("Find with no usable tabs should not call the model")

    monkeypatch.setattr(explain_agent, "call_llm", unexpected_call)
    result = client.post("/explain", json={"action": "find_in_tabs", "selected_text": "term"})
    assert result.json() == {"explanation": explain_agent.NO_RELEVANT_TABS, "used_tab_ids": []}


def test_find_requires_a_valid_source(monkeypatch):
    monkeypatch.setattr(explain_agent, "call_llm", lambda _: "I found it [tab:123].")
    result = client.post("/explain", json={
        "action": "find_in_tabs", "selected_text": "term",
        "other_tabs": [{"tab_id": 7, "text": "Irrelevant content."}],
    })
    assert result.json() == {"explanation": explain_agent.NO_RELEVANT_TABS, "used_tab_ids": []}


def test_prompt_versions_and_production_default():
    default, user = explain_agent.build_messages({"selected_text": "term"})
    baseline, _ = explain_agent.build_messages({"selected_text": "term", "prompt_version": "v1"})
    candidate, candidate_user = explain_agent.build_messages({"selected_text": "term", "prompt_version": "v2"})
    assert default.content == baseline.content == explain_agent.SYSTEM_PROMPT
    assert candidate.content != baseline.content
    assert user.content == candidate_user.content

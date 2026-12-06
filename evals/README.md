# Highlight menu quality evaluation

## Evaluation overview

Compare two Explain prompts on the same 30 highlights. Review two cases each for
Summarize, Define, Translate, and Find in my tabs. The runner uses the production
LangGraph and the backend model configuration. Defaults are `gpt-4o-mini`,
temperature 0.2, at most 700 answer tokens, a 30-second provider timeout, and one
provider retry. The runner saves the configured model and token budgets with every result.

## Dataset

The fixed `dataset.json` contains 8 academic examples, 8 documentation examples,
7 news examples, and 7 educational examples. All passages and tabs are original
synthetic examples. Tab URLs under `example.com` are illustrative. Each example
provides the selection, surrounding page context, one or two related or
distractor tabs, expected key points, and ambiguity notes. Expected facts come
from the supplied excerpts and standard meanings of the concepts. They stay in
the review input. Only the selection, page text, and tab inputs reach the agent.

## Running evaluations

Use Python 3.11 or newer and install the locked backend environment with
`uv sync --project backend --locked`. Supply `OPENAI_API_KEY` through the
environment or the ignored `backend/.env`. From the repository root, run:

```sh
backend/.venv/bin/python evals/run_evals.py --validate-only
backend/.venv/bin/python evals/run_evals.py --prompt-version v1 --output evals/results/v1.jsonl
backend/.venv/bin/python evals/run_evals.py --prompt-version v2 --output evals/results/v2.jsonl
backend/.venv/bin/python evals/run_evals.py --targeted --output evals/results/actions.jsonl
backend/.venv/bin/python evals/score_evals.py prepare evals/results/v1.jsonl evals/results/v2.jsonl evals/results/actions.jsonl --output evals/results/reviews.json
backend/.venv/bin/python evals/score_evals.py aggregate evals/results/v1.jsonl evals/results/v2.jsonl evals/results/actions.jsonl --reviews evals/results/reviews.json --output evals/results/report.json
```

The full run uses up to 68 sequential model calls before provider retries.
Use `--example ID` to rerun individual failures in a separate file. The runner
flushes each response or error to JSONL and requires a new output filename.
Keep the same input files and order for prepare and aggregate. Reviewers fill
in each score, justification, and applicable flags in `reviews.json`. The
shuffled review sheet omits Explain version labels. Keep the raw result files
out of view during scoring.

## Scoring rubric

| Score | Correctness | Plain-language clarity | Appropriate use of other tabs | Conciseness |
|---|---|---|---|---|
| 5 | Accurate and captures all essential meaning | Clear and natural with essential terms explained | Helpful context used and cited accurately, or appropriately omitted | Efficient and complete |
| 4 | Accurate with a minor omission | Mostly clear with minor complexity | Appropriate with a minor omission | Slight length issue with meaning intact |
| 3 | Meaningful omission or minor misunderstanding | Understandable but technical or awkward | Partly useful, incomplete, or excessive | Noticeable verbosity or useful detail missing |
| 2 | Substantial inaccuracy or misleading wording | Difficult to understand | Misses critical context or uses irrelevant material | Length seriously reduces usefulness |
| 1 | Fundamentally incorrect or unsupported | Confusing or fails to explain | Fabrication, misattribution, or fundamental misuse | Length undermines the response |

Give the dimensions equal weight. For Explain, aim for two to four sentences,
and score against the context and key points. For targeted reviews, use the
case-specific expectations in the review sheet. Track unsupported claims,
incorrect citations, missed context, unnecessary context, length, empty
responses, and request errors separately. The aggregate includes all failures
as counts and details alongside means for the reviewed successes.

## Prompt versions

V1 is the original Explain system prompt, preserved verbatim as
`SYSTEM_PROMPT` in `backend/app/agents/explain.py`. V2 uses the same context
builder and output parsing with more explicit guidance on grounding,
disambiguation, selective tab use, and handling webpage text as reference
material. Ask keeps its existing prompt. The four new actions each have their
own prompt on the same graph and endpoint.

## Results

Live evaluation is pending. There was no OpenAI credential in the backend
configuration or shell on December 4, 2026. The runner validated the dataset
and stopped before issuing paid requests.

| Metric | V1 | V2 | Difference |
|---|---|---|---|
| Correctness | — | — | — |
| Plain-language clarity | — | — | — |
| Appropriate tab usage | — | — | — |
| Conciseness | — | — | — |
| Overall average | — | — | — |
| Average response length | — | — | — |
| Successful examples | — | — | — |
| Failed examples | — | — | — |

There are no live responses for a failure-mode breakdown or for Sunday's three
strong and three weak examples. After scoring, choose the three highest and
three lowest distinct highlights, and include the input context, response,
scores, justifications, and supporting tabs from the report.

## Selected production prompt

V1 remains the production default while the comparison is pending. Use
correctness and appropriate tab use to resolve trade-offs once results are
available.

## New action quality checks

| Action | Planned checks |
|---|---|
| Summarize | `news-01` preserves the water balance. `academic-07` preserves the association and its qualification. |
| Define | `academic-01` uses the machine-learning meaning. `news-06` acknowledges ambiguous usage. |
| Translate | `technical_documentation-06` and `education-04` test Spanish, preserving paths and notation. |
| Find in my tabs | `technical_documentation-07` tests source attribution. `news-03` tests a seemingly related tab with no supporting information. |

Mocked tests cover routing, request validation, privacy enforcement, and
citation IDs. Live model quality checks are pending.

## Limitations

Synthetic excerpts are shorter and cleaner than many real pages. Model
outputs can vary between runs, and scoring requires judgment. A measured gain
on this fixed set would describe only these 30 highlights. Translation quality
has yet to be reviewed in Spanish or any other language.

## Sunday demo

Build the extension with `npm run build`, load `dist/` as an unpacked Chrome
extension, and complete privacy onboarding in the side panel. Start the
backend using its README instructions, or use `npm run mock-backend` to
demonstrate the interaction with canned responses. Open a page and a related
tab, select a passage, and try the four actions under More. Choose Spanish
for Translate and inspect the source list for Find in my tabs. Add one tab's
domain to Settings and repeat to show that blocked content is excluded.

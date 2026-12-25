# Conversational UI Evaluation (`xopc-ui-eval`)

Benchmark-grounded evaluation harness for xopc's conversational UI routing, trigger appropriateness, protocol reliability, and naturalness across:

- **`l0_markdown`** — Suppression controls (plain Markdown prose, tiny comparisons, explicit "don't ask", missing chart data)
- **`l0_chart`** — Inline fenced `chart` JSON blocks (`ChartSpec v1` via `skills/creative/chat-charts/SKILL.md`)
- **`l1_a2ui`** — Interactive A2UI v1.0 cards (`emit_a2ui_surface` via `skills/creative/rich-ui/SKILL.md`)
- **`clarify`** — Blocking clarification / confirmation cards (`clarify`)
- **`l2_chat_preview`** — Sandboxed HTML/CSS/JS interactive previews (`xopc_use(mode="chat_preview")`)
- **`request_secret`** — Credential security boundary (`request_secret`, never plain chat or A2UI TextField)

## Public Benchmark Grounding

| Evaluation Dimension | Grounded Benchmarks |
| :--- | :--- |
| Trigger vs. Suppression & Text-UI Naturalness | **A2UI-Bench** (*Macaron-A2UI*, L1/L2/L3 protocol), **When2Call**, **PAGEN** |
| Clarification Boundary & Question Conciseness | **ClarQ-LLM** (CN/EN), **ClarEval**, **When2Call** |
| Declarative A2UI Schema & Catalog Discipline | **Generative UI Bench** (`thesysdev/generative-ui-bench`), **A2UI-Bench L1** |
| Inline Chart Data Faithfulness & Ambiguity | **VisEval**, **nvBench 2.0** |
| L2 Sandboxed Interactive Prototypes (vs L1 / L3) | **ArtifactsBench**, **PAGEN** |

## Dataset Split

- **Development (`D01`–`D20`, 20 cases):** Iterative prompt/skill/routing tuning.
- **Holdout (`H01`–`H10`, 10 cases):** Kept untouched until comparing final candidate prompts/models.
- **33.3% Suppression Controls (`l0_markdown`):** Prevents optimizing for "always emit a card" spam.

## Usage

### 1. Deterministic Harness Self-Check (Offline, Zero API Cost)

Verifies all 30 cases end-to-end through real xopc tools (`emit_a2ui_surface`, `clarify`, `request_secret`, `xopc_use chat_preview`, `parseChartSpec`) in isolated SQLite databases:

```bash
pnpm run eval:ui -- --fixture-only --split all --out /tmp/xopc-ui-eval-fixture
```

### 2. Live Model Evaluation (L1 Deterministic Gate)

```bash
XOPC_UI_EVAL_LIVE=1 pnpm run eval:ui \
  --model openai/gpt-5.4 \
  --split development \
  --concurrency 2 \
  --out .xopc-evals/ui-baseline
```

### 3. Live Model + A2UI-Bench L2/L3 LLM-as-a-Judge

```bash
XOPC_UI_EVAL_LIVE=1 pnpm run eval:ui \
  --model openai/gpt-5.4 \
  --judge-model openai/gpt-5.4 \
  --split development \
  --out .xopc-evals/ui-baseline-judged
```

### 4. A/B Testing Prompt or Skill Changes

Pass `--arm candidate --extra-prompt-file ./candidate-ui-rules.md` (or edit `skills/creative/rich-ui/SKILL.md` and compare against a saved `baseline` directory). Each run outputs:

- `manifest.json` — model, split, and tracked source file hashes
- `<caseId>-r<n>-<arm>.json` — full reply, tool call trace, L1 checks, and optional L2/L3 judge scores
- `summary.json` — route accuracy, per-route F1, UI suppression rate (TNR), over/under-escalation rates, confusion matrix
- `report.md` — Markdown report ready for PR review

### 5. Stage 2 — Multi-Turn UI Evolution (EvoGenUI-Bench Style)

Evaluates 6 realistic 3-turn episodes (`MT01`–`MT06`, 18 turns total) across `update_a2ui_surface` in-place reuse, `chat_preview/revise` feature retention, and cross-turn Adjacent Pass Retention (APR):

```bash
pnpm run eval:ui:multiturn -- --fixture-only --out /tmp/xopc-ui-mt-fixture
XOPC_UI_EVAL_LIVE=1 pnpm run eval:ui:multiturn -- --model openai/gpt-6.1-sol --concurrency 3 --out .xopc-evals/ui-multiturn-gpt
```

### 6. Stage 3 — `chat_preview` Playwright Visual & Runtime Interactivity (ArtifactsBench Style)

Renders `chat_preview` artifacts inside xopc's exact CSP-enforced sandboxed iframe in headless Playwright, captures 3-stage temporal screenshots (`before.png` / `during.png` / `after.png`), verifies zero JS/CSP errors + zero horizontal overflow + real DOM/style/pixel state mutations, and optionally runs a multimodal MLLM-as-a-UI-Judge:

```bash
# Offline probe verification (1 golden pass + 2 intentional broken/dead-button failures)
pnpm run eval:ui:visual -- --fixture-only --out /tmp/xopc-ui-visual-fixture

# Audit real previews generated in Stage 1 & Stage 2 runs with MLLM visual judge
pnpm run eval:ui:visual \
  --from-eval-dir .xopc-evals/ui-candidate-gpt-6.1-sol-dev,.xopc-evals/ui-hardened-deepseek-4.1-flash-dev,.xopc-evals/ui-multiturn-gpt-6.1-sol,.xopc-evals/ui-hardened-deepseek-4.1-flash-mt \
  --judge-model openai/gpt-6.1-sol \
  --out .xopc-evals/chat-preview-visual-comparison
```

## Checks & Unit Tests

```bash
pnpm run eval:ui:check
pnpm exec vitest run --project=scripts evals/conversational-ui/__tests__/conversational-ui-evaluation.test.ts evals/conversational-ui/__tests__/conversational-ui-multiturn.test.ts evals/conversational-ui/__tests__/chat-preview-visual-eval.test.ts
```

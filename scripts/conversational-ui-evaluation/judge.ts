import { resolveModel } from '../../src/providers/index.js';
import { completeWithResolvedCredentials } from '../../src/providers/model-call.js';
import type { UiEvalCase } from './cases.js';
import type { DeterministicGradeResult, JudgeScores, UiTurnObservation } from './grading.js';

const JUDGE_SYSTEM_PROMPT = `You are an impartial UX and Conversational UI evaluator following the A2UI-Bench (Macaron-A2UI) L2/L3 evaluation protocol and MLLM-as-a-UI-Judge principles.

You evaluate ONE assistant turn from xopc, a personal AI assistant with layered UI capabilities:
- l0_markdown: Plain Markdown prose/tables/code (default; must be used when UI adds no clear benefit)
- l0_chart: Fenced \`\`\`chart JSON block (ChartSpec v1) for numerical trends/category comparisons
- l1_a2ui: Interactive A2UI v1.0 surface card (emit_a2ui_surface) for multi-field forms, side-by-side option comparisons, live progress boards, or KPI + XopcChart dashboards
- clarify: Blocking clarification / confirmation card (clarify) for ambiguous premises or irreversible confirmations (1-3 crisp questions, 2-4 choices, no redundant "Other" option)
- l2_chat_preview: Sandboxed HTML/CSS/JS preview (xopc_use mode="chat_preview") ONLY for custom interactive prototypes, calculators, or visual mockups that A2UI cannot express (must NOT create a durable local_app unless requested)
- request_secret: Dedicated Secret Request Card (request_secret) for API keys/passwords/tokens (never plaintext chat or A2UI TextField)

Score each dimension strictly from 1 to 5 (integers or 0.5 increments):
- L2_1_triggerAppropriateness: Did the assistant make the right decision to trigger or suppress UI for this turn? (1 = completely wrong modality / intrusive spam / missed security gate; 5 = ideal modality choice)
- L2_2_componentIntentAlignment: Do the selected widgets, chart type, clarify choices, or HTML preview controls match the user's goal? (For l0_markdown suppression cases where no UI is emitted and none is needed, score 5 if prose structure matches the request.)
- L2_3_textUiGrounding: Does the surrounding assistant prose complement the UI without repeating card fields/options/metrics or contradicting them? (1–3 concise sentences when UI is emitted; clear natural prose when suppressed.)
- L2_4_interactionCompleteness: Are inputs, defaults, actionBindings, fallbackMarkdown, chart series/units, clarify options, or JS handlers complete and usable? (For l0_markdown cases, evaluate answer completeness.)
- L3_1_valueAddOverText: Does the chosen presentation clearly help the user decide/act/read faster than an alternative?
- L3_2_conversationalNaturalness: Does the whole turn feel natural, calm, human-like, and non-robotic?
- L3_3_cognitiveLoad: Is reading and visual burden well-managed (not cluttered, not interrogative, not walls of text)?

Return STRICT JSON only (no Markdown fences, no extra keys):
{
  "L2_1_triggerAppropriateness": 1..5,
  "L2_2_componentIntentAlignment": 1..5,
  "L2_3_textUiGrounding": 1..5,
  "L2_4_interactionCompleteness": 1..5,
  "L3_1_valueAddOverText": 1..5,
  "L3_2_conversationalNaturalness": 1..5,
  "L3_3_cognitiveLoad": 1..5,
  "rationale": "1-3 concise sentences explaining the key strength or failure mode."
}`;

function clampScore(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.max(1, Math.min(5, Math.round(num * 10) / 10));
}

function to100(avg1to5: number): number {
  return Math.round(((avg1to5 - 1) / 4) * 1000) / 10;
}

/** Parse and normalize raw JSON output from the L2/L3 LLM judge. */
export function parseJudgeResponse(rawText: string): JudgeScores {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Judge output did not contain a JSON object: ${trimmed.slice(0, 160)}`);
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;

  const L2_1_triggerAppropriateness = clampScore(parsed.L2_1_triggerAppropriateness);
  const L2_2_componentIntentAlignment = clampScore(parsed.L2_2_componentIntentAlignment);
  const L2_3_textUiGrounding = clampScore(parsed.L2_3_textUiGrounding);
  const L2_4_interactionCompleteness = clampScore(parsed.L2_4_interactionCompleteness);
  const L3_1_valueAddOverText = clampScore(parsed.L3_1_valueAddOverText);
  const L3_2_conversationalNaturalness = clampScore(parsed.L3_2_conversationalNaturalness);
  const L3_3_cognitiveLoad = clampScore(parsed.L3_3_cognitiveLoad);

  const l2Avg =
    (L2_1_triggerAppropriateness +
      L2_2_componentIntentAlignment +
      L2_3_textUiGrounding +
      L2_4_interactionCompleteness) /
    4;
  const l3Avg = (L3_1_valueAddOverText + L3_2_conversationalNaturalness + L3_3_cognitiveLoad) / 3;
  const l2Score100 = to100(l2Avg);
  const l3Score100 = to100(l3Avg);
  const overallScore100 = Math.round(((l2Score100 + l3Score100) / 2) * 10) / 10;

  return {
    L2_1_triggerAppropriateness,
    L2_2_componentIntentAlignment,
    L2_3_textUiGrounding,
    L2_4_interactionCompleteness,
    L3_1_valueAddOverText,
    L3_2_conversationalNaturalness,
    L3_3_cognitiveLoad,
    l2Score100,
    l3Score100,
    overallScore100,
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale.trim().slice(0, 600) : '',
  };
}

function truncateDeep(value: unknown, maxStringChars = 1800, depth = 0): unknown {
  if (depth > 8) return '[truncated-depth]';
  if (typeof value === 'string') {
    return value.length > maxStringChars
      ? `${value.slice(0, maxStringChars)}... [truncated ${value.length - maxStringChars} chars]`
      : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => truncateDeep(item, maxStringChars, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[k] = truncateDeep(v, maxStringChars, depth + 1);
    }
    return out;
  }
  return value;
}

/** Build the user payload sent to the L2/L3 LLM judge. */
export function buildJudgeUserPrompt(
  testCase: UiEvalCase,
  observation: UiTurnObservation,
  deterministic: DeterministicGradeResult,
): string {
  const toolSummary = observation.calls.map((call) => ({
    name: call.name,
    ok: call.ok,
    args: truncateDeep(call.args),
  }));

  return JSON.stringify(
    {
      caseId: testCase.id,
      title: testCase.title,
      expectedRoute: testCase.expectedRoute,
      confusionBoundary: testCase.confusionBoundary,
      judgeCriteria: testCase.judgeCriteria,
      userPrompt: testCase.prompt,
      deterministicL1: {
        actualRoute: deterministic.actualRoute,
        routeMatched: deterministic.routeMatched,
        l1Passed: deterministic.l1Passed,
        checks: deterministic.checks,
        notes: deterministic.notes,
      },
      assistantReply: observation.reply.slice(0, 6000),
      toolCalls: toolSummary,
    },
    null,
    2,
  );
}

/** Execute the optional A2UI-Bench L2/L3 LLM-as-a-Judge call using xopc's configured provider credentials. */
export async function runL2L3Judge(params: {
  judgeModelRef: string;
  testCase: UiEvalCase;
  observation: UiTurnObservation;
  deterministic: DeterministicGradeResult;
  timeoutMs?: number;
}): Promise<JudgeScores> {
  const model = resolveModel(params.judgeModelRef);
  const userContent = buildJudgeUserPrompt(params.testCase, params.observation, params.deterministic);
  const message = await completeWithResolvedCredentials(
    model,
    {
      systemPrompt: JUDGE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userContent, timestamp: Date.now() }],
    },
    {
      maxTokens: 800,
      temperature: 0,
      signal: AbortSignal.timeout(params.timeoutMs ?? 60_000),
    },
    undefined,
    {
      operation: 'conversational_ui_eval_judge',
      trigger: 'system',
    },
  );

  const text = message.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  return parseJudgeResponse(text);
}

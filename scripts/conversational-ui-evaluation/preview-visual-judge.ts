import { readFileSync } from 'node:fs';

import { resolveModel } from '../../src/providers/index.js';
import { completeWithResolvedCredentials } from '../../src/providers/model-call.js';
import type { PreviewArtifactInput, PreviewProbeResult } from './preview-probe.js';

export interface VisualJudgeResult {
  V1_visualHierarchyAndAesthetics: number;
  V2_requirementFidelity: number;
  V3_interactiveStateTransition: number;
  V4_layoutIntegrityAndResponsiveness: number;
  V5_delightAndUsability: number;
  overallScore100: number;
  checklistResults: Array<{ item: string; passed: boolean }>;
  critique: string;
}

const VISUAL_JUDGE_SYSTEM_PROMPT = `You are a strict Multimodal UI/UX Judge following ArtifactsBench and MLLM-as-a-UI-Judge protocols.

You are given THREE temporal screenshots of an interactive HTML/CSS/JS chat preview rendered inside a sandboxed chat card iframe:
1. BEFORE (initial rendered state)
2. DURING (immediately after scripted interaction #1)
3. AFTER (immediately after scripted interaction #2)

You are also given the original user prompt, runtime probe telemetry (JS/CSP errors, overflow, DOM deltas), and a per-artifact checklist.

Score each dimension strictly from 1 to 5 (integers or 0.5 increments):
- V1_visualHierarchyAndAesthetics: visual clarity, typography, spacing, color harmony, contrast, and polish
- V2_requirementFidelity: every user-requested control, display, mode, or calculation is visibly present and accurate
- V3_interactiveStateTransition: comparing BEFORE -> DURING -> AFTER screenshots, interactive state visibly updates cleanly without glitches or frozen/dead UI
- V4_layoutIntegrityAndResponsiveness: fits cleanly inside the chat card frame with no clipped text, overlapping elements, broken alignment, or awkward horizontal overflow
- V5_delightAndUsability: immediately intuitive and genuinely pleasant to use compared to a raw unstyled HTML mockup

Return STRICT JSON only (no Markdown fences, no extra keys):
{
  "V1_visualHierarchyAndAesthetics": 1..5,
  "V2_requirementFidelity": 1..5,
  "V3_interactiveStateTransition": 1..5,
  "V4_layoutIntegrityAndResponsiveness": 1..5,
  "V5_delightAndUsability": 1..5,
  "checklistResults": [
    { "item": "...", "passed": true }
  ],
  "critique": "2-3 concise sentences highlighting visual strengths and concrete UI/interaction defects."
}`;

function clamp(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(5, Math.round(n * 10) / 10));
}

export function parseVisualJudgeResponse(rawText: string): VisualJudgeResult {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Visual judge did not return JSON: ${trimmed.slice(0, 160)}`);
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;

  const V1 = clamp(parsed.V1_visualHierarchyAndAesthetics);
  const V2 = clamp(parsed.V2_requirementFidelity);
  const V3 = clamp(parsed.V3_interactiveStateTransition);
  const V4 = clamp(parsed.V4_layoutIntegrityAndResponsiveness);
  const V5 = clamp(parsed.V5_delightAndUsability);
  const avg = (V1 + V2 + V3 + V4 + V5) / 5;
  const overallScore100 = Math.round(((avg - 1) / 4) * 1000) / 10;

  const checklistResults = Array.isArray(parsed.checklistResults)
    ? parsed.checklistResults
        .filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object')
        .map((x) => ({ item: String(x.item ?? ''), passed: Boolean(x.passed) }))
        .filter((x) => x.item.length > 0)
    : [];

  return {
    V1_visualHierarchyAndAesthetics: V1,
    V2_requirementFidelity: V2,
    V3_interactiveStateTransition: V3,
    V4_layoutIntegrityAndResponsiveness: V4,
    V5_delightAndUsability: V5,
    overallScore100,
    checklistResults,
    critique: typeof parsed.critique === 'string' ? parsed.critique.trim().slice(0, 700) : '',
  };
}

/** Run checklist-guided multimodal MLLM-as-a-Judge across the 3 temporal PNG screenshots. */
export async function runVisualPreviewJudge(params: {
  judgeModelRef: string;
  artifact: PreviewArtifactInput;
  probe: PreviewProbeResult;
  timeoutMs?: number;
}): Promise<VisualJudgeResult> {
  const model = resolveModel(params.judgeModelRef);
  const beforeB64 = readFileSync(params.probe.screenshots.beforePath).toString('base64');
  const duringB64 = readFileSync(params.probe.screenshots.duringPath).toString('base64');
  const afterB64 = readFileSync(params.probe.screenshots.afterPath).toString('base64');

  const meta = JSON.stringify(
    {
      id: params.artifact.id,
      modelRef: params.artifact.modelRef,
      title: params.artifact.title,
      userPrompt: params.artifact.prompt,
      checklist: params.artifact.checklist,
      runtimeTelemetry: {
        errors: params.probe.errors,
        metrics: params.probe.metrics,
        interactions: params.probe.interactions,
        deterministicChecks: params.probe.checks,
      },
    },
    null,
    2,
  );

  const message = await completeWithResolvedCredentials(
    model,
    {
      systemPrompt: VISUAL_JUDGE_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: `Artifact context & runtime telemetry:\n${meta}\n\nImage 1: BEFORE (initial state)` },
            { type: 'image', mimeType: 'image/png', data: beforeB64 },
            { type: 'text', text: `Image 2: DURING (after: ${params.probe.interactions[0]?.action ?? 'n/a'})` },
            { type: 'image', mimeType: 'image/png', data: duringB64 },
            { type: 'text', text: `Image 3: AFTER (after: ${params.probe.interactions[1]?.action ?? 'n/a'})` },
            { type: 'image', mimeType: 'image/png', data: afterB64 },
          ],
          timestamp: Date.now(),
        },
      ],
    },
    {
      maxTokens: 900,
      temperature: 0,
      signal: AbortSignal.timeout(params.timeoutMs ?? 90_000),
    },
    undefined,
    {
      operation: 'conversational_ui_visual_judge',
      trigger: 'system',
    },
  );

  const text = message.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  return parseVisualJudgeResponse(text);
}

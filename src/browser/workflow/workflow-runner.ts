import type { BrowserControlError, BrowserObservation } from '@xopcai/browser-control-contract';

import { formatBrowserObservation } from '../observation/format.js';
import type { BrowserRuntime } from '../runtime/browser-runtime.js';
import type { BrowserWorkflowRecord, BrowserWorkflowStore } from './workflow-store.js';

const NON_HEALABLE_CODES = new Set<BrowserControlError['code']>([
  'BLOCKED_URL',
  'POLICY_REQUIRES_USER',
  'ABORTED',
  'DRIVER_UNAVAILABLE',
]);

export interface BrowserWorkflowHealContext {
  workflow: BrowserWorkflowRecord;
  errorCode: BrowserControlError['code'] | 'VALIDATION_FAILED';
  errorMessage: string;
  lastObservation?: BrowserObservation;
  params?: Record<string, unknown>;
  healPrompt: string;
}

export interface BrowserWorkflowHealResult {
  summary: string;
  repairedCode?: string;
  value?: unknown;
  conversationId?: string;
  model?: string;
}

export interface RunBrowserWorkflowParams {
  workflowId: string;
  store: BrowserWorkflowStore;
  runtime: BrowserRuntime;
  taskKey: string;
  params?: Record<string, unknown>;
  /** Close the browser session when finished (recommended for headless scheduled Automations). */
  closeSessionOnFinish?: boolean;
  /** Optional LLM self-heal handler invoked ONLY when deterministic replay fails with a healable error. */
  selfHeal?: (context: BrowserWorkflowHealContext) => Promise<BrowserWorkflowHealResult | null>;
  signal?: AbortSignal;
}

export interface RunBrowserWorkflowOutcome {
  ok: boolean;
  mode: 'cache_hit' | 'self_healed' | 'blocked' | 'failed';
  workflowId: string;
  workflowVersion?: number;
  llmTokensUsed: 0 | 'healed';
  value?: unknown;
  logs?: string[];
  summary: string;
  stepsExecuted?: number;
  durationMs: number;
  errorCode?: BrowserControlError['code'] | 'VALIDATION_FAILED' | 'NOT_FOUND';
  errorMessage?: string;
  observation?: BrowserObservation;
  conversationId?: string;
  model?: string;
}

function validateWorkflowValue(
  workflow: BrowserWorkflowRecord,
  value: unknown,
): string | null {
  if (workflow.expectNonEmpty) {
    if (value === undefined || value === null) {
      return 'Cached workflow returned empty/undefined value (expectNonEmpty=true).';
    }
    if (typeof value === 'string' && value.trim().length === 0) {
      return 'Cached workflow returned empty string (expectNonEmpty=true).';
    }
    if (Array.isArray(value) && value.length === 0) {
      return 'Cached workflow returned empty array (expectNonEmpty=true).';
    }
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length === 0) {
      return 'Cached workflow returned empty object (expectNonEmpty=true).';
    }
  }
  if (workflow.expectKeys && workflow.expectKeys.length > 0) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return `Cached workflow expected an object containing keys [${workflow.expectKeys.join(', ')}].`;
    }
    const rec = value as Record<string, unknown>;
    const missing = workflow.expectKeys.filter((key) => {
      const v = rec[key];
      return v === undefined || v === null || (typeof v === 'string' && v.trim().length === 0);
    });
    if (missing.length > 0) {
      return `Cached workflow result is missing required key(s): ${missing.join(', ')}.`;
    }
  }
  return null;
}

function formatValueSummary(workflow: BrowserWorkflowRecord, value: unknown): string {
  if (value === undefined) return `Workflow "${workflow.name}" (v${workflow.version}) completed.`;
  if (typeof value === 'string') return value.slice(0, 4_000);
  try {
    const json = JSON.stringify(value, null, 2);
    return json.length <= 4_000 ? json : `${json.slice(0, 3_980)}\n…`;
  } catch {
    return String(value).slice(0, 4_000);
  }
}

export function buildWorkflowHealPrompt(params: {
  workflow: BrowserWorkflowRecord;
  errorCode: string;
  errorMessage: string;
  lastObservation?: BrowserObservation;
  runtimeParams?: Record<string, unknown>;
}): string {
  const { workflow, errorCode, errorMessage, lastObservation, runtimeParams } = params;
  return [
    `A cached deterministic browser workflow failed and needs self-healing.`,
    '',
    `## Workflow Metadata`,
    `- Workflow ID: \`${workflow.id}\` (current version: v${workflow.version})`,
    `- Name: ${workflow.name}`,
    `- Goal: ${workflow.goal}`,
    `- Start URL: ${workflow.startUrl}`,
    ...(workflow.expectKeys?.length ? [`- Required return keys: ${workflow.expectKeys.join(', ')}`] : []),
    ...(runtimeParams && Object.keys(runtimeParams).length > 0 ? [`- Runtime params (\`state.params\`): ${JSON.stringify(runtimeParams)}`] : []),
    '',
    `## Replay Failure`,
    `- Error: [${errorCode}] ${errorMessage}`,
    '',
    `## Previous Cached Script`,
    '```js',
    workflow.code,
    '```',
    ...(lastObservation ? [
      '',
      `## Last Observed Page State`,
      formatBrowserObservation(lastObservation),
    ] : []),
    '',
    `## Self-Healing Instructions`,
    `1. Inspect the live page (${workflow.startUrl}) using \`browser_use\` (\`observe\`, \`query_dom\`, or \`network\`) to identify what changed (selectors, layout, URL, or API structure).`,
    `2. Write and verify an updated, self-contained deterministic \`run_script\` that accomplishes the goal above (starting from \`await browser.navigate(${JSON.stringify(workflow.startUrl)})\` and returning the structured JSON result).`,
    `3. Once verified, persist the repaired script by calling \`browser_use\` with \`action="workflow"\`, \`operation="save"\`, \`workflowId=${JSON.stringify(workflow.id)}\`, \`goal=${JSON.stringify(workflow.goal)}\`, \`startUrl=${JSON.stringify(workflow.startUrl)}\`, and the repaired \`code\`.`,
    `4. Never bypass CAPTCHAs, login walls, or payment confirmations — if blocked by one, stop and report it honestly without saving a broken script.`,
    `5. Return the verified result concisely.`,
  ].join('\n');
}

function wrapWorkflowCodeWithParams(code: string, params?: Record<string, unknown>): string {
  if (!params || Object.keys(params).length === 0) return code;
  const serialized = JSON.stringify(params);
  return `state.params = ${serialized};\nconst params = state.params;\n${code}`;
}

/**
 * Execute a saved browser workflow deterministically (0 LLM tokens).
 * When replay fails due to site/selector drift (never on security/payment blocks),
 * optionally invokes LLM self-healing and persists the repaired workflow version.
 */
export async function runBrowserWorkflow(params: RunBrowserWorkflowParams): Promise<RunBrowserWorkflowOutcome> {
  const startedAt = Date.now();
  const workflow = params.store.get(params.workflowId);
  if (!workflow) {
    return {
      ok: false,
      mode: 'failed',
      workflowId: params.workflowId,
      llmTokensUsed: 0,
      summary: `Browser workflow "${params.workflowId}" was not found.`,
      durationMs: Date.now() - startedAt,
      errorCode: 'NOT_FOUND',
      errorMessage: `Browser workflow "${params.workflowId}" does not exist.`,
    };
  }

  let failureCode: BrowserControlError['code'] | 'VALIDATION_FAILED' | undefined;
  let failureMessage = '';
  let lastObservation: BrowserObservation | undefined;

  try {
    // Phase 1: Zero-token deterministic replay via sandboxed BrowserScriptRepl.
    const execCode = wrapWorkflowCodeWithParams(workflow.code, params.params);
    const replay = await params.runtime.execute(
      params.taskKey,
      {
        action: 'run_script',
        code: execCode,
        ...(workflow.timeoutMs ? { timeoutMs: workflow.timeoutMs } : {}),
      },
      params.signal,
    );

    if (replay.ok) {
      const value = replay.receipt.scriptResult?.value;
      const validationErr = validateWorkflowValue(workflow, value);
      if (!validationErr) {
        const durationMs = Date.now() - startedAt;
        const summary = formatValueSummary(workflow, value);
        params.store.recordRun(workflow.id, {
          status: 'succeeded',
          durationMs,
          valuePreview: summary,
        });
        return {
          ok: true,
          mode: 'cache_hit',
          workflowId: workflow.id,
          workflowVersion: workflow.version,
          llmTokensUsed: 0,
          value,
          logs: replay.receipt.scriptResult?.logs,
          summary,
          stepsExecuted: replay.receipt.scriptResult?.stepsExecuted ?? 0,
          durationMs,
          observation: replay.receipt.observation,
        };
      }
      failureCode = 'VALIDATION_FAILED';
      failureMessage = validationErr;
      lastObservation = replay.receipt.observation;
    } else {
      failureCode = replay.error.code;
      failureMessage = replay.error.message;
      lastObservation = replay.error.observation;
    }

    // Security invariant: NEVER self-heal around SSRF, denylist, payment takeover, or user abort!
    if (failureCode && failureCode !== 'VALIDATION_FAILED' && NON_HEALABLE_CODES.has(failureCode)) {
      const durationMs = Date.now() - startedAt;
      params.store.recordRun(workflow.id, {
        status: 'failed',
        durationMs,
        error: `[${failureCode}] ${failureMessage}`,
      });
      return {
        ok: false,
        mode: 'blocked',
        workflowId: workflow.id,
        workflowVersion: workflow.version,
        llmTokensUsed: 0,
        summary: `[${failureCode}] ${failureMessage}`,
        durationMs,
        errorCode: failureCode,
        errorMessage: failureMessage,
        observation: lastObservation,
      };
    }

    // Phase 2: Automatic LLM Self-Healing (only when heal callback is wired).
    if (params.selfHeal && !params.signal?.aborted) {
      const versionBeforeHeal = workflow.version;
      const healPrompt = buildWorkflowHealPrompt({
        workflow,
        errorCode: failureCode ?? 'INVALID_INPUT',
        errorMessage: failureMessage,
        lastObservation,
        runtimeParams: params.params,
      });

      const healed = await params.selfHeal({
        workflow,
        errorCode: failureCode ?? 'INVALID_INPUT',
        errorMessage: failureMessage,
        lastObservation,
        params: params.params,
        healPrompt,
      });

      if (healed) {
        let updated = params.store.get(workflow.id);
        // If the heal callback returned repairedCode directly without calling workflow.save, persist it now.
        if (healed.repairedCode && (!updated || updated.version === versionBeforeHeal)) {
          updated = params.store.save({
            id: workflow.id,
            name: workflow.name,
            goal: workflow.goal,
            startUrl: workflow.startUrl,
            code: healed.repairedCode,
            timeoutMs: workflow.timeoutMs,
            expectKeys: workflow.expectKeys,
            expectNonEmpty: workflow.expectNonEmpty,
          });
        }
        const durationMs = Date.now() - startedAt;
        const summary = healed.summary || formatValueSummary(updated ?? workflow, healed.value);
        params.store.recordRun(workflow.id, {
          status: 'healed',
          durationMs,
          valuePreview: summary,
        });
        return {
          ok: true,
          mode: 'self_healed',
          workflowId: workflow.id,
          workflowVersion: updated?.version ?? workflow.version,
          llmTokensUsed: 'healed',
          value: healed.value,
          summary,
          durationMs,
          conversationId: healed.conversationId,
          model: healed.model,
        };
      }
    }

    const durationMs = Date.now() - startedAt;
    params.store.recordRun(workflow.id, {
      status: 'failed',
      durationMs,
      error: `[${failureCode ?? 'INVALID_INPUT'}] ${failureMessage}`,
    });
    return {
      ok: false,
      mode: 'failed',
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      llmTokensUsed: 0,
      summary: `[${failureCode ?? 'INVALID_INPUT'}] ${failureMessage}`,
      durationMs,
      errorCode: failureCode,
      errorMessage: failureMessage,
      observation: lastObservation,
    };
  } finally {
    if (params.closeSessionOnFinish) {
      await params.runtime.closeTaskSession(params.taskKey).catch(() => {});
    }
  }
}

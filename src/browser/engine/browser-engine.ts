import {
  CodemodeSandbox,
  loadQuickJSWasm,
  type CodemodeOutputItem,
  type CodemodeWasmModule,
} from '@earendil-works/pi-codemode';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

import { formatBrowserActionDeltaLine, type BrowserActionDelta } from './action-delta.js';
import {
  GuardedBrowserInterrupt,
  type BrowserTakeoverRequest,
  type GuardedPageController,
} from './guarded-page.js';
import { buildBrowserSandboxSource, type BrowserRpcRequest } from './sandbox-prelude.js';
import type { SavedBrowserScreenshot } from './screenshot-guard.js';
import {
  classifyBrowserScriptError,
  type BrowserScriptErrorMeta,
} from './script-diagnostics.js';

const SANDBOX_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
const MAX_SCRIPT_TIMEOUT_MS = 120_000;
const MAX_STATE_KEYS = 64;
const MAX_STATE_BYTES = 64 * 1024;

let cachedWasmPromise: Promise<CodemodeWasmModule> | null = null;
function getQuickJsWasm(): Promise<CodemodeWasmModule> {
  if (!cachedWasmPromise) {
    cachedWasmPromise = loadQuickJSWasm();
  }
  return cachedWasmPromise;
}

export interface BrowserScriptRunOptions {
  code: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  driverLabel?: string;
  onStatus?: (activityText: string) => void;
}

export interface BrowserScriptOutcome {
  ok: boolean;
  value?: unknown;
  text: string;
  images: Array<{ data: string; mimeType: string }>;
  savedScreenshots?: SavedBrowserScreenshot[];
  factsHeader: string;
  url?: string;
  title?: string;
  takeover?: BrowserTakeoverRequest;
  error?: { code: string; message: string; errorMeta?: BrowserScriptErrorMeta };
  effectUncertain?: boolean;
  requestedClose?: boolean;
}

/**
 * Executes agent-authored Playwright JavaScript inside an isolated QuickJS-WASM
 * Worker thread (`@earendil-works/pi-codemode`), bridging every operation over
 * pure JSON-RPC to `GuardedPageController`.
 */
export class BrowserCodeEngine {
  private readonly store = new Map<string, unknown>();

  async run(
    controller: GuardedPageController,
    options: BrowserScriptRunOptions,
  ): Promise<BrowserScriptOutcome> {
    const timeoutMs = Math.max(
      1_000,
      Math.min(MAX_SCRIPT_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS),
    );
    const abortController = new AbortController();
    const onCallerAbort = () => abortController.abort(options.signal?.reason);
    if (options.signal) {
      if (options.signal.aborted) {
        abortController.abort(options.signal.reason);
      } else {
        options.signal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    controller.beginScriptExecution(abortController, options.onStatus);

    const capturedImages: Array<{ data: string; mimeType: string }> = [];
    const savedScreenshots: SavedBrowserScreenshot[] = [];
    const sandbox = new CodemodeSandbox({
      wasm: getQuickJsWasm(),
      timeoutMs,
      memoryLimitBytes: SANDBOX_MEMORY_LIMIT_BYTES,
      globals: [
        {
          name: '__browserRpc',
          execute: async (rawArgs) => {
            const req = rawArgs as BrowserRpcRequest;
            const res = await controller.handleRpc(req);
            if (res.savedScreenshot) {
              savedScreenshots.push(res.savedScreenshot);
            }
            if (res.image || res.savedScreenshot) {
              if (res.image && capturedImages.length < 4) capturedImages.push(res.image);
              return { value: res.value, url: res.url };
            }
            return res;
          },
        },
      ],
    });

    try {
      const initialUrl = redactBrowserUrl(controller.safePageUrl());
      const source = buildBrowserSandboxSource(options.code, initialUrl);
      const initialStore: Record<string, unknown> = Object.fromEntries(this.store.entries());
      const result = await sandbox.execute(source, {
        signal: abortController.signal,
        store: initialStore,
      });

      const { interrupt, requestedClose, delta, hadMutatingAction } = controller.endScriptExecution();
      const { header: factsHeader, url: finalUrl, title: finalTitle } = await buildFactsHeader(controller, options.driverLabel, delta, hadMutatingAction);

      const allImages = [...capturedImages, ...extractImages(result.output)];

      if (interrupt) {
        const diag = classifyBrowserScriptError(interrupt.message, {
          code: interrupt.code,
          formProtected: controller.isFormProtected(),
        });
        const hintLine = diag.hint ? `\n[Hint: ${diag.hint}]` : '';
        return {
          ok: false,
          text: `${factsHeader}\n${interrupt.message}${hintLine}`,
          images: allImages,
          ...(savedScreenshots.length > 0 ? { savedScreenshots } : {}),
          factsHeader,
          url: finalUrl,
          title: finalTitle,
          takeover: interrupt.takeover,
          error: { code: interrupt.code, message: interrupt.message, errorMeta: diag.errorMeta },
          ...(hadMutatingAction && interrupt.code === 'ABORTED' ? { effectUncertain: true } : {}),
          requestedClose,
        };
      }

      if (result.ok) {
        this.applyStoreWrites(result.storeWrites);
        const text = formatSuccessOutput(factsHeader, result.value, result.output);
        return {
          ok: true,
          value: result.value,
          text,
          images: allImages,
          ...(savedScreenshots.length > 0 ? { savedScreenshots } : {}),
          factsHeader,
          url: finalUrl,
          title: finalTitle,
          requestedClose,
        };
      }

      const errMsg = result.error.message || 'Browser script execution failed.';
      const code = result.error.kind === 'timeout'
        ? 'TIMEOUT'
        : result.error.kind === 'aborted'
          ? 'ABORTED'
          : 'SCRIPT_ERROR';
      const diag = classifyBrowserScriptError(errMsg, {
        code,
        formProtected: controller.isFormProtected(),
      });
      const effectUncertain = hadMutatingAction && (code === 'TIMEOUT' || code === 'ABORTED' || diag.errorMeta.reason === 'target_closed');
      const consoleLogs = formatConsoleLines(result.output);
      const text = [
        factsHeader,
        `Error (${code}): ${errMsg}`,
        diag.hint ? `[Hint: ${diag.hint}]` : '',
        effectUncertain ? '[Effect Uncertain: A mutating browser action was already dispatched before this error. Inspect current page state via page.observe() before retrying.]' : '',
        consoleLogs ? `Console:\n${consoleLogs}` : '',
      ].filter(Boolean).join('\n');

      return {
        ok: false,
        text,
        images: allImages,
        ...(savedScreenshots.length > 0 ? { savedScreenshots } : {}),
        factsHeader,
        url: finalUrl,
        title: finalTitle,
        error: { code, message: errMsg, errorMeta: diag.errorMeta },
        ...(effectUncertain ? { effectUncertain: true } : {}),
        requestedClose,
      };
    } catch (err) {
      const { interrupt, requestedClose, delta, hadMutatingAction } = controller.endScriptExecution();
      const { header: factsHeader, url: finalUrl, title: finalTitle } = await buildFactsHeader(controller, options.driverLabel, delta, hadMutatingAction);
      const activeInterrupt = interrupt ?? (err instanceof GuardedBrowserInterrupt ? err : undefined);
      if (activeInterrupt) {
        const diag = classifyBrowserScriptError(activeInterrupt.message, {
          code: activeInterrupt.code,
          formProtected: controller.isFormProtected(),
        });
        const hintLine = diag.hint ? `\n[Hint: ${diag.hint}]` : '';
        return {
          ok: false,
          text: `${factsHeader}\n${activeInterrupt.message}${hintLine}`,
          images: capturedImages,
          ...(savedScreenshots.length > 0 ? { savedScreenshots } : {}),
          factsHeader,
          url: finalUrl,
          title: finalTitle,
          takeover: activeInterrupt.takeover,
          error: { code: activeInterrupt.code, message: activeInterrupt.message, errorMeta: diag.errorMeta },
          ...(hadMutatingAction && activeInterrupt.code === 'ABORTED' ? { effectUncertain: true } : {}),
          requestedClose,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      const diag = classifyBrowserScriptError(message, {
        code: 'SANDBOX_ERROR',
        formProtected: controller.isFormProtected(),
      });
      const effectUncertain = hadMutatingAction;
      const hintLine = diag.hint ? `\n[Hint: ${diag.hint}]` : '';
      const uncertainLine = effectUncertain
        ? '\n[Effect Uncertain: A mutating browser action was already dispatched before this error. Inspect current page state via page.observe() before retrying.]'
        : '';
      return {
        ok: false,
        text: `${factsHeader}\nError (SANDBOX_ERROR): ${message}${hintLine}${uncertainLine}`,
        images: capturedImages,
        ...(savedScreenshots.length > 0 ? { savedScreenshots } : {}),
        factsHeader,
        url: finalUrl,
        title: finalTitle,
        error: { code: 'SANDBOX_ERROR', message, errorMeta: diag.errorMeta },
        ...(effectUncertain ? { effectUncertain: true } : {}),
        requestedClose,
      };
    } finally {
      options.signal?.removeEventListener('abort', onCallerAbort);
      await sandbox.close().catch(() => {});
    }
  }

  clearState(): void {
    this.store.clear();
  }

  private applyStoreWrites(writes: { set: Record<string, unknown>; delete: string[] }): void {
    for (const key of writes.delete) {
      this.store.delete(key);
    }
    for (const [key, value] of Object.entries(writes.set)) {
      if (this.store.size >= MAX_STATE_KEYS && !this.store.has(key)) continue;
      const serialized = JSON.stringify(value);
      if (serialized && Buffer.byteLength(serialized) <= MAX_STATE_BYTES) {
        this.store.set(key, value);
      }
    }
  }
}

async function buildFactsHeader(
  controller: GuardedPageController,
  driverLabel?: string,
  delta?: BrowserActionDelta,
  hadMutatingAction = false,
): Promise<{ header: string; url: string; title: string }> {
  const rawUrl = controller.safePageUrl();
  const url = redactBrowserUrl(rawUrl);
  const title = await controller.safePageTitle();
  const tabs = controller.getTabsSummary();
  await controller.enrichDeltaAuthNotice(delta, { hadMutatingAction }).catch(() => {});
  const driverPart = driverLabel ? ` | Driver: ${driverLabel}` : '';
  const baseLine = `[Browser${driverPart} | Tabs: ${tabs.length} | URL: ${url}${title ? ` | Title: ${title}` : ''}]`;
  const deltaLine = delta ? formatBrowserActionDeltaLine(delta) : undefined;
  return {
    header: deltaLine ? `${baseLine}\n${deltaLine}` : baseLine,
    url: rawUrl,
    title,
  };
}

function extractImages(output: CodemodeOutputItem[]): Array<{ data: string; mimeType: string }> {
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const item of output) {
    if (item.type === 'image') {
      images.push({ data: item.data, mimeType: item.mimeType });
    }
  }
  return images;
}

function formatConsoleLines(output: CodemodeOutputItem[]): string {
  return output
    .filter((item): item is Extract<CodemodeOutputItem, { type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

const MAX_SCRIPT_OUTPUT_CHARS = 32_000;
const MAX_TRUNCATED_ERROR_CHARS = 2_048;

/**
 * 3-tier budget-aware compaction for oversized `browser({ code })` results:
 * Tier 1: preserve `factsHeader` + `downloads` / `error` (never wiped by generic truncation)
 * Tier 2: preserve `returnValue` (structured JSON or trimmed string)
 * Tier 3: include console logs only within remaining budget
 */
export function compactBrowserScriptResult(
  factsHeader: string,
  value: unknown,
  logs: string,
  maxChars = MAX_SCRIPT_OUTPUT_CHARS,
): string {
  const fullParts = [factsHeader];
  if (logs) fullParts.push(logs);
  const rawValueText = value === undefined
    ? ''
    : (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  if (rawValueText) fullParts.push(rawValueText);
  const full = fullParts.join('\n');
  if (full.length <= maxChars) return full;

  const budget = Math.max(512, maxChars);
  let remaining = budget - factsHeader.length - 1;
  const sections: string[] = [factsHeader];

  // Tier 1 + Tier 2: if value is a plain JSON object, prioritize `ok`, `downloads`, `error`, then `returnValue` / other keys.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const compactObj: Record<string, unknown> = { truncated: true };
    const tryAttach = (key: string, candidateVal: unknown): boolean => {
      compactObj[key] = candidateVal;
      const serialized = JSON.stringify(compactObj);
      if (serialized.length <= remaining) return true;
      delete compactObj[key];
      return false;
    };

    // Tier 1: ok, downloads (binary-search prefix if needed), error (strip stack / trim message)
    if ('ok' in obj) tryAttach('ok', obj.ok);
    if ('downloads' in obj && !tryAttach('downloads', obj.downloads) && Array.isArray(obj.downloads)) {
      let lo = 0;
      let hi = obj.downloads.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (tryAttach('downloads', obj.downloads.slice(0, mid))) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      if (lo > 0) tryAttach('downloads', obj.downloads.slice(0, lo));
    }
    if ('error' in obj && !tryAttach('error', obj.error)) {
      const errVal = obj.error;
      if (typeof errVal === 'string') {
        tryAttach('error', `${errVal.slice(0, MAX_TRUNCATED_ERROR_CHARS)}...`);
      } else if (errVal && typeof errVal === 'object') {
        const { stack: _stack, ...withoutStack } = errVal as Record<string, unknown>;
        if (!tryAttach('error', withoutStack) && typeof withoutStack.message === 'string') {
          tryAttach('error', {
            ...(withoutStack.code ? { code: withoutStack.code } : {}),
            message: `${withoutStack.message.slice(0, MAX_TRUNCATED_ERROR_CHARS)}...`,
          });
        }
      }
    }

    // Tier 2: returnValue and remaining fields
    const priorityKeys = ['returnValue', 'value', 'dialogs', 'url', 'title', 'tabs'];
    for (const key of priorityKeys) {
      if (key in obj && !(key in compactObj)) {
        if (!tryAttach(key, obj[key]) && key === 'returnValue') {
          tryAttach('returnValueTruncated', true);
        }
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      if (key in compactObj || key === 'truncated') continue;
      tryAttach(key, val);
    }

    const serialized = JSON.stringify(compactObj);
    sections.push(serialized);
    remaining -= serialized.length + 1;
  } else if (rawValueText) {
    const keepHead = Math.max(200, Math.floor(remaining * 0.65));
    const keepTail = Math.max(100, Math.floor(remaining * 0.25));
    const clipped = rawValueText.length > remaining
      ? `${rawValueText.slice(0, keepHead)}\n...[truncated ${rawValueText.length - keepHead - keepTail} chars]...\n${rawValueText.slice(-keepTail)}`
      : rawValueText;
    sections.push(clipped);
    remaining -= clipped.length + 1;
  }

  // Tier 3: include console logs only if budget permits.
  if (logs && remaining > 120) {
    const clippedLogs = logs.length > remaining
      ? `${logs.slice(0, remaining - 24)}\n...[logs truncated]`
      : logs;
    sections.push(clippedLogs);
  }

  return sections.join('\n');
}

function formatSuccessOutput(
  factsHeader: string,
  value: unknown,
  output: CodemodeOutputItem[],
): string {
  const logs = formatConsoleLines(output);
  return compactBrowserScriptResult(factsHeader, value, logs);
}

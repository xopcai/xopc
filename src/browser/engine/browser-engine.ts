import {
  CodemodeSandbox,
  loadQuickJSWasm,
  type CodemodeOutputItem,
  type CodemodeWasmModule,
} from '@earendil-works/pi-codemode';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

import {
  GuardedBrowserInterrupt,
  type BrowserTakeoverRequest,
  type GuardedPageController,
} from './guarded-page.js';
import { buildBrowserSandboxSource, type BrowserRpcRequest } from './sandbox-prelude.js';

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
}

export interface BrowserScriptOutcome {
  ok: boolean;
  value?: unknown;
  text: string;
  images: Array<{ data: string; mimeType: string }>;
  factsHeader: string;
  takeover?: BrowserTakeoverRequest;
  error?: { code: string; message: string };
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

    controller.beginScriptExecution(abortController);

    const capturedImages: Array<{ data: string; mimeType: string }> = [];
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
            if (res.image) {
              if (capturedImages.length < 4) capturedImages.push(res.image);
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

      const { interrupt, requestedClose } = controller.endScriptExecution();
      const factsHeader = await buildFactsHeader(controller, options.driverLabel);

      const allImages = [...capturedImages, ...extractImages(result.output)];

      if (interrupt) {
        return {
          ok: false,
          text: `${factsHeader}\n${interrupt.message}`,
          images: allImages,
          factsHeader,
          takeover: interrupt.takeover,
          error: { code: interrupt.code, message: interrupt.message },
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
          factsHeader,
          requestedClose,
        };
      }

      const errMsg = result.error.message || 'Browser script execution failed.';
      const code = result.error.kind === 'timeout'
        ? 'TIMEOUT'
        : result.error.kind === 'aborted'
          ? 'ABORTED'
          : 'SCRIPT_ERROR';
      const consoleLogs = formatConsoleLines(result.output);
      const text = [
        factsHeader,
        `Error (${code}): ${errMsg}`,
        consoleLogs ? `Console:\n${consoleLogs}` : '',
      ].filter(Boolean).join('\n');

      return {
        ok: false,
        text,
        images: allImages,
        factsHeader,
        error: { code, message: errMsg },
        requestedClose,
      };
    } catch (err) {
      const { interrupt, requestedClose } = controller.endScriptExecution();
      const factsHeader = await buildFactsHeader(controller, options.driverLabel);
      const activeInterrupt = interrupt ?? (err instanceof GuardedBrowserInterrupt ? err : undefined);
      if (activeInterrupt) {
        return {
          ok: false,
          text: `${factsHeader}\n${activeInterrupt.message}`,
          images: [],
          factsHeader,
          takeover: activeInterrupt.takeover,
          error: { code: activeInterrupt.code, message: activeInterrupt.message },
          requestedClose,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        text: `${factsHeader}\nError (SANDBOX_ERROR): ${message}`,
        images: [],
        factsHeader,
        error: { code: 'SANDBOX_ERROR', message },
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

async function buildFactsHeader(controller: GuardedPageController, driverLabel?: string): Promise<string> {
  const url = redactBrowserUrl(controller.safePageUrl());
  const title = await controller.safePageTitle();
  const tabs = controller.getTabsSummary();
  const driverPart = driverLabel ? ` | Driver: ${driverLabel}` : '';
  return `[Browser${driverPart} | Tabs: ${tabs.length} | URL: ${url}${title ? ` | Title: ${title}` : ''}]`;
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

function formatSuccessOutput(
  factsHeader: string,
  value: unknown,
  output: CodemodeOutputItem[],
): string {
  const parts = [factsHeader];
  const logs = formatConsoleLines(output);
  if (logs) parts.push(logs);
  if (value !== undefined) {
    parts.push(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  }
  return parts.join('\n');
}

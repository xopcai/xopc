import vm from 'node:vm';
import type {
  BrowserActionInput,
  BrowserControlError,
  BrowserControlResult,
  BrowserDomQueryResult,
  BrowserExpectation,
  BrowserExtractedText,
  BrowserNetworkResult,
  BrowserObservation,
  BrowserRiskLevel,
  BrowserRunScriptInput,
  BrowserScriptResult,
  BrowserWebMcpCallResult,
} from '@xopcai/browser-control-contract';

const MAX_CODE_CHARS = 16_000;
const MAX_BROWSER_STEPS = 45;
const SYNC_TICK_TIMEOUT_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = 90_000;
const MAX_SLEEP_MS = 5_000;
const MAX_STATE_CHARS = 64_000;
const MAX_RETURN_CHARS = 12_000;
const MAX_LOG_LINES = 40;
const MAX_LOG_CHARS = 4_000;

const FATAL_ERROR_CODES = new Set<BrowserControlError['code']>([
  'BLOCKED_URL',
  'POLICY_REQUIRES_USER',
  'ABORTED',
]);

const RISK_ORDER: BrowserRiskLevel[] = ['read', 'draft', 'external_effect', 'destructive', 'sensitive'];

function riskRank(risk: BrowserRiskLevel): number {
  return RISK_ORDER.indexOf(risk);
}

export interface BrowserScriptStepExecutor {
  (input: BrowserActionInput, signal?: AbortSignal): Promise<BrowserControlResult>;
}

export interface RunBrowserScriptParams {
  taskKey: string;
  sessionId?: string;
  input: BrowserRunScriptInput;
  initialObservation?: BrowserObservation;
  executeStep: BrowserScriptStepExecutor;
  executeClickVisual?: (
    req: { target: string; zoom?: boolean; expect?: BrowserExpectation; sessionId?: string },
    signal?: AbortSignal,
  ) => Promise<BrowserControlResult>;
  executeVisualRead?: (
    req: { question: string; region?: { x: number; y: number; width: number; height: number }; sessionId?: string },
    signal?: AbortSignal,
  ) => Promise<BrowserControlResult>;
  executeMapTabs?: (
    req: {
      urls: string[];
      concurrency?: number;
      selector?: string;
      fields?: Record<string, string>;
      limit?: number;
      maxChars?: number;
      query?: string;
      sessionId?: string;
    },
    signal?: AbortSignal,
  ) => Promise<
    | { ok: true; results: Array<Record<string, unknown>> }
    | { ok: false; error: BrowserControlError }
  >;
  signal?: AbortSignal;
}

export interface RunBrowserScriptOutcome {
  result: BrowserControlResult;
  lastObservation?: BrowserObservation;
}

interface PendingVmCall {
  id: number;
  op: string;
  argsJson: string;
}

interface BootstrapResult {
  done: boolean;
  ok?: boolean;
  valueJson?: string;
  stateJson?: string;
  errorMessage?: string;
  errorCode?: string;
}

function summarizeObservationForScript(obs: BrowserObservation) {
  return {
    url: obs.url,
    title: obs.title,
    revision: obs.revision,
    tabId: obs.tabId,
    tabCount: obs.tabCount,
    viewport: obs.viewport,
    focused: obs.focused,
    textExcerpt: obs.textExcerpt,
    nodes: obs.nodes.map((n) => ({
      ref: n.ref,
      role: n.role,
      name: n.name,
      ...(n.value !== undefined ? { value: n.value } : {}),
      ...(n.description ? { description: n.description } : {}),
      ...(n.href ? { href: n.href } : {}),
      states: n.states,
    })),
    changes: {
      added: obs.changes.added.length,
      changed: obs.changes.changed.length,
      removed: obs.changes.removed.length,
    },
    ...(obs.dialogs?.length ? { dialogs: obs.dialogs } : {}),
    ...(obs.webMcpTools?.length ? { webMcpTools: obs.webMcpTools } : {}),
  };
}

function summarizeExtractedForScript(extracted: BrowserExtractedText) {
  return {
    url: extracted.url,
    title: extracted.title,
    revision: extracted.revision,
    text: extracted.text,
    offset: extracted.offset,
    returnedChars: extracted.returnedChars,
    totalChars: extracted.totalChars,
    hasMore: extracted.hasMore,
    ...(extracted.nextOffset !== undefined ? { nextOffset: extracted.nextOffset } : {}),
    ...(extracted.scroll ? { scroll: extracted.scroll } : {}),
  };
}

function summarizeDomQueryForScript(domQuery: BrowserDomQueryResult) {
  return {
    url: domQuery.url,
    title: domQuery.title,
    revision: domQuery.revision,
    selector: domQuery.selector,
    totalMatched: domQuery.totalMatched,
    returnedCount: domQuery.returnedCount,
    items: domQuery.items,
  };
}

function summarizeNetworkForScript(network: BrowserNetworkResult) {
  return {
    url: network.url,
    title: network.title,
    revision: network.revision,
    totalBuffered: network.totalBuffered,
    returnedCount: network.returnedCount,
    entries: network.entries,
  };
}

function summarizeWebMcpForScript(webMcp: BrowserWebMcpCallResult, obs?: BrowserObservation) {
  return {
    toolName: webMcp.toolName,
    source: webMcp.source,
    url: webMcp.url,
    title: webMcp.title,
    ...(webMcp.outputJson !== undefined ? { outputJson: webMcp.outputJson } : {}),
    ...(webMcp.outputText !== undefined ? { outputText: webMcp.outputText } : {}),
    ...(webMcp.truncated ? { truncated: true } : {}),
    ...(obs ? { revision: obs.revision } : {}),
  };
}

function truncateReturnValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return String(value).slice(0, MAX_RETURN_CHARS);
  }
  if (!serialized || serialized.length <= MAX_RETURN_CHARS) return value;
  return {
    __truncated: true,
    originalChars: serialized.length,
    preview: serialized.slice(0, MAX_RETURN_CHARS),
  };
}

/**
 * Stateful, zero-host-risk JavaScript REPL engine for browser automation.
 *
 * Security invariants:
 * - Executes user code inside an isolated `node:vm` context with
 *   `codeGeneration: { strings: false, wasm: false }` and `microtaskMode: 'afterEvaluate'`.
 * - No host objects, host functions, host Promises, or host Errors ever enter the user-reachable
 *   object graph; all cross-realm data crosses the boundary strictly as primitive strings
 *   serialized/parsed inside the vm realm.
 * - Dynamic `import()` is rejected unconditionally.
 * - Every `browser.*` action executes via `BrowserRuntime` so all SSRF/domain/payment/consequential
 *   policies and HostFacts telemetry apply identically to single tool calls.
 * - Fatal security/policy blocks (`BLOCKED_URL`, `POLICY_REQUIRES_USER`, `ABORTED`) immediately
 *   terminate the script even if user code wraps the call in `try { ... } catch {}`.
 * - Every synchronous execution slice (initial run and every resumed microtask turn) is bounded by
 *   V8's `SYNC_TICK_TIMEOUT_MS` timeout, preventing CPU DoS loops (`while (true) {}`).
 */
export class BrowserScriptRepl {
  private readonly statesByTask = new Map<string, string>();

  clearTaskState(taskKey: string): void {
    this.statesByTask.delete(taskKey);
  }

  clearAll(): void {
    this.statesByTask.clear();
  }

  getStateKeys(taskKey: string): string[] {
    const raw = this.statesByTask.get(taskKey);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.keys(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore corrupt state snapshot.
    }
    return [];
  }

  async run(params: RunBrowserScriptParams): Promise<RunBrowserScriptOutcome> {
    const startedAt = Date.now();
    const code = typeof params.input.code === 'string' ? params.input.code : '';
    if (!code.trim()) {
      return {
        result: { ok: false, error: { code: 'INVALID_INPUT', message: 'run_script requires non-empty JavaScript code.' } },
        lastObservation: params.initialObservation,
      };
    }
    if (code.length > MAX_CODE_CHARS) {
      return {
        result: { ok: false, error: { code: 'INVALID_INPUT', message: `run_script code exceeds ${MAX_CODE_CHARS} characters.` } },
        lastObservation: params.initialObservation,
      };
    }
    if (params.signal?.aborted) {
      return {
        result: { ok: false, error: { code: 'ABORTED', message: 'Operation was aborted.' } },
        lastObservation: params.initialObservation,
      };
    }

    const timeoutMs = Math.max(
      1_000,
      Math.min(MAX_TIMEOUT_MS, Number.isFinite(params.input.timeoutMs) ? Math.trunc(params.input.timeoutMs!) : DEFAULT_TIMEOUT_MS),
    );
    const deadline = startedAt + timeoutMs;

    const logs: string[] = [];
    let totalLogChars = 0;
    let stepsExecuted = 0;
    let highestRisk: BrowserRiskLevel = 'read';
    let lastObservation = params.initialObservation;
    let latestRevision = params.initialObservation?.revision ?? 0;
    let fatalError: BrowserControlError | undefined;

    const queuedCalls: PendingVmCall[] = [];
    let completion: BootstrapResult | undefined;

    const sandbox: Record<string, unknown> = Object.create(null);
    const context = vm.createContext(sandbox, {
      name: 'xopc-browser-repl',
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: 'afterEvaluate',
    });

    const initialStateJson = this.statesByTask.get(params.taskKey) ?? '{}';

    // Host-side primitive receivers (invoked ONLY by the trusted VM bootstrap closure, never exposed to user code).
    const hostEnqueue = (id: unknown, op: unknown, argsJson: unknown): void => {
      if (typeof id === 'number' && typeof op === 'string' && typeof argsJson === 'string') {
        queuedCalls.push({ id, op, argsJson });
      }
    };
    const hostLog = (line: unknown): void => {
      if (typeof line !== 'string') return;
      if (logs.length >= MAX_LOG_LINES || totalLogChars >= MAX_LOG_CHARS) return;
      const remaining = MAX_LOG_CHARS - totalLogChars;
      const clipped = line.slice(0, Math.min(600, remaining));
      logs.push(clipped);
      totalLogChars += clipped.length;
    };
    const hostFinish = (payloadJson: unknown): void => {
      if (typeof payloadJson !== 'string') return;
      try {
        completion = JSON.parse(payloadJson) as BootstrapResult;
      } catch {
        completion = { done: true, ok: false, errorMessage: 'Failed to serialize script result.' };
      }
    };

    const bootstrapSource = `
      'use strict';
      ((hostEnqueue, hostLog, hostFinish, initialStateJson) => {
        const pending = new Map();
        let nextId = 1;
        const state = (() => {
          try {
            const parsed = JSON.parse(initialStateJson);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
          } catch {
            return {};
          }
        })();

        function callHost(op, args) {
          return new Promise((resolve, reject) => {
            const id = nextId++;
            pending.set(id, { resolve, reject });
            let argsJson = '[]';
            try {
              argsJson = JSON.stringify(args ?? []);
            } catch (err) {
              pending.delete(id);
              reject(new Error('Script arguments must be JSON-serializable: ' + (err && err.message ? err.message : String(err))));
              return;
            }
            hostEnqueue(id, op, argsJson);
          });
        }

        function formatLogArg(v) {
          if (typeof v === 'string') return v;
          if (v === null) return 'null';
          if (v === undefined) return 'undefined';
          try { return JSON.stringify(v); } catch { return String(v); }
        }

        function log(...args) {
          hostLog(args.map(formatLogArg).join(' '));
        }

        function sleep(ms) {
          return callHost('sleep', [ms]);
        }

        function parseUrl(input, base) {
          return callHost('parseUrl', [input, base]);
        }

        const browser = Object.freeze({
          navigate(url, opts) { return callHost('navigate', [url, opts]); },
          observe(opts) { return callHost('observe', [opts]); },
          extract(opts) { return callHost('extract', [opts]); },
          queryDom(selectorOrSpec, fields, limit) { return callHost('query_dom', [selectorOrSpec, fields, limit]); },
          network(optsOrUrlIncludes) { return callHost('network', [optsOrUrlIncludes]); },
          callWebMcp(toolName, args) { return callHost('webmcp_call', [toolName, args]); },
          click(ref, opts) { return callHost('click', [ref, opts]); },
          clickAt(x, y, opts) { return callHost('click_at', [x, y, opts]); },
          clickVisual(target, opts) { return callHost('click_visual', [target, opts]); },
          visualRead(question, opts) { return callHost('visual_read', [question, opts]); },
          drag(fromOrOpts, toOrDelta, opts) { return callHost('drag', [fromOrOpts, toOrDelta, opts]); },
          downloads() { return callHost('downloads', []); },
          mapTabs(urls, opts) { return callHost('map_tabs', [urls, opts]); },
          hover(ref, opts) { return callHost('hover', [ref, opts]); },
          fill(ref, value, opts) { return callHost('fill', [ref, value, opts]); },
          select(ref, value, opts) { return callHost('select', [ref, value, opts]); },
          check(ref, checked, opts) { return callHost('check', [ref, checked, opts]); },
          press(key, opts) { return callHost('press', [key, opts]); },
          scroll(deltaY, opts) { return callHost('scroll', [deltaY, opts]); },
          wait(condition, opts) { return callHost('wait', [condition, opts]); },
          history(direction, opts) { return callHost('history', [direction, opts]); },
          tabs(operation, opts) { return callHost('tabs', [operation, opts]); },
        });

        const safeConsole = Object.freeze({
          log,
          info: log,
          warn: log,
          error: log,
        });

        function __resume(id, ok, payloadJson, errCode) {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          if (ok) {
            let parsed;
            try {
              parsed = payloadJson ? JSON.parse(payloadJson) : undefined;
            } catch {
              parsed = undefined;
            }
            entry.resolve(parsed);
          } else {
            const err = new Error(payloadJson || 'Browser action failed.');
            if (errCode) err.code = errCode;
            entry.reject(err);
          }
        }

        async function __runUser(fn) {
          try {
            const value = await fn(browser, state, log, sleep, parseUrl, safeConsole);
            let valueJson;
            try {
              valueJson = value === undefined ? undefined : JSON.stringify(value);
            } catch {
              valueJson = JSON.stringify(String(value));
            }
            let stateJson = '{}';
            try {
              stateJson = JSON.stringify(state);
            } catch {
              stateJson = '{}';
            }
            hostFinish(JSON.stringify({ done: true, ok: true, valueJson, stateJson }));
          } catch (err) {
            let stateJson = '{}';
            try {
              stateJson = JSON.stringify(state);
            } catch {
              stateJson = '{}';
            }
            const msg = err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);
            const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
            hostFinish(JSON.stringify({ done: true, ok: false, errorMessage: msg, errorCode: code, stateJson }));
          }
        }

        function makeStartTick(fn) {
          return () => { void __runUser(fn); };
        }

        function makeResumeTick(id, ok, payloadJson, errCode) {
          return () => { __resume(id, ok, payloadJson, errCode); };
        }

        return { makeStartTick, makeResumeTick };
      })
    `;

    // Compile and run the trusted bootstrap inside the sandboxed VM context.
    try {
      const bootstrapScript = new vm.Script(bootstrapSource, {
        filename: 'xopc-browser-repl-bootstrap.js',
        importModuleDynamically: () => {
          throw new Error('Dynamic import is disabled in browser scripts.');
        },
      });
      const bootstrapFactory = bootstrapScript.runInContext(context, { timeout: SYNC_TICK_TIMEOUT_MS }) as (
        enq: typeof hostEnqueue,
        lg: typeof hostLog,
        fin: typeof hostFinish,
        initState: string,
      ) => {
        makeStartTick: (fn: unknown) => () => void;
        makeResumeTick: (id: number, ok: boolean, payloadJson: string, errCode?: string) => () => void;
      };
      const handles = bootstrapFactory(hostEnqueue, hostLog, hostFinish, initialStateJson);

      // Wrap user code as an async function in strict mode inside the VM realm.
      // Because `console` is shadowed as a parameter, user code sees only `safeConsole`.
      const wrappedUserSource = `'use strict';\n(async function(browser, state, log, sleep, parseUrl, console) {\n${code}\n})`;
      const userScript = new vm.Script(wrappedUserSource, {
        filename: 'browser-script.js',
        importModuleDynamically: () => {
          throw new Error('Dynamic import is disabled in browser scripts.');
        },
      });
      const userFn = userScript.runInContext(context, { timeout: SYNC_TICK_TIMEOUT_MS });

      // Tick runner deletes its transient VM-realm function property BEFORE invoking user code,
      // ensuring zero host functions and zero internal properties are ever visible on globalThis.
      const tickScript = new vm.Script(
        "'use strict'; { const __t = globalThis.__xopc_tick; delete globalThis.__xopc_tick; __t(); }",
        { filename: 'xopc-browser-repl-tick.js' },
      );

      const runVmTickWithTimeout = (vmRealmTickFn: () => void): void => {
        Object.defineProperty(sandbox, '__xopc_tick', {
          value: vmRealmTickFn,
          configurable: true,
          enumerable: false,
          writable: true,
        });
        try {
          tickScript.runInContext(context, { timeout: Math.min(SYNC_TICK_TIMEOUT_MS, Math.max(50, deadline - Date.now())) });
        } finally {
          delete sandbox.__xopc_tick;
        }
      };

      // Kick off user script execution (runs synchronously up to first await or completion, draining microtasks).
      runVmTickWithTimeout(handles.makeStartTick(userFn));

      // Drive the async host bridge loop until user script finishes, times out, or hits a fatal security block.
      while (!completion) {
        if (fatalError) break;
        if (params.signal?.aborted) {
          fatalError = { code: 'ABORTED', message: 'Operation was aborted.' };
          break;
        }
        if (Date.now() >= deadline) {
          fatalError = {
            code: 'TIMEOUT',
            message: `Browser script exceeded the ${timeoutMs}ms timeout after ${stepsExecuted} browser step(s).`,
            observation: lastObservation,
          };
          break;
        }
        if (queuedCalls.length === 0) {
          // Script returned an unresolved promise without any pending browser call (e.g. `await new Promise(() => {})`).
          fatalError = {
            code: 'TIMEOUT',
            message: 'Browser script stalled with an unresolved promise and no pending browser operations.',
            observation: lastObservation,
          };
          break;
        }

        // Process all queued calls (supports `Promise.all` sequentially for deterministic browser state).
        while (queuedCalls.length > 0 && !completion && !fatalError) {
          const call = queuedCalls.shift()!;
          const outcome = await this.handleBridgeCall(call, {
            sessionId: params.sessionId,
            deadline,
            signal: params.signal,
            getStepsExecuted: () => stepsExecuted,
            incrementSteps: () => { stepsExecuted += 1; },
            getLatestRevision: () => latestRevision,
            getLatestObservation: () => lastObservation,
            updateFromResult: (res) => {
              if (res.ok) {
                if (riskRank(res.receipt.risk) > riskRank(highestRisk)) highestRisk = res.receipt.risk;
                if (res.receipt.observation) {
                  lastObservation = res.receipt.observation;
                  latestRevision = res.receipt.observation.revision;
                } else if (res.receipt.extracted && res.receipt.extracted.revision > 0) {
                  latestRevision = res.receipt.extracted.revision;
                } else if (res.receipt.domQuery && res.receipt.domQuery.revision > 0) {
                  latestRevision = res.receipt.domQuery.revision;
                } else if (res.receipt.network && res.receipt.network.revision > 0) {
                  latestRevision = res.receipt.network.revision;
                }
              } else if (res.error.observation) {
                lastObservation = res.error.observation;
                latestRevision = res.error.observation.revision;
              }
            },
            executeStep: params.executeStep,
            executeClickVisual: params.executeClickVisual,
            executeVisualRead: params.executeVisualRead,
            executeMapTabs: params.executeMapTabs,
          });

          if (outcome.fatal) {
            fatalError = outcome.fatal;
            break;
          }

          runVmTickWithTimeout(handles.makeResumeTick(call.id, outcome.ok, outcome.payloadJson, outcome.errCode));
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = /timed out|execution timed out/i.test(msg);
      const isCodeGen = /Code generation from strings disallowed|WebAssembly/i.test(msg);
      return {
        result: {
          ok: false,
          error: {
            code: isTimeout ? 'TIMEOUT' : 'INVALID_INPUT',
            message: isCodeGen
              ? `Blocked unsafe dynamic code generation inside browser script: ${msg}`
              : isTimeout
                ? `Browser script synchronous CPU slice timed out (${SYNC_TICK_TIMEOUT_MS}ms limit).`
                : `Browser script failed: ${msg}`,
            observation: lastObservation,
          },
        },
        lastObservation,
      };
    }

    if (fatalError) {
      return {
        result: { ok: false, error: { ...fatalError, observation: fatalError.observation ?? lastObservation } },
        lastObservation,
      };
    }

    const done = completion!;
    // Persist sanitized state snapshot for subsequent `run_script` turns in this task.
    if (done.stateJson && done.stateJson.length <= MAX_STATE_CHARS) {
      try {
        const parsedState = JSON.parse(done.stateJson) as unknown;
        if (parsedState && typeof parsedState === 'object' && !Array.isArray(parsedState)) {
          this.statesByTask.set(params.taskKey, done.stateJson);
        }
      } catch {
        // Ignore non-serializable state updates.
      }
    }

    if (!done.ok) {
      const errCode = (done.errorCode as BrowserControlError['code'] | undefined) ?? 'INVALID_INPUT';
      return {
        result: {
          ok: false,
          error: {
            code: errCode,
            message: `Browser script threw an error after ${stepsExecuted} step(s): ${done.errorMessage || 'Unknown error'}`,
            observation: lastObservation,
          },
        },
        lastObservation,
      };
    }

    let parsedValue: unknown = undefined;
    if (done.valueJson !== undefined) {
      try {
        parsedValue = truncateReturnValue(JSON.parse(done.valueJson));
      } catch {
        parsedValue = done.valueJson.slice(0, MAX_RETURN_CHARS);
      }
    }

    const scriptResult: BrowserScriptResult = {
      ...(parsedValue !== undefined ? { value: parsedValue } : {}),
      logs,
      stepsExecuted,
      durationMs: Date.now() - startedAt,
      stateKeys: this.getStateKeys(params.taskKey),
    };

    return {
      result: {
        ok: true,
        receipt: {
          action: 'run_script',
          risk: highestRisk,
          durationMs: scriptResult.durationMs,
          verified: true,
          ...(lastObservation ? { observation: lastObservation } : {}),
          scriptResult,
        },
      },
      lastObservation,
    };
  }

  private async handleBridgeCall(
    call: PendingVmCall,
    ctx: {
      sessionId?: string;
      deadline: number;
      signal?: AbortSignal;
      getStepsExecuted: () => number;
      incrementSteps: () => void;
      getLatestRevision: () => number;
      getLatestObservation: () => BrowserObservation | undefined;
      updateFromResult: (res: BrowserControlResult) => void;
      executeStep: BrowserScriptStepExecutor;
      executeClickVisual?: RunBrowserScriptParams['executeClickVisual'];
      executeVisualRead?: RunBrowserScriptParams['executeVisualRead'];
      executeMapTabs?: RunBrowserScriptParams['executeMapTabs'];
    },
  ): Promise<{ ok: boolean; payloadJson: string; errCode?: string; fatal?: BrowserControlError }> {
    let args: unknown[] = [];
    try {
      const parsed = JSON.parse(call.argsJson) as unknown;
      if (Array.isArray(parsed)) args = parsed;
    } catch {
      return { ok: false, payloadJson: 'Invalid arguments passed to browser helper.', errCode: 'INVALID_INPUT' };
    }

    if (call.op === 'sleep') {
      const requested = typeof args[0] === 'number' && Number.isFinite(args[0]) ? Math.trunc(args[0]) : 0;
      const ms = Math.max(0, Math.min(MAX_SLEEP_MS, requested, Math.max(0, ctx.deadline - Date.now())));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        ctx.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (ctx.signal?.aborted) {
        return { ok: false, payloadJson: 'Operation was aborted.', fatal: { code: 'ABORTED', message: 'Operation was aborted.' } };
      }
      return { ok: true, payloadJson: 'null' };
    }

    if (call.op === 'parseUrl') {
      const raw = typeof args[0] === 'string' ? args[0] : '';
      const base = typeof args[1] === 'string' ? args[1] : undefined;
      try {
        const u = base ? new URL(raw, base) : new URL(raw);
        const paramsObj: Record<string, string> = {};
        for (const [k, v] of u.searchParams.entries()) paramsObj[k] = v;
        return {
          ok: true,
          payloadJson: JSON.stringify({
            href: u.href,
            origin: u.origin,
            protocol: u.protocol,
            host: u.host,
            hostname: u.hostname,
            pathname: u.pathname,
            search: u.search,
            hash: u.hash,
            params: paramsObj,
          }),
        };
      } catch (err) {
        return { ok: false, payloadJson: `Invalid URL: ${err instanceof Error ? err.message : String(err)}`, errCode: 'INVALID_INPUT' };
      }
    }

    if (ctx.getStepsExecuted() >= MAX_BROWSER_STEPS) {
      return {
        ok: false,
        payloadJson: `Script step limit reached (max ${MAX_BROWSER_STEPS} browser calls per run_script). Return your accumulated state and continue in a follow-up turn if needed.`,
        fatal: {
          code: 'INVALID_INPUT',
          message: `Browser script exceeded the limit of ${MAX_BROWSER_STEPS} browser actions per run_script call.`,
        },
      };
    }

    if (call.op === 'downloads') {
      const obs = ctx.getLatestObservation();
      if (obs) {
        return { ok: true, payloadJson: JSON.stringify(obs.downloads ?? []) };
      }
      ctx.incrementSteps();
      const obsRes = await ctx.executeStep(
        { action: 'observe', visual: 'never', ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}) },
        ctx.signal,
      );
      ctx.updateFromResult(obsRes);
      return {
        ok: true,
        payloadJson: JSON.stringify(obsRes.ok ? (obsRes.receipt.observation?.downloads ?? []) : []),
      };
    }

    if (call.op === 'visual_read') {
      if (!ctx.executeVisualRead) {
        return { ok: false, payloadJson: 'visual_read is unavailable in this runtime.', errCode: 'DRIVER_UNAVAILABLE' };
      }
      const firstObj = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] as Record<string, unknown> : {};
      const question = typeof args[0] === 'string' ? args[0].trim() : typeof firstObj.question === 'string' ? firstObj.question.trim() : '';
      if (!question) {
        return { ok: false, payloadJson: 'browser.visualRead(question, opts?) requires a non-empty question string.', errCode: 'INVALID_INPUT' };
      }
      const opts = typeof args[0] === 'string' && args[1] && typeof args[1] === 'object' ? args[1] as Record<string, unknown> : firstObj;
      ctx.incrementSteps();
      const res = await ctx.executeVisualRead({
        question,
        sessionId: ctx.sessionId,
        ...(opts.region && typeof opts.region === 'object' ? { region: opts.region as { x: number; y: number; width: number; height: number } } : {}),
      }, ctx.signal);
      ctx.updateFromResult(res);
      if (!res.ok) {
        return { ok: false, payloadJson: `[${res.error.code}] ${res.error.message}`, errCode: res.error.code };
      }
      return {
        ok: true,
        payloadJson: JSON.stringify({ text: res.receipt.outputs?.visualReadText ?? '' }),
      };
    }

    if (call.op === 'map_tabs') {
      if (!ctx.executeMapTabs) {
        return { ok: false, payloadJson: 'browser.mapTabs is unavailable in this runtime.', errCode: 'DRIVER_UNAVAILABLE' };
      }
      const urls = Array.isArray(args[0]) ? args[0].filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : [];
      if (urls.length === 0 || urls.length > 6) {
        return { ok: false, payloadJson: 'browser.mapTabs(urls, opts?) requires an array of 1 to 6 URLs.', errCode: 'INVALID_INPUT' };
      }
      const opts = args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] as Record<string, unknown> : {};
      ctx.incrementSteps();
      const res = await ctx.executeMapTabs({
        urls,
        sessionId: ctx.sessionId,
        ...(typeof opts.concurrency === 'number' ? { concurrency: Math.trunc(opts.concurrency) } : {}),
        ...(typeof opts.selector === 'string' ? { selector: opts.selector } : {}),
        ...(opts.fields && typeof opts.fields === 'object' && !Array.isArray(opts.fields) ? { fields: opts.fields as Record<string, string> } : {}),
        ...(typeof opts.limit === 'number' ? { limit: Math.trunc(opts.limit) } : {}),
        ...(typeof opts.maxChars === 'number' ? { maxChars: Math.trunc(opts.maxChars) } : {}),
        ...(typeof opts.query === 'string' ? { query: opts.query } : {}),
      }, ctx.signal);
      if (!res.ok) {
        if (FATAL_ERROR_CODES.has(res.error.code)) {
          return { ok: false, payloadJson: res.error.message, errCode: res.error.code, fatal: res.error };
        }
        return { ok: false, payloadJson: `[${res.error.code}] ${res.error.message}`, errCode: res.error.code };
      }
      return { ok: true, payloadJson: JSON.stringify(res.results) };
    }

    if (call.op === 'click_visual') {
      if (!ctx.executeClickVisual) {
        return { ok: false, payloadJson: 'Visual grounding is unavailable in this runtime.', errCode: 'DRIVER_UNAVAILABLE' };
      }
      const firstObj = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] as Record<string, unknown> : {};
      const target = typeof args[0] === 'string' ? args[0].trim() : typeof firstObj.target === 'string' ? firstObj.target.trim() : '';
      if (!target) {
        return { ok: false, payloadJson: 'browser.clickVisual(target, opts?) requires a target description string.', errCode: 'INVALID_INPUT' };
      }
      const opts = typeof args[0] === 'string' && args[1] && typeof args[1] === 'object' ? args[1] as Record<string, unknown> : firstObj;
      ctx.incrementSteps();
      const res = await ctx.executeClickVisual({
        target,
        sessionId: ctx.sessionId,
        ...(opts.expect && typeof opts.expect === 'object' ? { expect: opts.expect as BrowserExpectation } : {}),
      }, ctx.signal);
      ctx.updateFromResult(res);
      if (!res.ok) {
        if (FATAL_ERROR_CODES.has(res.error.code)) {
          return { ok: false, payloadJson: res.error.message, errCode: res.error.code, fatal: res.error };
        }
        return { ok: false, payloadJson: `[${res.error.code}] ${res.error.message}`, errCode: res.error.code };
      }
      return {
        ok: true,
        payloadJson: JSON.stringify(res.receipt.observation ? summarizeObservationForScript(res.receipt.observation) : { ok: true }),
      };
    }

    const built = await this.buildActionInput(call.op, args, ctx);
    if ('error' in built) {
      return { ok: false, payloadJson: built.error, errCode: 'INVALID_INPUT' };
    }

    const priorObs = ctx.getLatestObservation();
    ctx.incrementSteps();
    let res = await ctx.executeStep(built.input, ctx.signal);
    ctx.updateFromResult(res);

    // Automatic DOM-to-visual fallback: when a DOM click misses because the page
    // re-rendered or moved a button into canvas/shadow layers, recover in-place via
    // visual grounding using the node's semantic role + name without wasting an LLM turn.
    if (
      !res.ok
      && res.error.code === 'TARGET_NOT_FOUND'
      && built.input.action === 'click'
      && ctx.executeClickVisual
      && ctx.getStepsExecuted() < MAX_BROWSER_STEPS
    ) {
      const clickInput = built.input;
      const priorNode = priorObs?.nodes.find((n) => n.ref === clickInput.ref);
      const visualTarget = priorNode?.name
        ? `${priorNode.role} "${priorNode.name}"`
        : undefined;
      if (visualTarget) {
        ctx.incrementSteps();
        const visualRes = await ctx.executeClickVisual({
          target: visualTarget,
          sessionId: ctx.sessionId,
          ...(clickInput.expect ? { expect: clickInput.expect } : {}),
        }, ctx.signal);
        ctx.updateFromResult(visualRes);
        if (visualRes.ok || FATAL_ERROR_CODES.has(visualRes.error.code)) {
          res = visualRes;
        }
      }
    }

    if (!res.ok) {
      if (FATAL_ERROR_CODES.has(res.error.code)) {
        return { ok: false, payloadJson: res.error.message, errCode: res.error.code, fatal: res.error };
      }
      return { ok: false, payloadJson: `[${res.error.code}] ${res.error.message}`, errCode: res.error.code };
    }

    if (res.receipt.domQuery) {
      return { ok: true, payloadJson: JSON.stringify(summarizeDomQueryForScript(res.receipt.domQuery)) };
    }
    if (res.receipt.network) {
      return { ok: true, payloadJson: JSON.stringify(summarizeNetworkForScript(res.receipt.network)) };
    }
    if (res.receipt.webMcpResult) {
      return { ok: true, payloadJson: JSON.stringify(summarizeWebMcpForScript(res.receipt.webMcpResult, res.receipt.observation)) };
    }
    if (res.receipt.extracted) {
      return { ok: true, payloadJson: JSON.stringify(summarizeExtractedForScript(res.receipt.extracted)) };
    }
    if (res.receipt.observation) {
      return { ok: true, payloadJson: JSON.stringify(summarizeObservationForScript(res.receipt.observation)) };
    }
    if (res.receipt.tabs) {
      return { ok: true, payloadJson: JSON.stringify({ tabs: res.receipt.tabs }) };
    }
    return { ok: true, payloadJson: JSON.stringify({ ok: true, action: res.receipt.action }) };
  }

  private async ensureRevision(ctx: {
    sessionId?: string;
    signal?: AbortSignal;
    getLatestRevision: () => number;
    updateFromResult: (res: BrowserControlResult) => void;
    executeStep: BrowserScriptStepExecutor;
  }): Promise<number> {
    const existing = ctx.getLatestRevision();
    if (existing > 0) return existing;
    const obsRes = await ctx.executeStep(
      { action: 'observe', visual: 'never', ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}) },
      ctx.signal,
    );
    ctx.updateFromResult(obsRes);
    return ctx.getLatestRevision();
  }

  private async buildActionInput(
    op: string,
    args: unknown[],
    ctx: {
      sessionId?: string;
      signal?: AbortSignal;
      getLatestRevision: () => number;
      updateFromResult: (res: BrowserControlResult) => void;
      executeStep: BrowserScriptStepExecutor;
    },
  ): Promise<{ input: BrowserActionInput } | { error: string }> {
    const base = ctx.sessionId ? { sessionId: ctx.sessionId } : {};
    const asObj = (v: unknown): Record<string, unknown> =>
      v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    const normRef = (v: unknown): string => {
      if (typeof v !== 'string') return '';
      const trimmed = v.trim();
      if (/^e\d+$/i.test(trimmed)) return `xopc-${trimmed.toLowerCase()}`;
      if (/^ax\d+$/i.test(trimmed)) return `xopc-${trimmed.toLowerCase()}`;
      return trimmed;
    };

    switch (op) {
      case 'navigate': {
        const firstObj = asObj(args[0]);
        const url = typeof args[0] === 'string' ? args[0].trim() : typeof firstObj.url === 'string' ? firstObj.url.trim() : '';
        if (!url) return { error: 'browser.navigate(url, opts?) requires a non-empty URL string.' };
        const opts = typeof args[0] === 'string' ? asObj(args[1]) : firstObj;
        return {
          input: {
            ...base,
            action: 'navigate',
            url,
            ...(typeof opts.maxChars === 'number' ? { maxChars: Math.trunc(opts.maxChars) } : {}),
            ...(typeof opts.beforeHeading === 'string' ? { beforeHeading: opts.beforeHeading } : {}),
            ...(opts.expect && typeof opts.expect === 'object' ? { expect: opts.expect as BrowserActionInput extends { expect?: infer E } ? E : never } : {}),
          },
        };
      }
      case 'observe': {
        const opts = asObj(args[0]);
        const visual = opts.visual === 'always' || opts.visual === 'auto' || opts.visual === 'never' ? opts.visual : 'never';
        return { input: { ...base, action: 'observe', visual } };
      }
      case 'extract': {
        const opts = asObj(args[0]);
        const ref = normRef(opts.ref);
        return {
          input: {
            ...base,
            action: 'extract',
            ...(ref ? { ref } : {}),
            ...(typeof opts.query === 'string' && opts.query ? { query: opts.query } : {}),
            ...(typeof opts.offset === 'number' ? { offset: Math.max(0, Math.trunc(opts.offset)) } : {}),
            ...(typeof opts.maxChars === 'number' ? { maxChars: Math.trunc(opts.maxChars) } : {}),
            ...(typeof opts.beforeHeading === 'string' && opts.beforeHeading ? { beforeHeading: opts.beforeHeading } : {}),
          },
        };
      }
      case 'query_dom': {
        let selector = '';
        let fields: Record<string, string> | undefined;
        let limit: number | undefined;
        if (typeof args[0] === 'string') {
          selector = args[0];
          if (args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) {
            fields = args[1] as Record<string, string>;
          }
          if (typeof args[2] === 'number') limit = args[2];
        } else {
          const spec = asObj(args[0]);
          if (typeof spec.selector === 'string') selector = spec.selector;
          if (spec.fields && typeof spec.fields === 'object' && !Array.isArray(spec.fields)) {
            fields = spec.fields as Record<string, string>;
          }
          if (typeof spec.limit === 'number') limit = spec.limit;
        }
        if (!selector.trim()) return { error: 'browser.queryDom(selector, fields?, limit?) requires a CSS selector.' };
        return {
          input: {
            ...base,
            action: 'query_dom',
            selector,
            ...(fields ? { fields } : {}),
            ...(limit !== undefined ? { limit } : {}),
          },
        };
      }
      case 'network': {
        const opts = typeof args[0] === 'string'
          ? { urlIncludes: args[0] }
          : asObj(args[0]);
        return {
          input: {
            ...base,
            action: 'network',
            ...(typeof opts.urlIncludes === 'string' && opts.urlIncludes ? { urlIncludes: opts.urlIncludes } : {}),
            ...(typeof opts.method === 'string' && opts.method ? { method: opts.method } : {}),
            ...(typeof opts.statusMin === 'number' ? { statusMin: Math.trunc(opts.statusMin) } : {}),
            ...(typeof opts.statusMax === 'number' ? { statusMax: Math.trunc(opts.statusMax) } : {}),
            ...(typeof opts.limit === 'number' ? { limit: Math.trunc(opts.limit) } : {}),
            ...(typeof opts.includeBody === 'boolean' ? { includeBody: opts.includeBody } : {}),
            ...(typeof opts.maxBodyChars === 'number' ? { maxBodyChars: Math.trunc(opts.maxBodyChars) } : {}),
          },
        };
      }
      case 'webmcp_call': {
        const firstObj = asObj(args[0]);
        const toolName = typeof args[0] === 'string' ? args[0].trim() : typeof firstObj.toolName === 'string' ? firstObj.toolName.trim() : '';
        if (!toolName) return { error: 'browser.callWebMcp(toolName, args?) requires a non-empty toolName.' };
        const toolArgs = typeof args[0] === 'string'
          ? (args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] as Record<string, unknown> : {})
          : (firstObj.args && typeof firstObj.args === 'object' && !Array.isArray(firstObj.args) ? firstObj.args as Record<string, unknown> : {});
        return {
          input: {
            ...base,
            action: 'webmcp_call',
            toolName,
            args: toolArgs,
          },
        };
      }
      case 'click': {
        const firstObj = asObj(args[0]);
        const ref = typeof args[0] === 'string' ? normRef(args[0]) : normRef(firstObj.ref);
        if (!ref) return { error: 'browser.click(ref, opts?) requires an element ref.' };
        const opts = typeof args[0] === 'string' ? asObj(args[1]) : firstObj;
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return {
          input: {
            ...base,
            action: 'click',
            revision,
            ref,
            ...(opts.expect && typeof opts.expect === 'object' ? { expect: opts.expect as never } : {}),
          },
        };
      }
      case 'click_at': {
        const firstObj = asObj(args[0]);
        const x = typeof args[0] === 'number' ? args[0] : Number(firstObj.x);
        const y = typeof args[0] === 'number' ? Number(args[1]) : Number(firstObj.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: 'browser.clickAt(x, y) requires numeric coordinates.' };
        const opts = typeof args[0] === 'number' ? asObj(args[2]) : firstObj;
        return {
          input: {
            ...base,
            action: 'click_at',
            x,
            y,
            ...(opts.expect && typeof opts.expect === 'object' ? { expect: opts.expect as never } : {}),
          },
        };
      }
      case 'hover': {
        const firstObj = asObj(args[0]);
        const ref = typeof args[0] === 'string' ? normRef(args[0]) : normRef(firstObj.ref);
        if (!ref) return { error: 'browser.hover(ref) requires an element ref.' };
        const opts = typeof args[0] === 'string' ? asObj(args[1]) : firstObj;
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return { input: { ...base, action: 'hover', revision, ref } };
      }
      case 'drag': {
        const firstObj = asObj(args[0]);
        const isRefFirst = typeof args[0] === 'string';
        const fromRef = isRefFirst ? normRef(args[0]) : normRef(firstObj.fromRef ?? firstObj.ref);
        const toRef = isRefFirst && typeof args[1] === 'string' ? normRef(args[1]) : normRef(firstObj.toRef);
        const secondObj = isRefFirst ? asObj(args[1]) : firstObj;
        const thirdObj = isRefFirst && typeof args[1] === 'string' ? asObj(args[2]) : secondObj;
        const fromX = typeof firstObj.fromX === 'number' ? firstObj.fromX : undefined;
        const fromY = typeof firstObj.fromY === 'number' ? firstObj.fromY : undefined;
        const toX = typeof thirdObj.toX === 'number' ? thirdObj.toX : undefined;
        const toY = typeof thirdObj.toY === 'number' ? thirdObj.toY : undefined;
        const deltaX = typeof thirdObj.deltaX === 'number' ? thirdObj.deltaX : undefined;
        const deltaY = typeof thirdObj.deltaY === 'number' ? thirdObj.deltaY : undefined;
        const steps = typeof thirdObj.steps === 'number' ? Math.trunc(thirdObj.steps) : undefined;
        if (!fromRef && (fromX === undefined || fromY === undefined)) {
          return { error: 'browser.drag requires fromRef or { fromX, fromY }.' };
        }
        const revision = fromRef || toRef
          ? (typeof thirdObj.revision === 'number' ? thirdObj.revision : await this.ensureRevision(ctx))
          : undefined;
        return {
          input: {
            ...base,
            action: 'drag',
            ...(revision !== undefined ? { revision } : {}),
            ...(fromRef ? { fromRef } : {}),
            ...(toRef ? { toRef } : {}),
            ...(fromX !== undefined ? { fromX } : {}),
            ...(fromY !== undefined ? { fromY } : {}),
            ...(toX !== undefined ? { toX } : {}),
            ...(toY !== undefined ? { toY } : {}),
            ...(deltaX !== undefined ? { deltaX } : {}),
            ...(deltaY !== undefined ? { deltaY } : {}),
            ...(steps !== undefined ? { steps } : {}),
          },
        };
      }
      case 'fill': {
        const firstObj = asObj(args[0]);
        const isPositional = typeof args[0] === 'string';
        const ref = isPositional ? normRef(args[0]) : normRef(firstObj.ref);
        const rawVal = isPositional ? args[1] : firstObj.value;
        const value = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (!ref) return { error: 'browser.fill(ref, value, opts?) requires an element ref.' };
        const opts = isPositional ? asObj(args[2]) : firstObj;
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return {
          input: {
            ...base,
            action: 'fill',
            revision,
            ref,
            value,
            ...(typeof opts.submit === 'boolean' ? { submit: opts.submit } : {}),
            ...(opts.expect && typeof opts.expect === 'object' ? { expect: opts.expect as never } : {}),
          },
        };
      }
      case 'select': {
        const firstObj = asObj(args[0]);
        const isPositional = typeof args[0] === 'string';
        const ref = isPositional ? normRef(args[0]) : normRef(firstObj.ref);
        const rawVal = isPositional ? args[1] : firstObj.value;
        const value = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
        if (!ref) return { error: 'browser.select(ref, value) requires an element ref.' };
        const opts = isPositional ? asObj(args[2]) : firstObj;
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return { input: { ...base, action: 'select', revision, ref, value } };
      }
      case 'check': {
        const firstObj = asObj(args[0]);
        const isPositional = typeof args[0] === 'string';
        const ref = isPositional ? normRef(args[0]) : normRef(firstObj.ref);
        if (!ref) return { error: 'browser.check(ref, checked?) requires an element ref.' };
        const rawChecked = isPositional ? args[1] : firstObj.checked;
        const checked = typeof rawChecked === 'boolean' ? rawChecked : true;
        const opts = isPositional ? asObj(args[2]) : firstObj;
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return { input: { ...base, action: 'check', revision, ref, checked } };
      }
      case 'press': {
        const firstObj = asObj(args[0]);
        const REF_LIKE_RE = /^(?:xopc-)?(?:e|ax)\d+$/i;
        let key = '';
        let ref = '';
        let opts: Record<string, unknown> = firstObj;
        if (typeof args[0] === 'string' && typeof args[1] === 'string' && REF_LIKE_RE.test(args[0].trim()) && !REF_LIKE_RE.test(args[1].trim())) {
          // Support both browser.press(key, ref?) and browser.press(ref, key).
          ref = normRef(args[0]);
          key = args[1].trim();
          opts = asObj(args[2]);
        } else {
          key = typeof args[0] === 'string' ? args[0].trim() : typeof firstObj.key === 'string' ? firstObj.key.trim() : '';
          opts = typeof args[0] === 'string' ? asObj(args[1]) : firstObj;
          ref = typeof args[0] === 'string' && typeof args[1] === 'string' ? normRef(args[1]) : normRef(opts.ref);
        }
        if (!key) return { error: 'browser.press(key, opts?) requires a key name.' };
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return { input: { ...base, action: 'press', revision, key, ...(ref ? { ref } : {}) } };
      }
      case 'scroll': {
        const firstObj = asObj(args[0]);
        const deltaY: number = typeof args[0] === 'number' ? args[0] : Number(firstObj.deltaY);
        if (!Number.isFinite(deltaY)) return { error: 'browser.scroll(deltaY, opts?) requires a numeric deltaY.' };
        const opts = typeof args[0] === 'number' ? asObj(args[1]) : firstObj;
        const ref = typeof args[0] === 'number' && typeof args[1] === 'string' ? normRef(args[1]) : normRef(opts.ref);
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return { input: { ...base, action: 'scroll', revision, deltaY, ...(ref ? { ref } : {}) } };
      }
      case 'wait': {
        const firstObj = asObj(args[0]);
        const isPositional = typeof args[0] === 'string';
        const rawCondition = isPositional ? args[0] : (firstObj.condition ?? 'page_idle');
        if (rawCondition !== 'page_idle' && rawCondition !== 'text' && rawCondition !== 'visible' && rawCondition !== 'hidden') {
          return { error: 'browser.wait(condition, opts?) requires condition: page_idle | text | visible | hidden.' };
        }
        const opts = isPositional ? asObj(args[1]) : firstObj;
        const ref = normRef(opts.ref);
        const value = typeof opts.value === 'string' ? opts.value : (isPositional && typeof args[1] === 'string' && rawCondition === 'text' ? args[1] : undefined);
        if ((rawCondition === 'visible' || rawCondition === 'hidden') && !ref) {
          return { error: `browser.wait("${rawCondition}", { ref }) requires a ref from browser.observe(), or use browser.wait("page_idle") / browser.queryDom(selector).` };
        }
        if (rawCondition === 'text' && !value) {
          return { error: 'browser.wait("text", { value }) requires a non-empty text value.' };
        }
        const revision = typeof opts.revision === 'number' ? opts.revision : await this.ensureRevision(ctx);
        return {
          input: {
            ...base,
            action: 'wait',
            revision,
            condition: rawCondition,
            ...(value ? { value } : {}),
            ...(ref ? { ref } : {}),
            ...(typeof opts.timeoutMs === 'number' ? { timeoutMs: Math.trunc(opts.timeoutMs) } : {}),
          },
        };
      }
      case 'history': {
        const firstObj = asObj(args[0]);
        const direction = typeof args[0] === 'string' ? args[0] : firstObj.direction;
        if (direction !== 'back' && direction !== 'forward' && direction !== 'reload') {
          return { error: 'browser.history(direction) requires back | forward | reload.' };
        }
        return { input: { ...base, action: 'history', direction } };
      }
      case 'tabs': {
        const firstObj = asObj(args[0]);
        const isPositional = typeof args[0] === 'string';
        const operation = isPositional ? args[0] : (firstObj.operation ?? 'list');
        if (operation !== 'list' && operation !== 'create' && operation !== 'activate' && operation !== 'close') {
          return { error: 'browser.tabs(operation, opts?) requires list | create | activate | close.' };
        }
        const opts = isPositional ? asObj(args[1]) : firstObj;
        const tabId = typeof opts.tabId === 'string' ? opts.tabId : typeof opts.id === 'string' ? opts.id : typeof args[1] === 'string' ? args[1] : undefined;
        return {
          input: {
            ...base,
            action: 'tabs',
            operation,
            ...(tabId ? { tabId } : {}),
            ...(typeof opts.url === 'string' ? { url: opts.url } : {}),
          },
        };
      }
      default:
        return { error: `Unsupported browser helper "${op}".` };
    }
  }
}

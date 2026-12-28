import { createHash } from 'node:crypto';

const UNREACHABLE_CONSECUTIVE_LIMIT = 2;
const UNREACHABLE_WINDOW_MS = 15 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 4;
const MAX_NO_PROGRESS_STREAK = 3;
const MAX_SAME_SCRIPT_RESULT_STREAK = 4;
const MAX_HOST_TIMEOUTS = 2;
const MIN_COOLDOWN_SLEEP_SECS = 10;

const UNREACHABLE_CODES = new Set([
  'DRIVER_UNAVAILABLE',
  'CDP_UNAVAILABLE',
  'BROWSER_UNAVAILABLE',
  'SANDBOX_UNREACHABLE',
  'BROWSER_RUNTIME_FAILED',
]);

const HARD_HOST_BLOCK_CODES = new Set([
  'CAPTCHA_BLOCKED',
  'DATACENTER_IP_BLOCKED',
  'BLOCKED_URL',
  'POLICY_REQUIRES_USER',
]);

const SCRIPT_GOTO_URL_RE = /\.(?:goto|navigate)\s*\(\s*["'`](https?:\/\/[^"'`\s]+)["'`]/gi;
const NODE_BROWSER_IMPORT_RE =
  /(?:\brequire\s*\(\s*['"](?:playwright|playwright-core|@playwright\/test|puppeteer|puppeteer-core)['"]\s*\)|\bimport(?:\s+[^;\n]*\bfrom)?\s*['"](?:playwright|playwright-core|@playwright\/test|puppeteer|puppeteer-core)['"]|\bimport\s*\(\s*['"](?:playwright|playwright-core|@playwright\/test|puppeteer|puppeteer-core)['"]\s*\)|\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\([^)]*(?:chromium|google-chrome|--remote-debugging-port))/i;
const PYTHON_BROWSER_IMPORT_RE =
  /(?:(?:^|[;\n\s"'])(?:import|from)\s+(?:playwright|pyppeteer|selenium)\b|(?:__import__|import_module)\s*\(\s*['"](?:playwright|pyppeteer|selenium)['"]|\bsubprocess\.[a-zA-Z_]+\s*\([^)]*(?:chromium|google-chrome|--remote-debugging-port))/i;
const SHELL_ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export interface BrowserBreakerState {
  consecutiveUnreachableFailures: number;
  lastUnreachableCode?: string;
  lastUnreachableAtMs?: number;
  unreachableRunId?: string;
  consecutiveFailures: number;
  lastFailedCode?: string;
  noProgressStreak: number;
  lastPageFingerprint?: string;
  sameScriptResultStreak: number;
  lastScriptResultHash?: string;
  blockedHosts: Map<string, string>;
  hostTimeouts: Map<string, number>;
  progressBreakerTripped: boolean;
  progressBreakerReason?: string;
}

export interface BrowserBreakerDecision {
  block: boolean;
  code?: string;
  reason?: string;
}

export interface BrowserObservationInput {
  runId: string;
  code?: string;
  url?: string;
  title?: string;
  outputText?: string;
  isError: boolean;
  errorCode?: string;
  takeoverTriggered?: boolean;
  nowMs?: number;
}

export function createBrowserBreakerState(): BrowserBreakerState {
  return {
    consecutiveUnreachableFailures: 0,
    consecutiveFailures: 0,
    noProgressStreak: 0,
    sameScriptResultStreak: 0,
    blockedHosts: new Map<string, string>(),
    hostTimeouts: new Map<string, number>(),
    progressBreakerTripped: false,
  };
}

/** Conversation-scoped persistent unreachable breaker state (15-min TTL across turns). */
const conversationUnreachableMap = new Map<
  string,
  { failures: number; lastCode: string; lastFailureAtMs: number; runId: string }
>();

export function clearConversationBrowserBreakers(conversationId?: string): void {
  if (conversationId) {
    conversationUnreachableMap.delete(conversationId);
  } else {
    conversationUnreachableMap.clear();
  }
}

function isUnreachableExpired(lastFailureAtMs: number | undefined, nowMs: number): boolean {
  if (!lastFailureAtMs) return true;
  return nowMs - lastFailureAtMs >= UNREACHABLE_WINDOW_MS;
}

export function extractTargetHostsFromScript(code: string | undefined): string[] {
  if (!code) return [];
  const hosts = new Set<string>();
  SCRIPT_GOTO_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_GOTO_URL_RE.exec(code)) !== null) {
    const host = parseHttpHost(match[1]);
    if (host) hosts.add(host);
  }
  return [...hosts];
}

export function parseHttpHost(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/**
 * Evaluate whether a `browser` tool call should be blocked before execution.
 */
export function checkBrowserBeforeCall(params: {
  conversationId: string;
  state: BrowserBreakerState;
  code?: string;
  nowMs?: number;
}): BrowserBreakerDecision {
  const nowMs = params.nowMs ?? Date.now();
  const convRecord = conversationUnreachableMap.get(params.conversationId);
  if (
    convRecord
    && convRecord.failures >= UNREACHABLE_CONSECUTIVE_LIMIT
    && !isUnreachableExpired(convRecord.lastFailureAtMs, nowMs)
  ) {
    return {
      block: true,
      code: 'browser_unreachable_circuit_open',
      reason:
        `browser_unreachable_circuit_open: Browser is unreachable (${convRecord.lastCode} after ${convRecord.failures} consecutive failures). `
        + 'It remains unavailable for 15 minutes in this conversation — do not retry `browser`, do not wait/sleep for cooldown, and do not launch Chromium/Playwright via shell. '
        + 'Switch to web_search/web_fetch or report this limitation honestly.',
    };
  }

  if (params.state.progressBreakerTripped) {
    return {
      block: true,
      code: 'browser_progress_circuit_open',
      reason:
        `browser_progress_circuit_open: ${params.state.progressBreakerReason ?? 'Repeated browser failures or lack of progress tripped the run breaker.'} `
        + 'Stop retrying identical browser actions in this run; report verified facts already collected or ask the user how to proceed.',
    };
  }

  const targetHosts = extractTargetHostsFromScript(params.code);
  for (const host of targetHosts) {
    const blockReason = params.state.blockedHosts.get(host);
    if (blockReason) {
      return {
        block: true,
        code: 'browser_host_blocked',
        reason:
          `browser_host_blocked: Host "${host}" is blocked in this run (${blockReason}). `
          + 'Do not keep retrying the same blocked host; use another source, request user takeover when appropriate, or report the verified blocker.',
      };
    }
  }

  return { block: false };
}

/**
 * Record the outcome of a `browser` tool call and return an optional warning/breaker note
 * to append to the tool result.
 */
export function observeBrowserAfterCall(
  conversationId: string,
  state: BrowserBreakerState,
  input: BrowserObservationInput,
): { trippedNote?: string } {
  const nowMs = input.nowMs ?? Date.now();
  const normalizedCode = (input.errorCode ?? '').trim().toUpperCase();

  if (input.takeoverTriggered || normalizedCode === 'APPROVAL_WAITING') {
    // Handing over to the human or suspending for approval resets streak counters so resume starts clean.
    resetBrowserProgressOnHandback(state, parseHttpHost(input.url));
    return {};
  }

  // Track conversation-scoped unreachable failures.
  if (input.isError && UNREACHABLE_CODES.has(normalizedCode)) {
    const existing = conversationUnreachableMap.get(conversationId);
    const prevCount = existing && !isUnreachableExpired(existing.lastFailureAtMs, nowMs)
      ? existing.failures
      : 0;
    const nextCount = prevCount + 1;
    conversationUnreachableMap.set(conversationId, {
      failures: nextCount,
      lastCode: normalizedCode,
      lastFailureAtMs: nowMs,
      runId: input.runId,
    });
    state.consecutiveUnreachableFailures = nextCount;
    state.lastUnreachableCode = normalizedCode;
    state.lastUnreachableAtMs = nowMs;
    state.unreachableRunId = input.runId;
    if (nextCount >= UNREACHABLE_CONSECUTIVE_LIMIT) {
      return {
        trippedNote:
          `[browser_unreachable_circuit_open: Browser failed ${nextCount} times consecutively (${normalizedCode}). `
          + 'Do not retry `browser` or run shell browser workarounds/sleep loops; fall back to web_search/web_fetch or report this limitation.]',
      };
    }
  } else if (!input.isError) {
    conversationUnreachableMap.delete(conversationId);
    state.consecutiveUnreachableFailures = 0;
    state.lastUnreachableCode = undefined;
  }

  const host = parseHttpHost(input.url) ?? extractTargetHostsFromScript(input.code)[0];

  if (input.isError) {
    state.consecutiveFailures += 1;
    state.lastFailedCode = normalizedCode || 'BROWSER_ERROR';

    if (host && HARD_HOST_BLOCK_CODES.has(normalizedCode)) {
      state.blockedHosts.set(host, normalizedCode.toLowerCase());
    }
    if (host && normalizedCode === 'TIMEOUT') {
      const timeouts = (state.hostTimeouts.get(host) ?? 0) + 1;
      state.hostTimeouts.set(host, timeouts);
      if (timeouts >= MAX_HOST_TIMEOUTS) {
        state.blockedHosts.set(host, 'repeated_host_timeout');
      }
    }

    if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      state.progressBreakerTripped = true;
      state.progressBreakerReason = `Browser returned ${state.consecutiveFailures} consecutive errors (last: ${state.lastFailedCode}).`;
      return {
        trippedNote: `[browser_progress_circuit_open: ${state.progressBreakerReason} Stop retrying browser calls in this run and conclude with verified facts or ask the user.]`,
      };
    }
    return {};
  }

  // Successful call resets consecutive error counter.
  state.consecutiveFailures = 0;
  state.lastFailedCode = undefined;

  const trimmedCode = (input.code ?? '').trim();
  const normalizedOut = (input.outputText ?? '').trim().slice(0, 4000);
  const scriptResultHash = shortHash(`${trimmedCode}\0${input.url ?? ''}\0${normalizedOut}`);
  if (state.lastScriptResultHash === scriptResultHash) {
    state.sameScriptResultStreak += 1;
  } else {
    state.lastScriptResultHash = scriptResultHash;
    state.sameScriptResultStreak = 1;
  }

  const pageFingerprint = shortHash(`${input.url ?? ''}\0${input.title ?? ''}\0${normalizedOut}`);
  if (state.lastPageFingerprint === pageFingerprint) {
    state.noProgressStreak += 1;
  } else {
    state.lastPageFingerprint = pageFingerprint;
    state.noProgressStreak = 0;
  }

  if (state.sameScriptResultStreak >= MAX_SAME_SCRIPT_RESULT_STREAK) {
    state.progressBreakerTripped = true;
    state.progressBreakerReason = `Identical browser script returned the exact same result ${state.sameScriptResultStreak} times in a row.`;
    return {
      trippedNote: `[browser_progress_circuit_open: ${state.progressBreakerReason} Change strategy or conclude with verified facts instead of repeating the same script.]`,
    };
  }

  if (state.noProgressStreak >= MAX_NO_PROGRESS_STREAK) {
    return {
      trippedNote:
        `[browser_no_progress_warning: The last ${state.noProgressStreak + 1} browser calls produced no change in URL, title, or output. `
        + 'Inspect what is blocking progress, try a different locator/approach, request user takeover if gated, or finish honestly.]',
    };
  }

  return {};
}

export function resetBrowserProgressOnHandback(state: BrowserBreakerState, host?: string): void {
  state.consecutiveFailures = 0;
  state.noProgressStreak = 0;
  state.sameScriptResultStreak = 0;
  state.lastPageFingerprint = undefined;
  state.lastScriptResultHash = undefined;
  state.progressBreakerTripped = false;
  state.progressBreakerReason = undefined;
  if (host && state.blockedHosts.get(host) === 'captcha_blocked') {
    state.blockedHosts.delete(host);
  }
}

export function isCurrentRunBrowserBreakerTripped(
  conversationId: string,
  runId: string,
  state: BrowserBreakerState,
  nowMs = Date.now(),
): boolean {
  if (state.progressBreakerTripped) return true;
  const convRecord = conversationUnreachableMap.get(conversationId);
  if (
    convRecord
    && convRecord.runId === runId
    && convRecord.failures >= UNREACHABLE_CONSECUTIVE_LIMIT
    && !isUnreachableExpired(convRecord.lastFailureAtMs, nowMs)
  ) {
    return true;
  }
  return false;
}

/**
 * Guardrail active ONLY after the current run has tripped a browser circuit breaker:
 * blocks unmanaged local browser launches/installs and pure cooldown sleep loops via shell
 * while allowing normal workspace commands and `npx playwright test`.
 */
export function checkPostBrowserBreakerBashBlock(params: {
  conversationId: string;
  runId: string;
  state: BrowserBreakerState;
  command: string;
  nowMs?: number;
}): BrowserBreakerDecision {
  if (!isCurrentRunBrowserBreakerTripped(params.conversationId, params.runId, params.state, params.nowMs)) {
    return { block: false };
  }
  const cmd = params.command.trim();
  if (!cmd) return { block: false };
  if (isBashBrowserLaunchBypass(cmd)) {
    return {
      block: true,
      code: 'browser_bash_bypass_blocked',
      reason:
        'browser_bash_bypass_blocked: Browser already tripped a circuit breaker in this run. '
        + 'Do not install or launch Chromium/Chrome/Firefox/Playwright/Puppeteer/Selenium via shell; '
        + 'switch to web_search/web_fetch or conclude with verified facts already collected.',
    };
  }
  if (isPureCooldownSleepCommand(cmd)) {
    return {
      block: true,
      code: 'browser_bash_sleep_blocked',
      reason:
        'browser_bash_sleep_blocked: Browser circuit breakers will not clear from short sleep loops '
        + '(unreachable breakers stay open for 15 minutes; progress breakers stay closed for the rest of this run). '
        + 'Do not sleep waiting for cooldown; conclude with verified facts or use non-browser tools.',
    };
  }
  return { block: false };
}

function splitShellSegments(cmd: string): string[] {
  const segments: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  const flush = () => {
    const trimmed = cur.trim();
    if (trimmed) segments.push(trimmed);
    cur = '';
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i]!;
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === ';' || ch === '\n' || ch === '|') {
        flush();
        if (ch === '|' && cmd[i + 1] === '|') i += 1;
        continue;
      }
      if (ch === '&' && cmd[i + 1] === '&') {
        flush();
        i += 1;
        continue;
      }
    }
    cur += ch;
  }
  flush();
  return segments;
}

function tokenizeShellWords(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  const flush = () => {
    if (cur.length > 0) {
      tokens.push(cur);
      cur = '';
    }
  };
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return tokens;
}

function stripLeadingWrappers(tokens: string[]): string[] {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (SHELL_ENV_ASSIGNMENT_RE.test(tok)) {
      idx += 1;
      continue;
    }
    const base = tok.split('/').pop()?.toLowerCase() ?? '';
    if (base === 'env' || base === 'nohup' || base === 'command' || base === 'exec') {
      idx += 1;
      continue;
    }
    if (base === 'timeout' && idx + 1 < tokens.length) {
      idx += 2;
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function isPlaywrightTest(rest: string[]): boolean {
  const first = rest.find((arg) => !arg.startsWith('-'))?.toLowerCase();
  return first === 'test';
}

export function isBashBrowserLaunchBypass(cmd: string): boolean {
  for (const seg of splitShellSegments(cmd)) {
    const tokens = stripLeadingWrappers(tokenizeShellWords(seg));
    if (tokens.length === 0) continue;
    const verb = tokens[0]!.split('/').pop()?.toLowerCase() ?? '';
    const rest = tokens.slice(1);
    const lowerRest = rest.map((r) => r.toLowerCase());

    if (
      verb === 'chromium'
      || verb === 'chromium-browser'
      || verb === 'google-chrome'
      || verb === 'google-chrome-stable'
      || verb === 'chrome'
      || verb === 'chrome-headless-shell'
      || verb === 'headless_shell'
    ) {
      const versionOrHelpOnly = lowerRest.length > 0 && lowerRest.every((a) => a === '--version' || a === '-v' || a === '--help' || a === '-h');
      if (!versionOrHelpOnly) return true;
    } else if (verb === 'firefox') {
      if (lowerRest.some((a) => a === '--headless' || a === '-headless' || a.startsWith('--remote-debugging-port'))) {
        return true;
      }
    } else if (verb === 'playwright') {
      if (!isPlaywrightTest(rest)) return true;
    } else if (verb === 'puppeteer' || verb === 'pyppeteer') {
      return true;
    } else if (verb === 'npx' || verb === 'pnpx' || verb === 'bunx') {
      const pkgIdx = lowerRest.findIndex((a) => !a.startsWith('-'));
      if (pkgIdx >= 0) {
        const pkg = lowerRest[pkgIdx]!;
        const after = rest.slice(pkgIdx + 1);
        if (pkg === 'playwright' || pkg === 'playwright-core' || pkg.startsWith('playwright@')) {
          if (!isPlaywrightTest(after)) return true;
        } else if (pkg === 'puppeteer' || pkg.startsWith('puppeteer@') || pkg === 'agent-browser') {
          return true;
        }
      }
    } else if (['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'apt', 'apt-get'].includes(verb)) {
      const isInstall = lowerRest.some((a) => a === 'install' || a === 'add' || a === 'i');
      const mentionsBrowserPkg = lowerRest.some((a) =>
        /(?:^|[@/])(playwright|playwright-core|puppeteer|puppeteer-core|pyppeteer|selenium|chromium|google-chrome)(?:[@=<>]|$)/.test(a),
      );
      if (isInstall && mentionsBrowserPkg) return true;
    } else if (verb === 'node') {
      if (NODE_BROWSER_IMPORT_RE.test(seg)) return true;
    } else if (verb === 'python' || verb === 'python3') {
      if (PYTHON_BROWSER_IMPORT_RE.test(seg)) return true;
    }
  }
  return false;
}

export function isPureCooldownSleepCommand(cmd: string): boolean {
  const segments = splitShellSegments(cmd);
  if (segments.length === 0) return false;
  let totalSleepSecs = 0;
  for (const seg of segments) {
    const tokens = stripLeadingWrappers(tokenizeShellWords(seg));
    if (tokens.length === 0) continue;
    const verb = tokens[0]!.split('/').pop()?.toLowerCase() ?? '';
    if (verb === 'sleep') {
      const raw = tokens[1] ?? '';
      const parsed = parseSleepSeconds(raw);
      if (parsed === null) return false;
      totalSleepSecs += parsed;
    } else if (verb === 'echo' || verb === 'true' || verb === ':') {
      continue;
    } else {
      return false;
    }
  }
  return totalSleepSecs >= MIN_COOLDOWN_SLEEP_SECS;
}

function parseSleepSeconds(raw: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([smhd]?)$/i.exec(raw.trim());
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = (match[2] ?? 's').toLowerCase();
  if (unit === 'm') return val * 60;
  if (unit === 'h') return val * 3600;
  if (unit === 'd') return val * 86400;
  return val;
}

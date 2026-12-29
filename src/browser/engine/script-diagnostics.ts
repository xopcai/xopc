/**
 * Structured error diagnostics, recovery hints, status sanitization, and CSP-safe
 * in-page write-guard wrapping for the guarded browser CodeAct engine.
 */

export type BrowserScriptErrorReason =
  | 'timeout'
  | 'aborted'
  | 'stale_ref'
  | 'file_chooser_blocked'
  | 'strict_mode'
  | 'pointer_intercepted'
  | 'element_state'
  | 'target_closed'
  | 'navigation_blocked'
  | 'protected_state'
  | 'write_guard_blocked'
  | 'policy_requires_user'
  | 'outer_dom_reference'
  | 'api_not_supported'
  | 'runtime_error';

export type BrowserScriptErrorKind =
  | 'policy'
  | 'locator'
  | 'navigation'
  | 'lifecycle'
  | 'sandbox'
  | 'runtime';

export interface BrowserScriptErrorMeta {
  api?: string;
  reason: BrowserScriptErrorReason;
  kind: BrowserScriptErrorKind;
}

export interface BrowserScriptDiagnostic {
  errorMeta: BrowserScriptErrorMeta;
  hint?: string;
}

const OUTER_DOM_GLOBAL_RE = /\b(document|window|localStorage|sessionStorage|navigator|location|HTMLElement)\s+is\s+not\s+defined\b/i;
const FILE_CHOOSER_BLOCKED_RE = /file_chooser_blocked|opened a file picker|file chooser/i;
const STRICT_MODE_RE = /strict mode violation|resolved to \d+ elements/i;
const POINTER_INTERCEPTED_RE = /intercepts pointer events|element is not clickable|another element would receive the click/i;
const STALE_REF_RE = /stale_ref|unknown ref|element ref .* is no longer|element is not attached to the DOM/i;
const ELEMENT_STATE_RE = /element is not visible|element is not enabled|element is outside of the viewport|waiting for locator/i;
const TARGET_CLOSED_RE = /target closed|page has been closed|browser has been closed|context has been closed|execution context was destroyed/i;
const PROTECTED_STATE_RE = /protected state|protected_state|vault credentials are active/i;
const NAV_BLOCKED_RE = /blocked_url|ssrf|cross-domain|domain policy|navigation to .* is blocked/i;
const WRITE_GUARD_RE = /write_guard_blocked|duplicate submit|consequential browser action|consequential click|programmatic form submission/i;
const API_UNSUPPORTED_RE = /is not a function|not supported|unsupported operation|unknown rpc op/i;

/**
 * Classify a browser script error into a closed-vocabulary diagnostic + actionable recovery hint.
 */
export function classifyBrowserScriptError(
  message: string,
  options?: { code?: string; formProtected?: boolean },
): BrowserScriptDiagnostic {
  const code = options?.code ?? '';
  const formProtected = options?.formProtected === true;

  if (code === 'WRITE_GUARD_BLOCKED' || WRITE_GUARD_RE.test(message)) {
    return {
      errorMeta: { reason: 'write_guard_blocked', kind: 'policy' },
      hint: 'A write/submit action was blocked by the browser write guard. Inspect the page state via page.observe() before deciding whether user confirmation or takeover is needed.',
    };
  }
  if (code === 'POLICY_REQUIRES_USER' || code === 'TAKEOVER_REQUIRED') {
    return {
      errorMeta: { reason: 'policy_requires_user', kind: 'policy' },
      hint: 'This action requires manual user takeover. Wait for the user to complete it and hand control back.',
    };
  }
  if (code === 'FILE_CHOOSER_BLOCKED' || FILE_CHOOSER_BLOCKED_RE.test(message)) {
    return {
      errorMeta: { reason: 'file_chooser_blocked', kind: 'policy' },
      hint: 'Native OS file pickers are suppressed during automation. Call `setInputFiles(paths)` on the file input or the button that opens the file picker instead.',
    };
  }
  if (code === 'BLOCKED_URL' || NAV_BLOCKED_RE.test(message)) {
    return {
      errorMeta: { reason: 'navigation_blocked', kind: 'navigation' },
      hint: 'Navigation to this host or protocol is restricted by browser security policy. Stay within allowed public origins.',
    };
  }
  if (PROTECTED_STATE_RE.test(message) || (formProtected && /page\.evaluate|screenshot|networkLog/i.test(message))) {
    return {
      errorMeta: { reason: 'protected_state', kind: 'policy' },
      hint: 'Credential protection is active on this document; DOM/script/screenshot reads are disabled until navigation or form submission completes.',
    };
  }
  const outerDomMatch = OUTER_DOM_GLOBAL_RE.exec(message);
  if (outerDomMatch) {
    return {
      errorMeta: { api: outerDomMatch[1], reason: 'outer_dom_reference', kind: 'sandbox' },
      hint: `\`${outerDomMatch[1]}\` only exists inside the browser page, not the outer sandbox. Wrap DOM access inside \`await page.evaluate(() => ...)\` or use \`page.observe()\` / locators.`,
    };
  }
  if (STALE_REF_RE.test(message)) {
    return {
      errorMeta: { reason: 'stale_ref', kind: 'locator' },
      hint: 'The page DOM changed since the last observation. Call `await page.observe()` to refresh element refs before interacting.',
    };
  }
  if (STRICT_MODE_RE.test(message)) {
    return {
      errorMeta: { reason: 'strict_mode', kind: 'locator' },
      hint: 'The locator matched multiple elements. Narrow it with `.first()`, `.nth(i)`, `.filter(...)`, or use an exact ref from `await page.observe()`.',
    };
  }
  if (POINTER_INTERCEPTED_RE.test(message)) {
    return {
      errorMeta: { reason: 'pointer_intercepted', kind: 'locator' },
      hint: 'Another element (such as a modal, banner, or sticky header) is covering the target. Dismiss the overlay or call `.scrollIntoViewIfNeeded()` first.',
    };
  }
  if (TARGET_CLOSED_RE.test(message)) {
    return {
      errorMeta: { reason: 'target_closed', kind: 'lifecycle' },
      hint: 'The active tab or frame navigated/closed mid-operation. Check `await page.tabs()` and `await page.observe()` to re-orient.',
    };
  }
  if (code === 'TIMEOUT' || /timed out|timeout \d+ms exceeded/i.test(message)) {
    return {
      errorMeta: { reason: 'timeout', kind: 'lifecycle' },
      hint: 'The operation timed out. Use `await page.observe()` to check whether the page is still loading, blocked by a dialog/login, or using a different selector.',
    };
  }
  if (code === 'ABORTED') {
    return {
      errorMeta: { reason: 'aborted', kind: 'lifecycle' },
    };
  }
  if (ELEMENT_STATE_RE.test(message)) {
    return {
      errorMeta: { reason: 'element_state', kind: 'locator' },
      hint: 'The target element was not visible or ready. Call `await page.waitForSettled()` and `await page.observe()` to inspect current controls.',
    };
  }
  if (API_UNSUPPORTED_RE.test(message)) {
    return {
      errorMeta: { reason: 'api_not_supported', kind: 'sandbox' },
      hint: 'Only the documented `page`, `vault`, `user`, `playbooks`, and `state` sandbox APIs are available. For custom page queries use `await page.evaluate((arg) => ..., arg)`.',
    };
  }
  return {
    errorMeta: { reason: 'runtime_error', kind: 'runtime' },
  };
}

// ── Live Status Text Sanitizer ────────────────────────────────────────────────

const MAX_STATUS_UTF16_CHARS = 48;
const MAX_STATUS_CJK_CHARS = 24;
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g;

const STATUS_URL_RE = /\bhttps?:\/\/|\bwww\.|\.com\b|\.cn\b|\.org\b|\.net\b/i;
const STATUS_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const STATUS_REF_RE = /(?:^|\s)@e\d+\b/i;
const STATUS_SELECTOR_RE = /(?:^|\s)(?:#[A-Za-z_][\w-]{1,}\b|\.[A-Za-z_][\w-]{1,}\s*[.#[\s>+~]|\[[A-Za-z_-]+(?:[~|^$*]?=|\])|(?:#|\.)\S+\s*[>+~]\s*\S+)/;
const STATUS_SECRET_RE = /\b(?:password|passwd|pwd|otp|cvv|cvc|pin|secret|token|bearer|apikey|api_key|cookie|sessionid|sk-[A-Za-z0-9_-]{6,}|ghp_[A-Za-z0-9]{6,}|AKIA[0-9A-Z]{8,})\b|密码|验证码|口令|密钥|卡号|安全码/i;
const STATUS_GROUPED_DIGITS_RE = /\b\d{3,4}[-\s]\d{3,4}(?:[-\s]\d{3,4})?\b/;
const STATUS_INPUT_DIGIT_CONTEXT_RE = /(?:输入|填写|键入|enter|type|fill|code|otp|pin|phone|tel|mobile|card)/i;

/** Allowed contextual 4+ digit patterns (calendar years, transit/flight codes, 12306). */
const SAFE_DIGIT_RUN_RE = /^(?:(?:19|20)\d{2}(?:年|-\d{1,2}(?:-\d{1,2})?)?|12306|[A-Z]{1,2}\d{3,4})$/;

/**
 * Sanitize and validate a short live status line emitted by a browser script.
 * Returns `null` if empty or if it risks leaking URLs, DOM selectors, PII, or secrets.
 */
export function sanitizeBrowserStatusText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\r\n\t\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length > MAX_STATUS_UTF16_CHARS) return null;

  const cjkCount = cleaned.match(CJK_CHAR_RE)?.length ?? 0;
  if (cjkCount > MAX_STATUS_CJK_CHARS) return null;

  if (
    STATUS_URL_RE.test(cleaned)
    || STATUS_EMAIL_RE.test(cleaned)
    || STATUS_REF_RE.test(cleaned)
    || STATUS_SELECTOR_RE.test(cleaned)
    || STATUS_SECRET_RE.test(cleaned)
    || STATUS_GROUPED_DIGITS_RE.test(cleaned)
  ) {
    return null;
  }

  // Block raw >=4-digit runs (phone numbers, OTPs, account/order IDs) except narrow safe transit/date literals.
  const digitRuns = cleaned.match(/[A-Z]{0,2}\d{4,}(?:年|-\d{1,2}(?:-\d{1,2})?)?/g);
  if (digitRuns) {
    if (STATUS_INPUT_DIGIT_CONTEXT_RE.test(cleaned)) return null;
    for (const run of digitRuns) {
      if (!SAFE_DIGIT_RUN_RE.test(run)) return null;
    }
  }

  return cleaned;
}

// ── CSP-Safe In-Page `page.evaluate()` Write Guard ───────────────────────────

export interface EvaluateWriteGuardViolation {
  kind: 'payment' | 'consequential';
  tag: string;
  label: string;
}

export const EVAL_WRITE_GUARD_VIOLATION_KEY = '__xopcEvalWriteGuardViolation';
export const EVAL_WRITE_GUARD_OK_KEY = '__xopcEvalOk';

/**
 * Wraps a `page.evaluate()` expression in a CSP-safe IIFE that temporarily guards
 * `HTMLElement.prototype.click`, `HTMLFormElement.prototype.submit`, and
 * `HTMLFormElement.prototype.requestSubmit`.
 *
 * Even if the evaluated script catches and swallows the thrown error inside `try/catch`,
 * the wrapper returns `{ __xopcEvalWriteGuardViolation }` after restoring prototypes so
 * the host controller can enforce a non-swallowable interrupt.
 */
export function wrapEvaluateWithWriteGuard(
  scriptToEval: string,
  options: {
    paymentPattern: RegExp;
    consequentialPattern: RegExp;
    blockConsequential: boolean;
    /** True when `scriptToEval` is already a valid JS expression (e.g. function invocation); false for arbitrary raw strings. */
    isExpression?: boolean;
  },
): string {
  const paySrc = JSON.stringify(options.paymentPattern.source);
  const payFlags = JSON.stringify(options.paymentPattern.flags);
  const consSrc = JSON.stringify(options.consequentialPattern.source);
  const consFlags = JSON.stringify(options.consequentialPattern.flags);
  const blockConsequential = options.blockConsequential ? 'true' : 'false';
  const isExpression = options.isExpression !== false;
  // For multi-statement raw strings (e.g. `const x = 1; x + 2`), avoid wrapping directly in `await (...)`
  // which is a SyntaxError for declarations; detect statement keywords and run in a block or eval safely.
  const looksLikeStatement = !isExpression && /^\s*(?:const|let|var|if|for|while|switch|try|function|class|return)\b/.test(scriptToEval);
  const evalInvocation = looksLikeStatement
    ? `await (async () => {\n${scriptToEval}\n})()`
    : `await (${scriptToEval}\n)`;

  return `(async () => {
  const __paymentRe = new RegExp(${paySrc}, ${payFlags});
  const __consequentialRe = new RegExp(${consSrc}, ${consFlags});
  const __blockConsequential = ${blockConsequential};
  const __canPatch = (proto, prop) => {
    if (!proto) return false;
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, prop);
      return !desc || desc.writable === true || desc.configurable === true;
    } catch { return false; }
  };
  const __hasHtmlEl = typeof HTMLElement !== 'undefined' && HTMLElement.prototype;
  const __hasHtmlForm = typeof HTMLFormElement !== 'undefined' && HTMLFormElement.prototype;
  const __hasEventTarget = typeof EventTarget !== 'undefined' && EventTarget.prototype;
  const __origClick = __hasHtmlEl && __canPatch(HTMLElement.prototype, 'click') ? HTMLElement.prototype.click : null;
  const __origSubmit = __hasHtmlForm && __canPatch(HTMLFormElement.prototype, 'submit') ? HTMLFormElement.prototype.submit : null;
  const __origRequestSubmit = __hasHtmlForm && __canPatch(HTMLFormElement.prototype, 'requestSubmit') ? HTMLFormElement.prototype.requestSubmit : null;
  const __origDispatchEvent = __hasEventTarget && __canPatch(EventTarget.prototype, 'dispatchEvent') ? EventTarget.prototype.dispatchEvent : null;
  let __patchedClick = false;
  let __patchedSubmit = false;
  let __patchedRequestSubmit = false;
  let __patchedDispatchEvent = false;
  let __violation = null;
  const __extractLabel = (el) => {
    if (!el || typeof el !== 'object') return '';
    const parts = [
      typeof el.innerText === 'string' ? el.innerText : '',
      typeof el.value === 'string' ? el.value : '',
      typeof el.getAttribute === 'function' ? (el.getAttribute('aria-label') || '') : '',
      typeof el.getAttribute === 'function' ? (el.getAttribute('title') || '') : '',
    ];
    return parts.join(' ').replace(/\\s+/g, ' ').trim().slice(0, 120);
  };
  const __checkElementAction = (el, fallbackTag, forceConsequential) => {
    const tag = (el && typeof el.tagName === 'string' ? el.tagName : fallbackTag).toLowerCase();
    const type = (el && typeof el.type === 'string' ? el.type : '').toLowerCase();
    const label = __extractLabel(el);
    if (__paymentRe.test(label)) {
      __violation = { kind: 'payment', tag: tag || fallbackTag, label: label || 'payment' };
      throw new Error('__XOPC_EVAL_WRITE_GUARD__:payment:' + __violation.label);
    }
    if (__blockConsequential && (forceConsequential || type === 'submit' || __consequentialRe.test(label))) {
      __violation = { kind: 'consequential', tag: tag || fallbackTag, label: label || 'submit' };
      throw new Error('__XOPC_EVAL_WRITE_GUARD__:consequential:' + __violation.label);
    }
  };
  try {
    if (__origClick) {
      HTMLElement.prototype.click = function(...__args) {
        __checkElementAction(this, 'element', false);
        return __origClick.apply(this, __args);
      };
      __patchedClick = true;
    }
    if (__origSubmit && __blockConsequential) {
      HTMLFormElement.prototype.submit = function() {
        __violation = { kind: 'consequential', tag: 'form', label: 'form.submit()' };
        throw new Error('__XOPC_EVAL_WRITE_GUARD__:consequential:form.submit()');
      };
      __patchedSubmit = true;
    }
    if (typeof __origRequestSubmit === 'function') {
      HTMLFormElement.prototype.requestSubmit = function(__submitter) {
        const label = __submitter ? __extractLabel(__submitter) : 'form.requestSubmit()';
        if (__paymentRe.test(label)) {
          __violation = { kind: 'payment', tag: 'form', label: label || 'payment' };
          throw new Error('__XOPC_EVAL_WRITE_GUARD__:payment:' + __violation.label);
        }
        if (__blockConsequential) {
          __violation = { kind: 'consequential', tag: 'form', label: label || 'form.requestSubmit()' };
          throw new Error('__XOPC_EVAL_WRITE_GUARD__:consequential:' + __violation.label);
        }
        return __origRequestSubmit.apply(this, arguments);
      };
      __patchedRequestSubmit = true;
    }
    if (typeof __origDispatchEvent === 'function') {
      EventTarget.prototype.dispatchEvent = function(__event) {
        const evType = __event && typeof __event.type === 'string' ? __event.type.toLowerCase() : '';
        if (evType === 'click') {
          __checkElementAction(this, 'element', false);
        } else if (evType === 'submit') {
          __checkElementAction(this, 'form', true);
        }
        return __origDispatchEvent.apply(this, arguments);
      };
      __patchedDispatchEvent = true;
    }
  } catch {
    // Frozen or non-writable prototypes: skip patching safely rather than breaking evaluation.
  }
  try {
    const __value = ${evalInvocation};
    if (__violation) return { ${EVAL_WRITE_GUARD_VIOLATION_KEY}: __violation };
    return { ${EVAL_WRITE_GUARD_OK_KEY}: true, value: __value };
  } catch (__err) {
    if (__violation) return { ${EVAL_WRITE_GUARD_VIOLATION_KEY}: __violation };
    throw __err;
  } finally {
    try {
      if (__patchedClick && __origClick) HTMLElement.prototype.click = __origClick;
      if (__patchedSubmit && __origSubmit) HTMLFormElement.prototype.submit = __origSubmit;
      if (__patchedRequestSubmit && typeof __origRequestSubmit === 'function') HTMLFormElement.prototype.requestSubmit = __origRequestSubmit;
      if (__patchedDispatchEvent && typeof __origDispatchEvent === 'function') EventTarget.prototype.dispatchEvent = __origDispatchEvent;
    } catch {
      // Ignore restoration errors on sealed environments.
    }
  }
})()`;
}

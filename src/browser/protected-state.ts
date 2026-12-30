import { createHash } from 'node:crypto';

const PROTECTED_TTL_MS = 30 * 60 * 1000;
const MAX_PROTECTED_VALUES = 16;
const MIN_PROTECTED_VALUE_LEN = 3;

const ALLOWED_NETWORK_CONTENT_TYPE_RE =
  /^(?:application\/(?:json|[\w.+-]+\+json|graphql|x-www-form-urlencoded)|text\/(?:plain|json|csv|tab-separated-values))/i;
const JSON_CONTENT_TYPE_RE = /^application\/(?:json|[\w.+-]+\+json|graphql)|^text\/json/i;
const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|eot|otf|map|mp4|mp3|webm|wasm)(?:[?#]|$)/i;

const ALWAYS_SENSITIVE_TOKENS = new Set([
  'token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'pwd',
  'passphrase', 'passcode', 'auth', 'authorization', 'oauth', 'jwt', 'credential',
  'credentials', 'signature', 'nonce', 'otp', 'totp', 'hotp', 'cvv', 'cvc', 'csc',
  'csrf', 'xsrf', 'vcode', 'smscode', 'authcode', 'verifycode', 'jsessionid',
  'phpsessid', 'ssn', 'passport', 'idcard', 'bankcard', 'phone', 'mobile',
  'cellphone', 'telephone',
]);

const EXACT_SENSITIVE_KEYS = new Set([
  'code', 'session', 'sid', 'sig', 'sign', 'ticket', 'pin', 'pan', 'apikey',
  'secretkey', 'accesskey', 'accesskeyid', 'secretaccesskey', 'privatekey',
  'signingkey', 'encryptionkey', 'masterkey', 'sessionid', 'sessionkey',
  'sessiontoken', 'sessionsecret', 'accesstoken', 'refreshtoken', 'idtoken',
  'csrftoken', 'xsrftoken', 'authenticitytoken', 'clientsecret', 'appsecret',
  'paysign', 'reqsign', 'apisign', 'idnumber', 'identitycard', 'identitynumber',
  'nationalid', 'citizenid', 'cardnumber', 'cardno', 'bankaccount', 'phonenumber',
]);

const BLOCKED_PROTECTED_OPS = new Set([
  'page.evaluate',
  'locator.evaluate',
  'locator.evaluateAll',
  'locator.inputValue',
  'ref.inputValue',
  'page.screenshot',
  'locator.screenshot',
  'page.pdf',
]);

const MUTATING_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function normalizeDocumentKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildProtectedVariants(value: string): string[] {
  const variants = new Set<string>();
  const add = (candidate: string) => {
    if (candidate.length >= MIN_PROTECTED_VALUE_LEN) variants.add(candidate);
  };
  add(value);
  try {
    const jsonEscaped = JSON.stringify(value).slice(1, -1);
    add(jsonEscaped);
  } catch {
    // Ignore serialization edge cases.
  }
  add(escapeHtmlText(value));
  try {
    const encoded = encodeURIComponent(value);
    add(encoded);
    add(encoded.replaceAll('%20', '+'));
  } catch {
    // Ignore malformed surrogate pairs.
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

/**
 * Runtime Protected State engaged after injecting Vault secrets into a page.
 * Blocks script evaluation, screenshots, and attribute/XPath side-channel selectors while
 * redacting all occurrences of protected values (and encoded spellings) from tool outputs.
 */
export class BrowserProtectedState {
  private documentKey: string | undefined;
  private enteredAtMs = 0;
  private values: string[] = [];
  private variants: string[] = [];

  enter(documentUrl: string, rawValues: readonly string[], nowMs = Date.now()): void {
    const nextDoc = normalizeDocumentKey(documentUrl);
    if (this.documentKey && this.documentKey !== nextDoc) {
      this.release();
    }
    this.documentKey = nextDoc;
    this.enteredAtMs = nowMs;
    const seen = new Set(this.values);
    for (const raw of rawValues) {
      const val = raw.trim();
      if (val.length < MIN_PROTECTED_VALUE_LEN || seen.has(val)) continue;
      seen.add(val);
      this.values.push(val);
      if (this.values.length > MAX_PROTECTED_VALUES) {
        this.values.shift();
      }
    }
    const allVariants = new Set<string>();
    for (const v of this.values) {
      for (const variant of buildProtectedVariants(v)) {
        allVariants.add(variant);
      }
    }
    this.variants = [...allVariants].sort((a, b) => b.length - a.length);
  }

  release(): void {
    this.documentKey = undefined;
    this.enteredAtMs = 0;
    this.values = [];
    this.variants = [];
  }

  isActive(currentUrl: string, nowMs = Date.now()): boolean {
    if (!this.documentKey || this.values.length === 0) return false;
    if (nowMs - this.enteredAtMs >= PROTECTED_TTL_MS) {
      this.release();
      return false;
    }
    if (normalizeDocumentKey(currentUrl) !== this.documentKey) {
      this.release();
      return false;
    }
    return true;
  }

  assertCommandAllowed(
    op: string,
    currentUrl: string,
    selectors?: readonly string[],
    nowMs = Date.now(),
  ): void {
    if (!this.isActive(currentUrl, nowMs)) return;

    if (BLOCKED_PROTECTED_OPS.has(op)) {
      throw new Error(
        `FORM_PROTECTED: "${op}" is blocked while secure credentials remain protected on this page. `
        + 'Use semantic locators/snapshots to submit or navigate to a new document first.',
      );
    }

    if (op === 'locator.getAttribute' && selectors?.some((sel) => sel.trim().toLowerCase() === 'value')) {
      throw new Error(
        'FORM_PROTECTED: Reading the "value" attribute is blocked while secure credentials remain protected on this page.',
      );
    }

    if (selectors) {
      for (const sel of selectors) {
        const trimmed = sel.trim();
        if (!trimmed) continue;
        // Block attribute value probes (e.g. input[value^="a"]) and XPath selectors while protected.
        if (/\[[^\]]*\]/.test(trimmed) || /^(?:xpath=|\/\/)/i.test(trimmed)) {
          throw new Error(
            'FORM_PROTECTED: Attribute and XPath selectors are blocked while secure credentials remain protected on this page. '
            + 'Use semantic locators (getByRole/getByLabel/getByText) instead.',
          );
        }
      }
    }
  }

  redactText(input: string, currentUrl: string, nowMs = Date.now()): string {
    if (!this.isActive(currentUrl, nowMs) || !input) return input;
    let out = input;
    for (const variant of this.variants) {
      if (out.includes(variant)) {
        out = out.split(variant).join('[REDACTED]');
      }
    }
    return out;
  }

  redactOutput(value: unknown, currentUrl: string, nowMs = Date.now(), depth = 0): unknown {
    if (!this.isActive(currentUrl, nowMs) || depth > 12 || value === null || value === undefined) {
      return value;
    }
    if (typeof value === 'string') {
      return this.redactText(value, currentUrl, nowMs);
    }
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      return value.map((item) => this.redactOutput(item, currentUrl, nowMs, depth + 1));
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const cleanKey = this.redactText(k, currentUrl, nowMs);
        out[cleanKey] = this.redactOutput(v, currentUrl, nowMs, depth + 1);
      }
      return out;
    }
    return value;
  }
}

function splitIdentifierTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveFieldKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normalized) return false;
  if (EXACT_SENSITIVE_KEYS.has(normalized) || ALWAYS_SENSITIVE_TOKENS.has(normalized)) return true;
  const tokens = splitIdentifierTokens(key);
  return tokens.some((tok) => ALWAYS_SENSITIVE_TOKENS.has(tok));
}

function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveFieldKey(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactJsonValue(v, depth + 1);
    }
  }
  return out;
}

export function isBufferableNetworkResponse(url: string, contentType: string): boolean {
  if (!contentType || !ALLOWED_NETWORK_CONTENT_TYPE_RE.test(contentType)) return false;
  if (STATIC_ASSET_EXT_RE.test(url)) return false;
  return true;
}

/**
 * Redact sensitive keys/tokens from a buffered HTTP response body (JSON, form-encoded, or text)
 * while preserving harmless business fields such as `fareCode`, `ticketPrice`, or `sessionCount`.
 */
export function redactSensitiveNetworkPayload(
  rawBody: string,
  contentType: string,
  maxChars = 4_000,
): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return '';
  let redacted = trimmed;

  if (JSON_CONTENT_TYPE_RE.test(contentType) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      redacted = JSON.stringify(redactJsonValue(parsed));
    } catch {
      // Fall through to key=value regex redaction for malformed JSON.
    }
  } else if (/x-www-form-urlencoded/i.test(contentType)) {
    try {
      const params = new URLSearchParams(trimmed);
      for (const key of [...params.keys()]) {
        if (isSensitiveFieldKey(key)) {
          params.set(key, '[REDACTED]');
        }
      }
      redacted = params.toString();
    } catch {
      // Fall through.
    }
  }

  // Fallback scrub for bearer JWTs and inline key=value secret pairs in plain text.
  redacted = redacted
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');

  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars)}… [truncated ${redacted.length - maxChars} chars]`;
}

/**
 * Tracks consequential submit activations and mutating network requests on the current
 * document to prevent accidental duplicate form submissions or double-orders.
 */
export class BrowserWriteGuard {
  private documentKey = '';
  private mutatingRequests = 0;
  private readonly submittedControls = new Map<string, { label: string; atMs: number; mutatingCountAtSubmit: number }>();

  onNavigate(url: string): void {
    const nextDoc = normalizeDocumentKey(url);
    if (nextDoc !== this.documentKey) {
      this.documentKey = nextDoc;
      this.mutatingRequests = 0;
      this.submittedControls.clear();
    }
  }

  onHttpRequest(method: string, url: string, status?: number): void {
    if (!MUTATING_HTTP_METHODS.has(method.toUpperCase())) return;
    if (status !== undefined && status >= 400) return;
    if (!this.documentKey) this.documentKey = normalizeDocumentKey(url);
    this.mutatingRequests += 1;
  }

  controlHash(url: string, tag: string, label: string): string {
    const key = `${normalizeDocumentKey(url)}\0${tag.toLowerCase()}\0${label.trim().toLowerCase()}`;
    return createHash('sha256').update(key).digest('hex').slice(0, 16);
  }

  isDuplicateSubmit(url: string, tag: string, label: string): {
    duplicate: boolean;
    reason?: string;
  } {
    this.onNavigate(url);
    const hash = this.controlHash(url, tag, label);
    const prev = this.submittedControls.get(hash);
    if (prev && this.mutatingRequests > prev.mutatingCountAtSubmit) {
      return {
        duplicate: true,
        reason:
          `DUPLICATE_SUBMIT_BLOCKED: Control "${label || tag}" on this page was already activated and triggered a mutating request. `
          + 'Check the page or order status instead of submitting again.',
      };
    }
    return { duplicate: false };
  }

  recordSubmit(url: string, tag: string, label: string, nowMs = Date.now()): void {
    this.onNavigate(url);
    const hash = this.controlHash(url, tag, label);
    this.submittedControls.set(hash, {
      label,
      atMs: nowMs,
      mutatingCountAtSubmit: this.mutatingRequests,
    });
  }

  checkAndRecordSubmit(url: string, tag: string, label: string, nowMs = Date.now()): {
    duplicate: boolean;
    reason?: string;
  } {
    const check = this.isDuplicateSubmit(url, tag, label);
    if (check.duplicate) return check;
    this.recordSubmit(url, tag, label, nowMs);
    return { duplicate: false };
  }

  reset(): void {
    this.documentKey = '';
    this.mutatingRequests = 0;
    this.submittedControls.clear();
  }
}

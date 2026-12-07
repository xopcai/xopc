import { redactBrowserUrl } from './url-redact.js';

export interface BrowserNetworkEntry {
  url: string;
  method: string;
  status: number;
  contentType?: string;
  resourceType?: string;
  timestamp: number;
  bodyJson?: unknown;
  bodyPreview?: string;
  bodyTruncated?: boolean;
}

export interface BrowserNetworkResult {
  sessionId: string;
  tabId: string;
  revision: number;
  url: string;
  title: string;
  totalBuffered: number;
  returnedCount: number;
  entries: BrowserNetworkEntry[];
}

export interface BrowserNetworkFilterOptions {
  urlIncludes?: string;
  method?: string;
  statusMin?: number;
  statusMax?: number;
  limit?: number;
  includeBody?: boolean;
  maxBodyChars?: number;
}

export interface BrowserEnvironmentConfig {
  locale?: string;
  timezoneId?: string;
  acceptLanguage?: string;
}

export interface ResolvedBrowserEnvironment {
  locale: string;
  timezoneId: string;
  acceptLanguage: string;
}

export const MAX_BUFFERED_NETWORK_ENTRIES = 40;
const MAX_STORED_BODY_CHARS = 32_000;
const MAX_JSON_DEPTH = 12;
const MAX_JSON_ARRAY_ITEMS = 200;
const MAX_JSON_KEYS = 200;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 30;
const DEFAULT_MAX_BODY_CHARS = 4_000;
const MAX_BODY_CHARS_LIMIT = 16_000;
const TOTAL_RETURN_BODY_BUDGET = 16_000;

const SENSITIVE_JSON_KEY_RE = /^(?:pass(?:word|wd)?|secret(?:_?key)?|token|access_?token|refresh_?token|id_?token|api_?key|auth(?:orization)?|cookie|set-?cookie|session(?:_?id)?|sid|jwt|private_?key|credential|csrf(?:_?token)?|xsrf(?:_?token)?|otp|cvv|cvc|ssn|card_?num(?:ber)?|credit_?card)$/i;

const SENSITIVE_VALUE_PATTERNS = [
  /^Bearer\s+\S{12,}$/i,
  /^Basic\s+[A-Za-z0-9+/=]{12,}$/i,
  /^sk-[A-Za-z0-9_-]{16,}$/,
  /^sk_(?:live|test)_[A-Za-z0-9]{16,}$/,
  /^gh[pousr]_[A-Za-z0-9]{20,}$/,
  /^AIza[0-9A-Za-z_-]{30,}$/,
  /^eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}$/,
];

const TEXT_SECRET_INLINE_RE = /("(?:token|access_?token|refresh_?token|id_?token|password|passwd|secret|api_?key|authorization|session_?id|jwt|private_?key|cookie|csrf_?token)"\s*:\s*")([^"]*)(")/gi;
const TEXT_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const TEXT_JWT_RE = /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}\b/g;

const BINARY_CONTENT_TYPE_RE = /^(?:image\/|font\/|video\/|audio\/|text\/css\b|text\/javascript\b|application\/javascript\b|application\/octet-stream\b|application\/wasm\b|application\/pdf\b|application\/zip\b)/i;
const JSON_CONTENT_TYPE_RE = /\bjson\b|\+json\b|graphql/i;

/**
 * Determine whether a network response should be passively buffered for read-only inspection.
 * Captures XHR/Fetch and JSON/GraphQL API payloads while ignoring static assets and binary blobs.
 */
export function isCapturableNetworkResponse(
  rawUrl: string,
  resourceType?: string,
  contentType?: string,
): boolean {
  if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) return false;
  const ct = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (ct && BINARY_CONTENT_TYPE_RE.test(ct)) return false;
  if (ct && JSON_CONTENT_TYPE_RE.test(ct)) return true;
  const rt = (resourceType ?? '').toLowerCase();
  if (rt === 'xhr' || rt === 'fetch') {
    if (ct === 'text/html' || ct === 'application/xhtml+xml') return false;
    return true;
  }
  return false;
}

function redactStringValue(value: string): string {
  const trimmed = value.trim();
  for (const re of SENSITIVE_VALUE_PATTERNS) {
    if (re.test(trimmed)) return '[REDACTED]';
  }
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return redactBrowserUrl(trimmed);
  }
  return value.length > 2_000 ? `${value.slice(0, 2_000)}…` : value;
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactStringValue(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_JSON_DEPTH) return '[max_depth]';
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const cap = Math.min(value.length, MAX_JSON_ARRAY_ITEMS);
    for (let i = 0; i < cap; i += 1) {
      out.push(sanitizeJsonValue(value[i], depth + 1));
    }
    if (value.length > cap) out.push(`… (+${value.length - cap} more items)`);
    return out;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    const cap = Math.min(entries.length, MAX_JSON_KEYS);
    for (let i = 0; i < cap; i += 1) {
      const [key, child] = entries[i]!;
      if (SENSITIVE_JSON_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeJsonValue(child, depth + 1);
      }
    }
    if (entries.length > cap) {
      out.__omittedKeys = entries.length - cap;
    }
    return out;
  }
  return String(value);
}

function redactPlainText(raw: string): string {
  return raw
    .replace(TEXT_SECRET_INLINE_RE, '$1[REDACTED]$3')
    .replace(TEXT_BEARER_RE, '$1 [REDACTED]')
    .replace(TEXT_JWT_RE, '[REDACTED_JWT]');
}

/**
 * Parse and redact a raw response body for safe storage in the passive network ring buffer.
 */
export function sanitizeNetworkBody(
  rawText: string,
  contentType?: string,
): { bodyJson?: unknown; bodyPreview?: string; bodyTruncated?: boolean } {
  if (!rawText) return {};
  const trimmed = rawText.trim();
  if (!trimmed) return {};
  const wasTooLarge = trimmed.length > MAX_STORED_BODY_CHARS;
  const looksJson = JSON_CONTENT_TYPE_RE.test(contentType ?? '')
    || trimmed.startsWith('{')
    || trimmed.startsWith('[');

  if (looksJson && !wasTooLarge) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const clean = sanitizeJsonValue(parsed);
      return { bodyJson: clean };
    } catch {
      // Fall through to redacted text preview.
    }
  }

  const clipped = trimmed.slice(0, MAX_STORED_BODY_CHARS);
  return {
    bodyPreview: redactPlainText(clipped),
    ...(wasTooLarge ? { bodyTruncated: true } : {}),
  };
}

/**
 * Filter and budget buffered network entries (newest first) for safe LLM / REPL consumption.
 */
export function filterNetworkEntries(
  buffered: BrowserNetworkEntry[],
  opts: BrowserNetworkFilterOptions = {},
): BrowserNetworkEntry[] {
  const urlNeedle = typeof opts.urlIncludes === 'string' ? opts.urlIncludes.trim().toLowerCase() : '';
  const methodFilter = typeof opts.method === 'string' ? opts.method.trim().toUpperCase() : '';
  const statusMin = typeof opts.statusMin === 'number' && Number.isFinite(opts.statusMin) ? opts.statusMin : undefined;
  const statusMax = typeof opts.statusMax === 'number' && Number.isFinite(opts.statusMax) ? opts.statusMax : undefined;
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(opts.limit) ? Math.trunc(opts.limit!) : DEFAULT_LIMIT));
  const includeBody = opts.includeBody !== false;
  const maxBodyChars = Math.max(
    200,
    Math.min(MAX_BODY_CHARS_LIMIT, Number.isFinite(opts.maxBodyChars) ? Math.trunc(opts.maxBodyChars!) : DEFAULT_MAX_BODY_CHARS),
  );

  // Iterate newest-first so the most recent API calls take precedence.
  const matched: BrowserNetworkEntry[] = [];
  for (let i = buffered.length - 1; i >= 0 && matched.length < limit; i -= 1) {
    const entry = buffered[i]!;
    if (urlNeedle && !entry.url.toLowerCase().includes(urlNeedle)) continue;
    if (methodFilter && entry.method.toUpperCase() !== methodFilter) continue;
    if (statusMin !== undefined && entry.status < statusMin) continue;
    if (statusMax !== undefined && entry.status > statusMax) continue;
    matched.push(entry);
  }

  let remainingBudget = TOTAL_RETURN_BODY_BUDGET;
  return matched.map((entry) => {
    const base: BrowserNetworkEntry = {
      url: entry.url,
      method: entry.method,
      status: entry.status,
      ...(entry.contentType ? { contentType: entry.contentType } : {}),
      ...(entry.resourceType ? { resourceType: entry.resourceType } : {}),
      timestamp: entry.timestamp,
    };
    if (!includeBody || remainingBudget <= 0) return base;

    const perEntryCap = Math.min(maxBodyChars, remainingBudget);
    if (entry.bodyJson !== undefined) {
      let serialized = '';
      try {
        serialized = JSON.stringify(entry.bodyJson);
      } catch {
        serialized = '';
      }
      if (serialized && serialized.length <= perEntryCap) {
        remainingBudget -= serialized.length;
        return { ...base, bodyJson: entry.bodyJson, ...(entry.bodyTruncated ? { bodyTruncated: true } : {}) };
      }
      if (serialized) {
        const preview = serialized.slice(0, perEntryCap);
        remainingBudget -= preview.length;
        return { ...base, bodyPreview: preview, bodyTruncated: true };
      }
    }
    if (entry.bodyPreview) {
      const truncated = entry.bodyPreview.length > perEntryCap || entry.bodyTruncated;
      const preview = entry.bodyPreview.slice(0, perEntryCap);
      remainingBudget -= preview.length;
      return { ...base, bodyPreview: preview, ...(truncated ? { bodyTruncated: true } : {}) };
    }
    return base;
  });
}

/**
 * Build a standard RFC 9110 Accept-Language header from a BCP-47 locale tag.
 */
export function buildAcceptLanguageHeader(locale: string): string {
  const clean = locale.trim().replace(/_/g, '-');
  const primary = clean.split('-')[0]?.toLowerCase() || 'en';
  if (!clean) return 'en-US,en;q=0.9';
  if (primary === 'en') {
    return clean.toLowerCase() === 'en' ? 'en-US,en;q=0.9' : `${clean},en;q=0.9`;
  }
  return `${clean},${primary};q=0.9,en;q=0.8`;
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function normalizeBcp47Locale(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/_/g, '-');
  if (!cleaned || cleaned.toLowerCase() === 'auto') return undefined;
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(cleaned)) return undefined;
  try {
    return Intl.getCanonicalLocales(cleaned)[0] ?? cleaned;
  } catch {
    return undefined;
  }
}

/**
 * Resolve browser locale, IANA timezone, and Accept-Language header with precedence:
 * environment overrides (`XOPC_BROWSER_LOCALE` / `XOPC_BROWSER_TIMEZONE` / `XOPC_BROWSER_ACCEPT_LANGUAGE`)
 * -> explicit config -> host OS Intl defaults -> safe en-US/UTC fallback.
 */
export function resolveBrowserEnvironment(
  config?: BrowserEnvironmentConfig,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): ResolvedBrowserEnvironment {
  const systemResolved = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions();
    } catch {
      return { locale: 'en-US', timeZone: 'UTC' };
    }
  })();

  const locale =
    normalizeBcp47Locale(env.XOPC_BROWSER_LOCALE ?? '')
    ?? normalizeBcp47Locale(config?.locale ?? '')
    ?? normalizeBcp47Locale(systemResolved.locale ?? '')
    ?? 'en-US';

  const envTz = (env.XOPC_BROWSER_TIMEZONE ?? '').trim();
  const cfgTz = (config?.timezoneId ?? '').trim();
  const sysTz = (systemResolved.timeZone ?? '').trim();

  const timezoneId =
    (envTz && envTz.toLowerCase() !== 'auto' && isValidTimezone(envTz) ? envTz : undefined)
    ?? (cfgTz && cfgTz.toLowerCase() !== 'auto' && isValidTimezone(cfgTz) ? cfgTz : undefined)
    ?? (sysTz && isValidTimezone(sysTz) ? sysTz : undefined)
    ?? 'UTC';

  const explicitAccept = (env.XOPC_BROWSER_ACCEPT_LANGUAGE ?? config?.acceptLanguage ?? '').trim();
  const acceptLanguage = explicitAccept || buildAcceptLanguageHeader(locale);

  return { locale, timezoneId, acceptLanguage };
}

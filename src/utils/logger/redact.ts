/**
 * Redact secrets from log strings and structured payloads before they reach sinks.
 */

const MIN_REDACT_LENGTH = 18;
const KEEP_PREFIX_LENGTH = 6;
const KEEP_SUFFIX_LENGTH = 4;
const MIN_RUNTIME_SECRET_LENGTH = 4;
const MAX_RUNTIME_SECRETS = 256;

const runtimeSecrets = new Map<string, number>();

/** Register a staged runtime secret for defense-in-depth scrubbing in logs and outputs. */
export function registerRuntimeSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < MIN_RUNTIME_SECRET_LENGTH) return;
  const count = runtimeSecrets.get(secret);
  if (count !== undefined) {
    runtimeSecrets.delete(secret);
    runtimeSecrets.set(secret, count + 1);
    return;
  }
  while (runtimeSecrets.size >= MAX_RUNTIME_SECRETS) {
    const oldest = runtimeSecrets.keys().next().value;
    if (oldest === undefined) break;
    runtimeSecrets.delete(oldest);
  }
  runtimeSecrets.set(secret, 1);
}

/** Unregister a staged runtime secret once expired or consumed/disposed. */
export function unregisterRuntimeSecret(secret: string): void {
  if (typeof secret !== 'string') return;
  const count = runtimeSecrets.get(secret);
  if (count === undefined) return;
  if (count <= 1) {
    runtimeSecrets.delete(secret);
  } else {
    runtimeSecrets.set(secret, count - 1);
  }
}

/** Clear all runtime secrets (for test isolation). */
export function clearRuntimeSecretsForTests(): void {
  runtimeSecrets.clear();
}

/** Return whether any staged runtime secrets are currently registered for scrubbing. */
export function hasRegisteredRuntimeSecrets(): boolean {
  return runtimeSecrets.size > 0;
}

/** Return whether a specific runtime secret is currently registered for scrubbing. */
export function hasRegisteredRuntimeSecret(secret: string): boolean {
  return typeof secret === 'string' && runtimeSecrets.has(secret);
}

/** Scrub any registered runtime secrets from `text`, replacing matches with `[REDACTED]`. */
export function scrubRuntimeSecrets(text: string): string {
  if (!text || runtimeSecrets.size === 0) return text;
  const secrets = [...runtimeSecrets.keys()].sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

const DEFAULT_REDACT_PATTERNS: RegExp[] = [
  /X-Xopc-Proof\s*[:=]\s*([A-Za-z0-9._-]+)/gi,
  /\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)\b\s*[=:]\s*((?:\\?["'])?)([^\s"'\\]+)\1/gi,
  /"(?:apiKey|token|secret|password|passwd|accessToken|refreshToken|privateKey|signature|x-xopc-proof)"\s*:\s*"([^"]+)"/gi,
  /(?:__Host-xopc-session|__Host-xopc-tunnel-session|xopc-local-session)=([A-Za-z0-9_-]{24,})/g,
  /Authorization\s*[:=]\s*Bearer\s+([A-Za-z0-9._\-+=]+)/gi,
  /\b(xopc_(?:at|rt|mcp|web|secret)_[A-Za-z0-9._-]{8,})\b/g,
  /\b(sk-[A-Za-z0-9_-]{8,})\b/gi,
  /\b(ghp_[A-Za-z0-9]{20,})\b/gi,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/gi,
  /\b(xox[baprs]-[A-Za-z0-9-]+)\b/gi,
  /(?:\bbot|\b)(\d{6,}:[A-Za-z0-9_-]{35,})\b/g,
];

const SENSITIVE_KEYS = new Set([
  'apikey',
  'api_key',
  'token',
  'secret',
  'password',
  'passwd',
  'accesstoken',
  'refreshtoken',
  'refresh_token',
  'privatekey',
  'private_key',
  'authorization',
  'cookie',
  'set-cookie',
  'signedpayload',
  'signature',
  'x-xopc-proof',
  'credential',
  'credentials',
]);

const SENSITIVE_KEY_SUFFIX_RE = /(?:apikey|api_key|secret|password|passwd|privatekey|private_key|bottoken|bot_token|accesstoken|access_token|refreshtoken|refresh_token|idtoken|id_token|sessiontoken|session_token|authtoken|auth_token|bearertoken|bearer_token|oauthtoken|oauth_token|webhooktoken|webhook_token)$/i;

function isSensitiveObjectKey(lowerKey: string): boolean {
  return SENSITIVE_KEYS.has(lowerKey) || SENSITIVE_KEY_SUFFIX_RE.test(lowerKey);
}

export function isLogRedactionEnabled(): boolean {
  return process.env.XOPC_LOG_REDACTION !== 'false';
}

export function redactSecret(secret: string): string {
  if (!secret || secret.length < MIN_REDACT_LENGTH) {
    return '***';
  }
  const prefix = secret.slice(0, KEEP_PREFIX_LENGTH);
  const suffix = secret.slice(-KEEP_SUFFIX_LENGTH);
  return `${prefix}…${suffix}`;
}

export function redactPemBlock(text: string): string {
  const pemPattern =
    /(-----BEGIN(?:\s+[A-Z0-9]+)*\s+PRIVATE KEY-----)[\s\S]*?(-----END(?:\s+[A-Z0-9]+)*\s+PRIVATE KEY-----)/g;
  return text.replace(pemPattern, (_match, begin: string, end: string) => {
    return `${begin}\n[REDACTED]\n${end}`;
  });
}

export function redactSensitiveInfo(text: string): string {
  if (!text || !isLogRedactionEnabled()) return text;
  return redactSensitiveText(text, redactSecret);
}

/** Redact model-visible and persisted tool output without retaining secret fragments. */
export function redactSensitiveOutput(text: string): string {
  if (!text) return text;
  return redactSensitiveText(text, () => '[REDACTED]');
}

function redactSensitiveText(text: string, replacement: (secret: string) => string): string {
  let redacted = scrubRuntimeSecrets(redactPemBlock(text));
  redacted = redacted.replace(/\bop:\/\/[^\s"'\\<>`]+/gi, () => '[REDACTED]');

  for (const pattern of DEFAULT_REDACT_PATTERNS) {
    redacted = redacted.replace(pattern, (match, ...groups: unknown[]) => {
      const secret = groups.find(
        (g) => typeof g === 'string' && g.length >= MIN_REDACT_LENGTH,
      ) as string | undefined;
      if (secret) {
        return match.replace(secret, replacement(secret));
      }
      return match;
    });
  }

  return redacted;
}

export function redactObject(obj: unknown, depth = 0): unknown {
  if (!isLogRedactionEnabled() || obj === null || obj === undefined) {
    return obj;
  }
  if (depth > 12) {
    return '[MaxDepth]';
  }
  if (typeof obj === 'string') {
    return redactSensitiveInfo(obj);
  }
  if (typeof obj !== 'object') {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => redactObject(item, depth + 1));
  }

  const record = obj as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const lowerKey = key.toLowerCase();
    if (isSensitiveObjectKey(lowerKey)) {
      if (typeof value === 'string') {
        const scrubbed = scrubRuntimeSecrets(value);
        out[key] = scrubbed !== value ? scrubbed : redactSecret(value);
      } else {
        out[key] = '***';
      }
    } else if (typeof value === 'object' && value !== null) {
      out[key] = redactObject(value, depth + 1);
    } else if (typeof value === 'string') {
      out[key] = redactSensitiveInfo(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Apply redaction to a pino log object (mutates a shallow clone safe for return).
 */
export function redactLogRecord(object: Record<string, unknown>): Record<string, unknown> {
  if (!isLogRedactionEnabled()) {
    return object;
  }

  const base = redactObject(object, 0) as Record<string, unknown>;
  if (typeof base.msg === 'string') {
    base.msg = redactSensitiveInfo(base.msg);
  }
  return base;
}

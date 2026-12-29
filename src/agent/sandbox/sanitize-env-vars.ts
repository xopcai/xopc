/**
 * Filters process environment before passing it to child processes (e.g. exec_command)
 * to avoid leaking API keys and other credentials.
 */

import { isDangerousHostEnvVarName } from '../../infra/host-env-security.js';

const BLOCKED_ENV_VAR_PATTERNS: RegExp[] = [
  /^ANTHROPIC_API_KEY$/i,
  /^OPENAI_API_KEY$/i,
  /^GEMINI_API_KEY$/i,
  /^GOOGLE_API_KEY$/i,
  /^TELEGRAM_BOT_TOKEN$/i,
  /^DISCORD_BOT_TOKEN$/i,
  /^XOPC_GATEWAY_TOKEN$/i,
  /^XOPC_CONFIG$/i,
  /^XOPC_CLOUD_/i,
  /^XOPC_STATE_SYNC_/i,
  /^CLOUD_CELL_/i,
  /^XOPC_BROWSER_PREVIEW_/i,
  /^LITESTREAM_/i,
  /^RESTIC_/i,
  /^FLY_/i,
  /^AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SECRET_KEY|SESSION_TOKEN|BEARER_TOKEN_BEDROCK)$/i,
  /^AZURE_(CLIENT_SECRET|KEY)$/i,
  /_?(API_KEY|ACCESS_KEY_ID|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|SECRET)$/i,
];

const MAX_ENV_VAR_LENGTH = 32768;

export interface SanitizedEnvVars {
  safe: Record<string, string>;
  blocked: string[];
  warnings: string[];
}

function isDangerousEnvVar(key: string): boolean {
  const upperKey = key.toUpperCase();
  return BLOCKED_ENV_VAR_PATTERNS.some((pattern) => pattern.test(upperKey));
}

function validateEnvVarValue(key: string, value: string, allowCredentialData = false): string | null {
  if (value.includes('\0')) {
    return `Environment variable ${key} contains null bytes`;
  }
  if (value.length > MAX_ENV_VAR_LENGTH) {
    return `Environment variable ${key} exceeds maximum length (${MAX_ENV_VAR_LENGTH})`;
  }
  if (!allowCredentialData && /^[A-Za-z0-9+/=]{80,}$/.test(value)) {
    return `Environment variable ${key} looks like base64-encoded credential data`;
  }
  return null;
}

export function sanitizeEnvVars(
  env: Record<string, string | undefined>,
  options?: {
    allowedVars?: string[];
    customBlocked?: RegExp[];
  },
): SanitizedEnvVars {
  const safe: Record<string, string> = {};
  const blocked: string[] = [];
  const warnings: string[] = [];

  const allowedVars = new Set(options?.allowedVars ?? []);
  const customBlocked = options?.customBlocked ?? [];

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;

    const warning = validateEnvVarValue(key, value, allowedVars.has(key));
    if (warning) {
      warnings.push(warning);
      continue;
    }
    if (isDangerousHostEnvVarName(key)) {
      blocked.push(key);
      continue;
    }
    if (!allowedVars.has(key) && (isDangerousEnvVar(key) || customBlocked.some((pattern) => pattern.test(key)))) {
      blocked.push(key);
      continue;
    }

    safe[key] = value;
  }

  return { safe, blocked, warnings };
}

const ALWAYS_PRESERVED_PROXY_AND_CA_VARS = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'PIP_CERT',
]);

/**
 * Environment for agent command execution: strips secrets, keeps normal tooling vars
 * and always preserves external Egress Proxy / CA trust variables.
 */
export function prepareSafeToolEnv(
  baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined>,
  options?: { allowedVars?: string[] },
): Record<string, string> {
  const mergedAllowed = Array.from(
    new Set([...(options?.allowedVars ?? []), ...ALWAYS_PRESERVED_PROXY_AND_CA_VARS]),
  );
  const { safe } = sanitizeEnvVars(baseEnv as Record<string, string | undefined>, {
    ...options,
    allowedVars: mergedAllowed,
  });
  return {
    ...safe,
    HOME: safe.HOME || '/tmp',
  };
}

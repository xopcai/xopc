import { ExecutionEnvironmentUnavailableError } from '../execution-environments/availability.js';
import { isTransientProviderErrorMessage } from '../providers/model-response.js';

import {
  classifyFailoverReason,
  isAuthErrorMessage,
  type FailoverReason,
} from './fallback/reason.js';

export type AgentRunErrorKind =
  | 'provider_setup_required'
  | 'provider_auth_invalid'
  | 'rate_limit'
  | 'timeout'
  | 'provider_connection_error'
  | 'billing'
  | 'xopc_quota_exhausted'
  | 'xopc_platform_limit'
  | 'xopc_credit_budget_exhausted'
  | 'execution_environment_unavailable'
  | 'unknown';

export type AgentRunErrorPayload = {
  kind: AgentRunErrorKind;
  code: string;
  provider?: string;
  modelRef?: string;
  deepLink?: string;
  workspacePath?: string;
  projectId?: string;
  environmentId?: string;
  environmentKind?: 'local_checkout' | 'managed_worktree';
  reason?: string;
  message: string;
};

const API_KEY_MISSING_RE = /^No API key found for (\S+)/i;
const NO_DEFAULT_MODEL_RE = /^No default model configured\b/i;
const XOPC_QUOTA_RE = /model_quota_exhausted|model quota exhausted/i;
const XOPC_PLATFORM_LIMIT_RE = /platform_token_limit_exceeded|platform (?:hourly|daily) token limit reached/i;
const EXEC_ENV_ROOT_UNAVAILABLE_RE = /^Execution environment root is unavailable:\s*(.+?)(?:\s+\(([^)]+)\))?$/i;
const EXEC_ENV_STATUS_UNAVAILABLE_RE = /^Execution environment (\S+) is (requested|provisioning|degraded|deleting|deleted|error)\b/i;

function parseUnavailableReason(detail: string | undefined): string | undefined {
  const normalized = detail?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'enoent' || normalized === 'missing') return 'missing';
  if (normalized === 'eacces' || normalized === 'eperm' || normalized === 'permission_denied') return 'permission_denied';
  if (normalized === 'enotdir' || normalized === 'not a directory' || normalized === 'not_directory') return 'not_directory';
  if (normalized === 'not_ready') return 'not_ready';
  return 'io_error';
}

function reasonToKind(reason: FailoverReason): AgentRunErrorKind {
  switch (reason) {
    case 'auth':
      return 'provider_auth_invalid';
    case 'rate_limit':
      return 'rate_limit';
    case 'timeout':
      return 'timeout';
    case 'billing':
      return 'billing';
    default:
      return 'unknown';
  }
}

function reasonToCode(reason: FailoverReason): string {
  switch (reason) {
    case 'auth':
      return 'provider_auth_invalid';
    case 'rate_limit':
      return 'rate_limit';
    case 'timeout':
      return 'timeout';
    case 'billing':
      return 'billing';
    case 'format':
      return 'format';
    default:
      return 'unknown';
  }
}

function providerDeepLink(kind: AgentRunErrorKind): string | undefined {
  if (kind === 'provider_setup_required' || kind === 'provider_auth_invalid') {
    return '/settings/capabilities/models';
  }
  return undefined;
}

function tryParseStructuredPayload(text: string): AgentRunErrorPayload | null {
  if (!text.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.kind !== 'string' || typeof parsed.message !== 'string') return null;
    return {
      kind: parsed.kind as AgentRunErrorKind,
      code: typeof parsed.code === 'string' ? parsed.code : parsed.kind,
      provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
      modelRef: typeof parsed.modelRef === 'string' ? parsed.modelRef : undefined,
      deepLink: typeof parsed.deepLink === 'string' ? parsed.deepLink : undefined,
      workspacePath: typeof parsed.workspacePath === 'string' ? parsed.workspacePath : undefined,
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : undefined,
      environmentId: typeof parsed.environmentId === 'string' ? parsed.environmentId : undefined,
      environmentKind: parsed.environmentKind === 'local_checkout' || parsed.environmentKind === 'managed_worktree'
        ? parsed.environmentKind
        : undefined,
      reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
      message: parsed.message,
    };
  } catch {
    return null;
  }
}

/**
 * Map a raw agent/LLM error into a structured JSON payload the web UI can render
 * as an actionable, i18n-friendly card. Falls back to plain `Error: <raw>` when
 * the provider supplied an unstructured error.
 */
export function formatAgentRunErrorForClient(
  rawError: string,
  context?: { provider?: string; modelRef?: string; error?: unknown; projectId?: string },
): string {
  const trimmed = rawError.trim();
  if (!trimmed) {
    return JSON.stringify({
      kind: 'unknown',
      code: 'unknown',
      message: 'Assistant turn failed',
    } satisfies AgentRunErrorPayload);
  }

  const existing = tryParseStructuredPayload(trimmed);
  if (existing) return JSON.stringify(existing);

  if (context?.error instanceof ExecutionEnvironmentUnavailableError) {
    const err = context.error;
    const projectId = err.projectId ?? context.projectId;
    return JSON.stringify({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: err.rootPath,
      ...(projectId ? { projectId, deepLink: `/projects/${encodeURIComponent(projectId)}/settings` } : {}),
      environmentId: err.environmentId,
      environmentKind: err.kind,
      reason: err.reason,
      message: err.message,
    } satisfies AgentRunErrorPayload);
  }

  const execRootMatch = EXEC_ENV_ROOT_UNAVAILABLE_RE.exec(trimmed);
  if (execRootMatch) {
    const workspacePath = execRootMatch[1].trim();
    const reason = parseUnavailableReason(execRootMatch[2]);
    const projectId = context?.projectId;
    return JSON.stringify({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath,
      ...(projectId ? { projectId, deepLink: `/projects/${encodeURIComponent(projectId)}/settings` } : {}),
      ...(reason ? { reason } : {}),
      message: trimmed,
    } satisfies AgentRunErrorPayload);
  }

  const execStatusMatch = EXEC_ENV_STATUS_UNAVAILABLE_RE.exec(trimmed);
  if (execStatusMatch) {
    const projectId = context?.projectId;
    return JSON.stringify({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      environmentId: execStatusMatch[1],
      ...(projectId ? { projectId, deepLink: `/projects/${encodeURIComponent(projectId)}/settings` } : {}),
      reason: 'not_ready',
      message: trimmed,
    } satisfies AgentRunErrorPayload);
  }

  const missingMatch = API_KEY_MISSING_RE.exec(trimmed);
  if (missingMatch) {
    const provider = missingMatch[1].replace(/\.$/, '');
    return JSON.stringify({
      kind: 'provider_setup_required',
      code: 'provider_setup_required',
      provider,
      deepLink: '/settings/capabilities/models',
      message: trimmed,
    } satisfies AgentRunErrorPayload);
  }

  if (NO_DEFAULT_MODEL_RE.test(trimmed)) {
    return JSON.stringify({
      kind: 'provider_setup_required',
      code: 'provider_setup_required',
      deepLink: '/settings/capabilities/models',
      message: trimmed,
    } satisfies AgentRunErrorPayload);
  }

  if (/credit_budget_exhausted|(?:task Credit|Credit task) budget exhausted/i.test(trimmed)) {
    return JSON.stringify({ kind: 'xopc_credit_budget_exhausted', code: 'credit_budget_exhausted',
      message: trimmed, provider: 'xopc-cloud', deepLink: '/settings/agent-defaults?panel=runtime',
    } satisfies AgentRunErrorPayload);
  }

  const reason = classifyFailoverReason(trimmed);
  const xopcPlatformLimit = context?.provider === 'xopc-cloud'
    && XOPC_PLATFORM_LIMIT_RE.test(trimmed);
  const xopcQuotaExhausted = context?.provider === 'xopc-cloud'
    && (XOPC_QUOTA_RE.test(trimmed) || reason === 'billing');
  const kind = xopcPlatformLimit
    ? 'xopc_platform_limit'
    : xopcQuotaExhausted ? 'xopc_quota_exhausted'
      : (reason === 'unknown' || (reason === 'timeout' && /fetch failed|econnreset|enotfound|socket hang up|getaddrinfo/i.test(trimmed))) && isTransientProviderErrorMessage(trimmed)
        ? 'provider_connection_error' : reasonToKind(reason);
  const payload: AgentRunErrorPayload = {
    kind,
    code: xopcPlatformLimit
      ? 'platform_token_limit_exceeded'
      : xopcQuotaExhausted ? 'model_quota_exhausted'
        : kind === 'provider_connection_error' ? kind : reasonToCode(reason),
    message: trimmed,
    ...(context?.provider ? { provider: context.provider } : {}),
    ...(context?.modelRef ? { modelRef: context.modelRef } : {}),
  };

  const deepLink = providerDeepLink(kind);
  if (deepLink) payload.deepLink = deepLink;

  // Auth heuristics that classifyFailoverReason may miss (e.g. "Authentication Fails")
  if (kind === 'unknown' && isAuthErrorMessage(trimmed)) {
    payload.kind = 'provider_auth_invalid';
    payload.code = 'provider_auth_invalid';
    payload.deepLink = '/settings/capabilities/models';
  }

  return JSON.stringify(payload);
}

/** Human-readable text for TUI/CLI when a run event carries structured JSON. */
export function formatAgentRunErrorForDisplay(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('Error: ')) return trimmed.slice('Error: '.length);

  const parsed = tryParseStructuredPayload(trimmed);
  if (parsed?.message) return parsed.message;

  return trimmed;
}

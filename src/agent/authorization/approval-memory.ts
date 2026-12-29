import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, resolve } from 'node:path';

import { isXopcDatabaseOpen, getXopcDatabase } from '../../storage/sqlite/connection.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';
import { redactSensitiveOutput } from '../../utils/logger.js';

export interface SessionApprovalGrant {
  id: string;
  conversationId: string;
  transcriptId: string;
  principalId: string;
  signature: string;
  label: string;
  grantedAt: number;
  toolName?: string;
  /** Optional schema/contract digest bound to permissive session grants; drift forces re-confirmation. */
  contractDigest?: string;
  /** Optional subject/connector revision bound to permissive session grants; re-auth/upgrade forces re-confirmation. */
  subjectRevision?: string;
}

export interface ApprovalRememberScope {
  signature: string;
  label: string;
}

/** High-risk commands that must never be silently auto-approved by session memory. */
export const DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*f[a-zA-Z]*\s+(?:\/|~|\$HOME|\.\.)(?:\s|$)/, reason: 'Recursive forced delete on root, home, or parent path' },
  { pattern: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*\s+(?:\/|~|\$HOME|\.\.)(?:\s|$)/, reason: 'Recursive forced delete on root, home, or parent path' },
  { pattern: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|-f(?:\s|$))/, reason: 'Force push rewrites remote Git history' },
  { pattern: /\bgit\s+reset\s+--hard\b/, reason: 'Hard reset discards local Git changes' },
  { pattern: /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d/, reason: 'Git clean removes untracked directories permanently' },
  { pattern: /\b(?:mkfs|dd\s+if=|shutdown|reboot|halt)\b/, reason: 'Low-level disk or system power command' },
  { pattern: /\bchmod\s+-R\s+777\s+\//, reason: 'Recursive world-writable permission change' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'Fork bomb pattern' },
  { pattern: /\b(?:sudo|su\s+-|doas)\b/, reason: 'Privilege escalation command' },
  { pattern: /\b(?:kubectl\s+delete|terraform\s+destroy)\b/, reason: 'Destructive infrastructure command' },
  { pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, reason: 'Destructive SQL statement' },
  { pattern: /\b(?:crontab\s+-[erl]|systemctl\s+(?:start|stop|restart|enable|disable)|launchctl\s+(?:load|unload|start|stop))\b/, reason: 'System service or persistence change' },
];

// Only allow plain relative ephemeral build-output paths (no "..", globs, quotes, "$", or backslashes).
const SAFE_BUILD_CLEAN_ROOTS = new Set([
  'dist', 'build', 'out', '.next', '.nuxt', '.vite', '.turbo', '.cache', 'coverage', 'node_modules', 'tmp', '.tmp',
]);

const DANGEROUS_INLINE_ENV_PATTERN = /^(?:LD_PRELOAD|LD_LIBRARY_PATH|DYLD_[A-Z0-9_]+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP|BASH_ENV|ENV|PATH|IFS|PERL5OPT|RUBYOPT|GIT_SSH_COMMAND|GIT_EDITOR|GIT_EXEC_PATH)=/;

const OUTPUT_REDIRECT_PATTERN = /(?:^|[^0-9])>>?\s*\S/;

const COMPOUND_SHELL_PATTERN = /(?:&&|\|\||[;|\n`]|(?<!\\)\$\()/;

function isSafeBuildCleanTarget(rawTarget: string): boolean {
  if (!rawTarget || /[*?[\]$"'\\~]/.test(rawTarget) || rawTarget.startsWith('/')) {
    return false;
  }
  const normalized = rawTarget.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized) return false;
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || !/^[A-Za-z0-9._-]+$/.test(seg))) {
    return false;
  }
  return SAFE_BUILD_CLEAN_ROOTS.has(segments[0]!);
}

/** Extract all file paths touched by an `apply_patch` payload. */
export function extractPatchTargetPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
    const match = line.match(/^\*\*\* (?:Add File|Delete File|Update File|Move to):\s*(.+?)\s*$/);
    if (match?.[1]) {
      paths.push(match[1]);
    }
  }
  return paths;
}

const memoryFallback = new Map<string, SessionApprovalGrant[]>();

function grantsStore(): DurableState<SessionApprovalGrant[]> {
  return new DurableState<SessionApprovalGrant[]>('session-approval-grants');
}

function resolveTranscriptId(conversationId: string, provided?: string): string {
  if (provided) return provided;
  if (isXopcDatabaseOpen()) {
    try {
      const current = readCurrentTranscriptId(getXopcDatabase().db, conversationId);
      if (current) return current;
    } catch {
      // Fallback when conversation is ephemeral or test DB lacks session row.
    }
  }
  return 'default';
}

function readRawGrants(conversationId: string): SessionApprovalGrant[] {
  if (isXopcDatabaseOpen()) {
    return grantsStore().get(conversationId) ?? [];
  }
  return memoryFallback.get(conversationId) ?? [];
}

function writeRawGrants(conversationId: string, grants: SessionApprovalGrant[]): void {
  if (isXopcDatabaseOpen()) {
    if (grants.length === 0) grantsStore().delete(conversationId);
    else grantsStore().set(conversationId, grants);
    return;
  }
  if (grants.length === 0) memoryFallback.delete(conversationId);
  else memoryFallback.set(conversationId, grants);
}

/** Detect high-risk shell commands that require explicit one-time confirmation and must never be remembered. */
export function matchDangerousCommand(command: string): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) return undefined;
  for (const { pattern, reason } of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.test(trimmed)) return reason;
  }
  // Flag recursive delete unless targeting standard ephemeral build output folders.
  const rmMatch = trimmed.match(/(?:^|[;&|]\s*)(?:\/(?:usr\/)?bin\/)?rm\s+(.+)$/);
  if (rmMatch?.[1]) {
    const rawTokens = rmMatch[1].trim().split(/\s+/).filter(Boolean);
    let recursive = false;
    let endOfOptions = false;
    const targets: string[] = [];
    for (const token of rawTokens) {
      if (!endOfOptions && token === '--') {
        endOfOptions = true;
        continue;
      }
      if (!endOfOptions && token.startsWith('-')) {
        if (token === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(token)) {
          recursive = true;
        }
        continue;
      }
      targets.push(token);
    }
    if (recursive && (targets.length === 0 || targets.some((target) => !isSafeBuildCleanTarget(target)))) {
      return 'Recursive file deletion outside standard build output';
    }
  }
  return undefined;
}

export function isDangerousCommand(command: string): boolean {
  return Boolean(matchDangerousCommand(command));
}

export function hasCompoundShellSyntax(command: string): boolean {
  return COMPOUND_SHELL_PATTERN.test(command);
}

/** Remember the same command in the same directory. */
export function buildCommandRememberScope(command: string, cwd?: string, toolName = 'exec_command'): ApprovalRememberScope | undefined {
  const trimmed = command.trim();
  if (!trimmed || isDangerousCommand(trimmed) || hasCompoundShellSyntax(trimmed) || OUTPUT_REDIRECT_PATTERN.test(trimmed)) {
    return undefined;
  }
  const rawTokens = trimmed.split(/\s+/).filter(Boolean);
  let idx = 0;
  while (idx < rawTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[idx]!)) {
    if (DANGEROUS_INLINE_ENV_PATTERN.test(rawTokens[idx]!)) {
      return undefined;
    }
    idx += 1;
  }
  const tokens = rawTokens.slice(idx);
  const bin = tokens[0]?.replace(/^.*\//, '').toLowerCase();
  if (!bin || !/^[a-z0-9._+-]+$/.test(bin)) return undefined;
  const signature = createHash('sha256').update(JSON.stringify([toolName, cwd, trimmed])).digest('hex');
  const preview = redactSensitiveOutput(trimmed).slice(0, 130);
  return {
    signature: `exec:${signature}`,
    label: `Allow ${preview}${preview.length < trimmed.length ? '…' : ''} in ${basename(cwd ?? '') || 'the current workspace'}`.slice(0, 200),
  };
}

/** Build a session-remember scope for tool approvals where remembering is safe. */
export function buildToolRememberScope(
  toolName: string,
  args: unknown,
  workspaceRoot?: string,
): ApprovalRememberScope | undefined {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  if (toolName === 'apply_patch') {
    const patch = typeof record.patch === 'string' ? record.patch : '';
    const targetPaths = extractPatchTargetPaths(patch);
    if (targetPaths.length === 0) return undefined;
    const parents = new Set(
      targetPaths.map((p) => dirname(isAbsolute(p) ? p : workspaceRoot ? resolve(workspaceRoot, p) : p)),
    );
    if (parents.size !== 1) return undefined;
    const [parent] = [...parents];
    return {
      signature: `write_dir:${parent}`,
      label: `Allow edits in \`${basename(parent!) || parent}\` this session`,
    };
  }
  if (toolName === 'write_file' || toolName === 'edit_file') {
    const rawPath = typeof record.path === 'string' ? record.path : typeof record.file_path === 'string' ? record.file_path : '';
    if (!rawPath) return { signature: `tool:${toolName}`, label: `Allow ${toolName} this session` };
    const absPath = isAbsolute(rawPath) ? rawPath : workspaceRoot ? resolve(workspaceRoot, rawPath) : rawPath;
    const parent = dirname(absPath);
    return {
      signature: `write_dir:${parent}`,
      label: `Allow edits in \`${basename(parent) || parent}\` this session`,
    };
  }
  if (toolName === 'xopc_tool_execute') {
    const toolRef = typeof record.toolRef === 'string' ? record.toolRef.trim() : '';
    if (!toolRef) return undefined;
    if (/(?:delete|remove|destroy|purge|drop|admin|revoke)/i.test(toolRef)) return undefined;
    return {
      signature: `tool:${toolRef}`,
      label: `Allow \`${toolRef}\` this session`,
    };
  }
  if (toolName.startsWith('mcp__')) {
    if (/(?:delete|remove|destroy|purge|drop|admin|revoke)/i.test(toolName)) return undefined;
    return {
      signature: `mcp:${toolName}`,
      label: `Allow \`${toolName}\` this session`,
    };
  }
  if (toolName === 'create_share') {
    const rawPath =
      typeof record.filePath === 'string'
        ? record.filePath.trim()
        : typeof record.path === 'string'
          ? record.path.trim()
          : '';
    if (!rawPath) return undefined;
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    return {
      signature: `share:${normalized}`,
      label: `Allow sharing \`${normalized}\` this session`,
    };
  }
  if (toolName === 'message' || toolName === 'send_message' || toolName === 'send_media') {
    const target = [record.chat_id, record.chatId, record.to]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      ?.trim() ?? '';
    const channel = typeof record.channel === 'string' && record.channel.trim() ? record.channel.trim() : 'default';
    if (!target) return undefined;
    return {
      signature: `send:${channel}:${target}`,
      label: `Allow sending to ${channel}:${target} this session`,
    };
  }
  return {
    signature: `tool:${toolName}`,
    label: `Allow \`${toolName}\` this session`,
  };
}

export function listSessionApprovalGrants(
  conversationId: string,
  transcriptId?: string,
): SessionApprovalGrant[] {
  const activeTranscriptId = resolveTranscriptId(conversationId, transcriptId);
  return readRawGrants(conversationId).filter((grant) => grant.transcriptId === activeTranscriptId);
}

export function isSessionApprovalRemembered(params: {
  conversationId: string;
  transcriptId?: string;
  signature: string;
  principalId?: string;
  contractDigest?: string;
  subjectRevision?: string;
}): boolean {
  const principal = params.principalId ?? 'local-owner';
  const transcriptId = resolveTranscriptId(params.conversationId, params.transcriptId);
  const allGrants = readRawGrants(params.conversationId);
  let drifted = false;
  let matched = false;

  const remaining = allGrants.filter((grant) => {
    if (grant.transcriptId !== transcriptId) return true;
    if (grant.signature !== params.signature || grant.principalId !== principal) return true;

    const digestDrifted =
      (params.contractDigest !== undefined || grant.contractDigest !== undefined)
      && grant.contractDigest !== params.contractDigest;
    const revisionDrifted =
      (params.subjectRevision !== undefined || grant.subjectRevision !== undefined)
      && grant.subjectRevision !== params.subjectRevision;

    if (digestDrifted || revisionDrifted) {
      drifted = true;
      return false;
    }
    matched = true;
    return true;
  });

  // Auto-evict stale permissive grants whose tool contract or subject revision drifted.
  if (drifted) {
    writeRawGrants(params.conversationId, remaining);
  }
  return matched;
}

export function rememberSessionApproval(params: {
  conversationId: string;
  transcriptId?: string;
  signature: string;
  label: string;
  principalId?: string;
  toolName?: string;
  contractDigest?: string;
  subjectRevision?: string;
}): SessionApprovalGrant {
  const transcriptId = resolveTranscriptId(params.conversationId, params.transcriptId);
  const principalId = params.principalId ?? 'local-owner';
  const allGrants = readRawGrants(params.conversationId);
  const existing = allGrants.find(
    (grant) =>
      grant.transcriptId === transcriptId
      && grant.signature === params.signature
      && grant.principalId === principalId
      && grant.contractDigest === params.contractDigest
      && grant.subjectRevision === params.subjectRevision,
  );
  if (existing) return existing;
  const created: SessionApprovalGrant = {
    id: randomUUID(),
    conversationId: params.conversationId,
    transcriptId,
    principalId,
    signature: params.signature,
    label: params.label,
    grantedAt: Date.now(),
    ...(params.toolName ? { toolName: params.toolName } : {}),
    ...(params.contractDigest ? { contractDigest: params.contractDigest } : {}),
    ...(params.subjectRevision ? { subjectRevision: params.subjectRevision } : {}),
  };
  const deduped = allGrants.filter(
    (grant) => !(grant.transcriptId === transcriptId && grant.signature === params.signature && grant.principalId === principalId),
  );
  writeRawGrants(params.conversationId, [...deduped, created]);
  return created;
}

export function revokeSessionApprovalGrant(conversationId: string, grantId: string): boolean {
  if (grantId === 'all') {
    const existed = readRawGrants(conversationId).length > 0;
    writeRawGrants(conversationId, []);
    return existed;
  }
  const current = readRawGrants(conversationId);
  const next = current.filter((grant) => grant.id !== grantId);
  if (next.length === current.length) return false;
  writeRawGrants(conversationId, next);
  return true;
}

export function revokeSessionApprovalGrantsByPrefix(conversationId: string, signaturePrefix: string): boolean {
  const current = readRawGrants(conversationId);
  const next = current.filter((grant) => !grant.signature.startsWith(signaturePrefix));
  if (next.length === current.length) return false;
  writeRawGrants(conversationId, next);
  return true;
}

export function clearSessionApprovalGrants(conversationId: string): void {
  writeRawGrants(conversationId, []);
}

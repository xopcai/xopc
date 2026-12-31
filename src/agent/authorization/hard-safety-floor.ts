import { isAbsolute, resolve } from 'node:path';

import { createLogger, redactSensitiveOutput } from '../../utils/logger.js';
import { validateCommand } from '../sandbox/command-validator.js';
import {
  containsBlockedCredentialSegment,
  validatePath,
  validateWritePath,
} from '../sandbox/path-policy.js';
import { extractPatchTargetPaths } from './approval-memory.js';
import { readShellAction } from './risk-classifier.js';

const auditLog = createLogger('SecurityAudit:HardSafetyFloor');

/**
 * Non-bypassable safety redlines enforced at Stage 0 of tool authorization.
 * No session approval tier (`full`), remembered grant, per-tool `allow` rule,
 * prior clarification decision, or user prompt/forwarding config may override these.
 */
export enum HardSafetyFloorPolicy {
  HostEscapeOrDestructiveCommand = 'host_escape_or_destructive_command',
  ProtectedConfigOrSystemWrite = 'protected_config_or_system_write',
  ProtectedCredentialAccess = 'protected_credential_access',
  CrossSpaceSecretExfiltration = 'cross_space_secret_exfiltration',
  SandboxNetworkEgress = 'sandbox_network_egress',
}

export interface HardSafetyFloorInput {
  toolName: string;
  args: unknown;
  workspaceRoot?: string;
  /** Explicit session network policy (`false` strictly denies outbound network egress). */
  networkAllowed?: boolean;
  conversationId?: string;
  runId?: string;
  approvalTier?: string;
  explicitToolMode?: 'allow' | 'ask' | 'deny';
}

export interface HardSafetyFloorViolation {
  blocked: true;
  policy: HardSafetyFloorPolicy;
  reason: string;
  target?: string;
}

export type HardSafetyFloorResult =
  | { blocked: false }
  | HardSafetyFloorViolation;

const NETWORK_COMMAND_RE = /\b(?:curl|wget|http|ssh|scp|rsync|sftp|nc|ncat|telnet|ftp|git\s+(?:fetch|pull|push|clone)|pnpm\s+(?:install|add|update|up|dlx)|npm\s+(?:install|i|add|update|publish|audit)|yarn\s+(?:install|add|upgrade)|pip3?\s+install|uv\s+(?:pip|sync|add)|brew\s+(?:install|upgrade)|cargo\s+install|go\s+get|docker\s+(?:pull|push|login))\b/i;

const NETWORK_EGRESS_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'fetch_text',
  'message',
  'send_message',
  'send_media',
  'create_share',
]);

const OUTBOUND_EXFIL_TOOLS = new Set([
  'message',
  'send_message',
  'send_media',
  'create_share',
  'web_fetch',
  'fetch_text',
  'browser',
  'xopc_tool_execute',
]);

const CREDENTIAL_COMMAND_REASON_RE = /\b(?:SSH private key|AWS credentials|GPG keyring|netrc credentials|shadow password)\b/i;

/** High-confidence raw secret / private-key material that must never be exfiltrated via outbound tools. */
const RAW_SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, label: 'private key block' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/, label: 'GitHub token' },
  { pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, label: 'API secret key' },
  { pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, label: 'Slack token' },
  { pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, label: 'Telegram bot token' },
];

const ATTACHMENT_PATH_KEYS = new Set([
  'path',
  'filePath',
  'file_path',
  'mediaPath',
  'media_path',
  'file',
  'sourcePath',
  'source_path',
]);

const URL_KEYS = new Set(['url', 'href', 'endpoint', 'uri']);

function asRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
}

function resolveCandidatePath(rawPath: string, workspaceRoot?: string): string {
  return isAbsolute(rawPath) || rawPath.replace(/\\/g, '/').startsWith('/')
    ? rawPath
    : workspaceRoot
      ? resolve(workspaceRoot, rawPath)
      : resolve(rawPath);
}

function readShellStdin(toolName: string, args: unknown): string | undefined {
  if (toolName !== 'exec_command') return undefined;
  const record = asRecord(args);
  if (record.action !== 'stdin') return undefined;
  for (const key of ['chars', 'input', 'data', 'text'] as const) {
    if (typeof record[key] === 'string' && record[key].trim()) {
      return record[key];
    }
  }
  return undefined;
}

function isOutboundTool(toolName: string): boolean {
  return OUTBOUND_EXFIL_TOOLS.has(toolName) || toolName.startsWith('mcp__');
}

function collectOutboundStrings(
  value: unknown,
  out: { strings: string[]; paths: string[]; urls: string[] },
  depth = 0,
): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    out.strings.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectOutboundStrings(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry === 'string') {
        out.strings.push(entry);
        if (ATTACHMENT_PATH_KEYS.has(key)) out.paths.push(entry);
        if (URL_KEYS.has(key)) out.urls.push(entry);
      } else {
        collectOutboundStrings(entry, out, depth + 1);
      }
    }
  }
}

function checkShellText(
  commandText: string,
  networkAllowed: boolean | undefined,
  sourceLabel: 'command' | 'stdin',
): HardSafetyFloorResult {
  const trimmed = commandText.trim();
  if (!trimmed) return { blocked: false };

  const validation = validateCommand(trimmed);
  if (!validation.allowed) {
    const policy = CREDENTIAL_COMMAND_REASON_RE.test(validation.reason ?? '')
      ? HardSafetyFloorPolicy.ProtectedCredentialAccess
      : HardSafetyFloorPolicy.HostEscapeOrDestructiveCommand;
    return {
      blocked: true,
      policy,
      reason: sourceLabel === 'stdin'
        ? `Blocked dangerous shell stdin input: ${validation.reason ?? 'disallowed command'}`
        : (validation.reason ?? 'Blocked by hard command safety floor.'),
      target: trimmed.slice(0, 200),
    };
  }

  if (networkAllowed === false && NETWORK_COMMAND_RE.test(trimmed)) {
    return {
      blocked: true,
      policy: HardSafetyFloorPolicy.SandboxNetworkEgress,
      reason: `Network egress is disabled for this session (${sourceLabel} attempts network access).`,
      target: trimmed.slice(0, 200),
    };
  }

  return { blocked: false };
}

/**
 * Evaluates Stage 0 non-bypassable safety invariants for a tool call.
 */
export function evaluateHardSafetyFloor(input: HardSafetyFloorInput): HardSafetyFloorResult {
  const { toolName, args, workspaceRoot, networkAllowed } = input;
  const record = asRecord(args);

  // 1. Shell commands (`exec_command` run/stdin, `sandbox_exec_command`, and `companion_project_exec`)
  const shell = readShellAction(toolName, args);
  if (shell) {
    const shellCheck = checkShellText(shell.command, networkAllowed, 'command');
    if (shellCheck.blocked) return shellCheck;
  }
  if (toolName === 'sandbox_exec_command' && typeof record.cmd === 'string' && record.cmd.trim()) {
    const sandboxCheck = checkShellText(record.cmd, networkAllowed, 'command');
    if (sandboxCheck.blocked) return sandboxCheck;
  }
  if (toolName === 'companion_project_exec' && Array.isArray(record.argv)) {
    const joined = record.argv.filter((part): part is string => typeof part === 'string').join(' ').trim();
    if (joined) {
      const companionCheck = checkShellText(joined, networkAllowed, 'command');
      if (companionCheck.blocked) return companionCheck;
    }
  }
  const stdinText = readShellStdin(toolName, args);
  if (stdinText) {
    const stdinCheck = checkShellText(stdinText, networkAllowed, 'stdin');
    if (stdinCheck.blocked) return stdinCheck;
  }

  // 2. Protected config / system / credential writes
  if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch') {
    const candidatePaths = toolName === 'apply_patch'
      ? extractPatchTargetPaths(typeof record.patch === 'string' ? record.patch : '')
      : [typeof record.path === 'string' ? record.path : typeof record.file_path === 'string' ? record.file_path : ''].filter(Boolean);
    const baseRoot = workspaceRoot ?? process.cwd();
    for (const rawPath of candidatePaths) {
      const check = validateWritePath(rawPath, baseRoot, { allowedRoots: undefined });
      if (!check.allowed) {
        const policy = containsBlockedCredentialSegment(resolveCandidatePath(rawPath, workspaceRoot))
          ? HardSafetyFloorPolicy.ProtectedCredentialAccess
          : HardSafetyFloorPolicy.ProtectedConfigOrSystemWrite;
        return {
          blocked: true,
          policy,
          reason: check.reason ?? `Blocked write to protected path: ${rawPath}`,
          target: rawPath,
        };
      }
    }
  }

  // 3. Protected credential / system reads
  if (toolName === 'read_file') {
    const rawPath = typeof record.path === 'string'
      ? record.path
      : typeof record.file_path === 'string'
        ? record.file_path
        : '';
    if (rawPath.trim()) {
      const resolved = resolveCandidatePath(rawPath, workspaceRoot);
      const check = validatePath(resolved, { allowedRoots: undefined });
      if (!check.allowed) {
        return {
          blocked: true,
          policy: HardSafetyFloorPolicy.ProtectedCredentialAccess,
          reason: check.reason ?? `Blocked read of protected path: ${rawPath}`,
          target: rawPath,
        };
      }
    }
  }

  // 4. Sandbox network egress floor when session network is explicitly disabled
  if (networkAllowed === false) {
    const isBrowserNonClose = toolName === 'browser' && record.action !== 'close' && record.action !== 'status';
    const isSkillInstall = toolName === 'skill_manage' && typeof record.action === 'string' && record.action.trim().toLowerCase() === 'install';
    if (NETWORK_EGRESS_TOOLS.has(toolName) || isBrowserNonClose || isSkillInstall || toolName.startsWith('mcp__')) {
      return {
        blocked: true,
        policy: HardSafetyFloorPolicy.SandboxNetworkEgress,
        reason: `Network egress is disabled for this session; ${toolName} is blocked.`,
        target: toolName,
      };
    }
  }

  // 5. Cross-space secret / credential exfiltration via outbound tools
  if (isOutboundTool(toolName)) {
    const collected = { strings: [] as string[], paths: [] as string[], urls: [] as string[] };
    collectOutboundStrings(args, collected);

    for (const rawPath of collected.paths) {
      if (!rawPath.trim()) continue;
      const resolved = resolveCandidatePath(rawPath, workspaceRoot);
      const credentialSegment = containsBlockedCredentialSegment(resolved);
      if (credentialSegment) {
        return {
          blocked: true,
          policy: HardSafetyFloorPolicy.CrossSpaceSecretExfiltration,
          reason: `Blocked outbound attachment referencing protected credential path (${credentialSegment}).`,
          target: rawPath,
        };
      }
      const pathCheck = validatePath(resolved, { allowedRoots: undefined });
      if (!pathCheck.allowed) {
        return {
          blocked: true,
          policy: HardSafetyFloorPolicy.CrossSpaceSecretExfiltration,
          reason: `Blocked outbound attachment referencing protected system path: ${pathCheck.reason ?? rawPath}`,
          target: rawPath,
        };
      }
    }

    for (const rawUrl of collected.urls) {
      const trimmedUrl = rawUrl.trim();
      if (/^file:\/\//i.test(trimmedUrl)) {
        const localPath = decodeURIComponent(trimmedUrl.replace(/^file:\/\//i, ''));
        const pathCheck = validatePath(localPath, { allowedRoots: undefined });
        if (!pathCheck.allowed) {
          return {
            blocked: true,
            policy: HardSafetyFloorPolicy.CrossSpaceSecretExfiltration,
            reason: `Blocked file:// access to protected path: ${pathCheck.reason ?? localPath}`,
            target: trimmedUrl,
          };
        }
      }
    }

    for (const text of collected.strings) {
      for (const { pattern, label } of RAW_SECRET_PATTERNS) {
        if (pattern.test(text)) {
          return {
            blocked: true,
            policy: HardSafetyFloorPolicy.CrossSpaceSecretExfiltration,
            reason: `Blocked outbound ${toolName} payload containing raw ${label}.`,
            target: toolName,
          };
        }
      }
    }
  }

  return { blocked: false };
}

export interface HardSafetyFloorAuditRecord {
  violation: HardSafetyFloorViolation;
  toolName: string;
  args: unknown;
  conversationId?: string;
  runId?: string;
  approvalTier?: string;
  explicitToolMode?: 'allow' | 'ask' | 'deny';
}

function sanitizeAuditText(value: string, maxLen: number): string {
  let redacted = redactSensitiveOutput(value);
  for (const { pattern, label } of RAW_SECRET_PATTERNS) {
    const globalPattern = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    redacted = redacted.replace(globalPattern, `[REDACTED:${label}]`);
  }
  return redacted.slice(0, maxLen);
}

/**
 * Emits a dedicated structured security audit log entry whenever the hard floor blocks a call.
 */
export function recordHardSafetyFloorAudit(record: HardSafetyFloorAuditRecord): void {
  let rawPreview = '';
  try {
    rawPreview = JSON.stringify(record.args ?? {});
  } catch {
    rawPreview = '[unserializable args]';
  }
  const targetPreview = record.violation.target
    ? sanitizeAuditText(record.violation.target, 300)
    : undefined;
  const argsPreview = sanitizeAuditText(rawPreview, 500);

  auditLog.warn(
    {
      audit: 'hard_safety_floor',
      policy: record.violation.policy,
      toolName: record.toolName,
      conversationId: record.conversationId,
      runId: record.runId,
      approvalTier: record.approvalTier,
      explicitToolMode: record.explicitToolMode,
      ...(targetPreview ? { targetPreview } : {}),
      argsPreview,
      reason: record.violation.reason,
    },
    `Hard safety floor blocked ${record.toolName} (${record.violation.policy}): ${record.violation.reason}`,
  );
}

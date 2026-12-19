import type { XopcToolMetadata } from '../embedded/tool-metadata.js';
import type { ToolSideEffectLevel } from '../../storage/sqlite/tool-execution-journal-repository.js';

/**
 * Authoritative side-effect classification for every tool in xopc.
 *
 * - `read_only`: pure read / inspection / search; always safe to replay after interruption.
 * - `idempotent`: repeatable write with identical outcome; safe to replay after interruption.
 * - `reconcilable`: mutating operation whose state can be verified (e.g. git/workspace revision or artifact receipt).
 * - `irreversible`: external or arbitrary side effect (shell, messaging, desktop input, unannotated MCP); never auto-replay if uncertain.
 */

export const PURE_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'list_dir',
  'list_directory',
  'find',
  'grep',
  'repository_search',
  'tool_manual',
  'tool_search',
  'review_workspace',
  'code_intelligence',
  'language_diagnostics',
  'session_status',
  'session_search',
  'session_recall',
  'memory_search',
  'memory_get',
  'knowledge_search',
  'knowledge_get',
  'user_context_search',
  'user_context_get',
  'product_search',
  'skills_list',
  'skill_view',
  'skills_marketplace_search',
  'read_task_result',
  'read_media',
  'media_read',
  'image',
  'web_fetch',
  'fetch_text',
  'web_extract',
  'web_search',
  'data_batch',
  'capability_catalog',
  'wait_async',
  'research_checkpoint',
  'update_plan',
  'todo',
]);

export const RECONCILABLE_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'patch_file',
  'apply_patch',
  'workspace_checkpoint',
  'worktree_delivery',
  'publish_artifacts',
  'publish_task_result',
]);

const READ_ONLY_SHELL_SEGMENT_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:ls|pwd|whoami|uname|date|which|type|echo|printf|wc|stat|file|basename|dirname|realpath|id|hostname|tree|du|df)\b/,
  /^(?:cat|head|tail|less|more|grep|egrep|fgrep|rg|ag|fd|cut|tr|diff|sort|uniq|jq)\b/,
  /^sed\s+-n\b/,
  /^find\b(?!.*\s-(?:delete|exec|execdir|ok|okdir)\b)/,
  /^git\s+(?:status|diff|log|show|rev-parse|ls-files|ls-tree|cat-file|remote\s+(?:-v|show)|config\s+(?:--get|--list)|describe|shortlog|blame|grep|merge-base|rev-list|symbolic-ref|stash\s+list)\b/,
  /^git\s+branch(?:\s+(?:--list|-l|-a|--all|-r|--remotes|--show-current|-v|-vv))*\s*$/,
  /^git\s+tag\s+(?:--list|-l)\b/,
  /^gh\s+(?:pr\s+(?:view|diff|list|checks|status)|issue\s+(?:view|list|status)|repo\s+view|run\s+(?:view|list)|workflow\s+(?:view|list)|release\s+(?:view|list)|search|status|auth\s+status)\b/,
  /^gh\s+api\b(?!.*(?:\s(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b|\s(?:-f|-F|--field|--raw-field|--input)\b))/i,
  /^(?:node|pnpm|npm|yarn|bun|python3?|go|cargo|rustc|tsc|git|gh)\s+(?:--version|-v|-V)\b/,
];

const RECONCILABLE_SHELL_SEGMENT_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|build|typecheck|type-check|lint|check|vitest|jest)\b/,
  /^(?:vitest|jest|pytest|tsc|eslint|biome\s+check|prettier\s+--check|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|build|vet)|make\s+(?:test|build|check|lint))\b/,
];

function stripHarmlessRedirects(command: string): string {
  return command
    .replace(/\b[0-9]*>&[0-9]+\b/g, ' ')
    .replace(/\b2>\s*\/dev\/null\b/g, ' ');
}

function classifyShellCommandSideEffect(command: string): ToolSideEffectLevel {
  const trimmed = command.trim();
  if (!trimmed) return 'irreversible';
  const cleaned = stripHarmlessRedirects(trimmed);
  // Any command substitution, subshell, output redirection to a file, or background execution is treated as irreversible.
  if (/[`()<>]|\$\(|;\s*$/.test(cleaned)) {
    return 'irreversible';
  }
  const segments = cleaned
    .split(/\s*(?:&&|\|\||\||;)\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length === 0) return 'irreversible';

  let allReadOnly = true;
  let allReconcilableOrReadOnly = true;
  for (const segment of segments) {
    const isRead = READ_ONLY_SHELL_SEGMENT_PATTERNS.some((pattern) => pattern.test(segment));
    if (isRead) continue;
    allReadOnly = false;
    const isReconcilable = RECONCILABLE_SHELL_SEGMENT_PATTERNS.some((pattern) => pattern.test(segment));
    if (!isReconcilable) {
      allReconcilableOrReadOnly = false;
      break;
    }
  }
  if (allReadOnly) return 'read_only';
  if (allReconcilableOrReadOnly) return 'reconcilable';
  return 'irreversible';
}

function asRecord(args: unknown): Record<string, unknown> | undefined {
  return args && typeof args === 'object' && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
}

export function classifyToolSideEffect(
  toolName: string,
  args?: unknown,
  metadata?: XopcToolMetadata,
): ToolSideEffectLevel {
  if (metadata?.sideEffectLevel) {
    return metadata.sideEffectLevel;
  }
  if (metadata?.external?.readOnly === true || metadata?.annotations?.readOnlyHint === true) {
    return 'read_only';
  }
  if (metadata?.annotations?.idempotentHint === true && metadata?.annotations?.destructiveHint !== true) {
    return 'idempotent';
  }
  if (PURE_READ_ONLY_TOOLS.has(toolName)) {
    return 'read_only';
  }

  const record = asRecord(args);
  if (toolName === 'exec_command') {
    const cmd = typeof record?.cmd === 'string'
      ? record.cmd
      : typeof record?.command === 'string'
        ? record.command
        : undefined;
    return cmd ? classifyShellCommandSideEffect(cmd) : 'irreversible';
  }
  if (toolName === 'task_collaboration') {
    if (record?.command === 'get' && (record.materialize === undefined || record.materialize === false)) {
      return 'read_only';
    }
    return 'reconcilable';
  }
  if (toolName === 'managed_job') {
    const action = typeof record?.action === 'string' ? record.action : '';
    if (action === 'wait' || action === 'status' || action === 'list') {
      return 'read_only';
    }
    if (action === 'start' && typeof record?.command === 'string') {
      return classifyShellCommandSideEffect(record.command);
    }
    return 'irreversible';
  }
  if (toolName === 'delegate_subagent') {
    if (record?.mode === 'research') {
      return 'reconcilable';
    }
    return 'irreversible';
  }
  if (toolName.startsWith('mcp__')) {
    const destructive = /(?:delete|remove|destroy|purge|drop|admin|revoke)/i.test(toolName);
    if (!destructive && /(?:^|__)(?:get|list|read|search|query|find|fetch|describe|inspect|status)_?/i.test(toolName)) {
      return 'read_only';
    }
    return 'irreversible';
  }
  if (RECONCILABLE_TOOLS.has(toolName)) {
    return 'reconcilable';
  }
  return 'irreversible';
}

export function isReadOnlyTool(toolName: string, args?: unknown, metadata?: XopcToolMetadata): boolean {
  return classifyToolSideEffect(toolName, args, metadata) === 'read_only';
}

export function isAutoReplaySafeTool(level: ToolSideEffectLevel): boolean {
  return level === 'read_only' || level === 'idempotent';
}

export function isAutoReconcilableTool(level: ToolSideEffectLevel): boolean {
  return level === 'read_only' || level === 'idempotent' || level === 'reconcilable';
}

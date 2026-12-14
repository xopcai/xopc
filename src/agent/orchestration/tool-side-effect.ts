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
  'find',
  'grep',
  'tool_manual',
  'tool_search',
  'review_workspace',
  'language_diagnostics',
  'session_status',
  'memory_search',
  'memory_get',
  'read_media',
  'web_fetch',
  'web_extract',
  'web_search',
  'data_batch',
]);

export const RECONCILABLE_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'patch_file',
  'apply_patch',
  'publish_artifacts',
  'publish_task_result',
]);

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
    return 'irreversible';
  }
  if (toolName === 'delegate_subagent') {
    if (record?.mode === 'research') {
      return 'reconcilable';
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

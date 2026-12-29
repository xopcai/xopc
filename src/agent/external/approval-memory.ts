import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import {
  buildCommandRememberScope,
  isDangerousCommand,
  isSessionApprovalRemembered,
  rememberSessionApproval,
  revokeSessionApprovalGrantsByPrefix,
  type ApprovalRememberScope,
} from '../authorization/approval-memory.js';
import type { ExternalInteractionRequest } from './types.js';

const EXTERNAL_GRANT_PREFIX = 'external:';
const EXTERNAL_TASK_GRANT_PREFIX = 'external:task:';

/** Check whether a file/command operation targets a path outside the allowed root (never auto-approved). */
export function isExternalOperationOutsideRoot(
  request: ExternalInteractionRequest,
  allowedRoot: string | undefined,
): boolean {
  if (request.kind !== 'approval' || !request.operation || !allowedRoot?.trim()) return false;
  try {
    const root = realpathSync(allowedRoot);
    const op = request.operation;
    const targetRaw = op.kind === 'command' ? op.cwd : op.file;
    if (!targetRaw) return false;
    const resolvedTarget = resolve(op.workspace || root, targetRaw);
    const candidate = (() => {
      try {
        return realpathSync(resolvedTarget);
      } catch {
        return resolvedTarget;
      }
    })();
    const rel = relative(root, candidate);
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  } catch {
    return true;
  }
}

/** Detect high-risk shell commands that must never be silently auto-approved by session memory. */
export function isDangerousExternalCommand(command: string): boolean {
  return isDangerousCommand(command);
}

/** Use only concrete driver operations. MCP elicitations and unscoped prompts are one-shot. */
export function buildExternalRememberScope(request: ExternalInteractionRequest): ApprovalRememberScope | undefined {
  if (request.kind !== 'approval' || !request.operation) return undefined;
  const op = request.operation;
  if (op.kind !== request.actionKind || !op.runtime || !isAbsolute(op.workspace)) return undefined;
  try {
    const root = realpathSync(op.workspace);
    const scoped = (value: string) => {
      const path = relative(root, value);
      return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
    };
    if (op.kind === 'command') {
      if (!op.cwd || isDangerousCommand(request.question)) return undefined;
      const cwd = realpathSync(resolve(root, op.cwd));
      if (!scoped(cwd)) return undefined;
      const scope = buildCommandRememberScope(op.command, cwd, JSON.stringify([op.runtime, root]));
      return scope && { ...scope, signature: EXTERNAL_GRANT_PREFIX + scope.signature };
    }
    if (!op.file || !op.action) return undefined;
    const target = resolve(root, op.file);
    // Canonicalize parent aliases (e.g. /var on macOS), but never grant links or new files.
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.nlink !== 1) return undefined;
    const file = realpathSync(target);
    if (!scoped(file) || file === root) return undefined;
    const key = createHash('sha256').update(JSON.stringify([op.runtime, root, op.action, file])).digest('hex');
    return {
      signature: `${EXTERNAL_GRANT_PREFIX}file:${key}`,
      label: `Allow ${op.action} on ${relative(root, file)} this session`.slice(0, 200),
    };
  } catch {
    return undefined;
  }
}

export function approvalSignatureForRequest(request: ExternalInteractionRequest): string | null {
  return buildExternalRememberScope(request)?.signature ?? null;
}

/** Check whether an external approval request was already approved for this session. */
export function isExternalApprovalRemembered(
  conversationId: string,
  transcriptId: string,
  request: ExternalInteractionRequest,
  principalId?: string,
): boolean {
  const sig = approvalSignatureForRequest(request);
  if (!sig) return false;
  return isSessionApprovalRemembered({
    conversationId,
    transcriptId,
    signature: sig,
    principalId,
  });
}

/** Remember a user's "Approve for session" choice for the active transcript in the unified grants store. */
export function rememberExternalSessionApproval(
  conversationId: string,
  transcriptId: string,
  request: ExternalInteractionRequest,
  principalId?: string,
): boolean {
  const scope = buildExternalRememberScope(request);
  if (!scope) return false;
  rememberSessionApproval({
    conversationId,
    transcriptId,
    signature: scope.signature,
    label: scope.label,
    principalId,
    toolName: request.kind === 'approval' ? request.actionKind : undefined,
  });
  return true;
}

/** Clear all remembered external session approvals for a conversation (called on reset/delete). */
export function clearExternalSessionApprovals(conversationId: string): void {
  revokeSessionApprovalGrantsByPrefix(conversationId, EXTERNAL_GRANT_PREFIX);
}

function taskApprovalSignature(taskId: string, request: ExternalInteractionRequest): string | null {
  const sig = approvalSignatureForRequest(request);
  if (!sig) return null;
  return `${EXTERNAL_TASK_GRANT_PREFIX}${taskId}:${sig}`;
}

/** Check whether an external approval request was already approved for this Task across runs. */
export function isExternalTaskApprovalRemembered(
  conversationId: string,
  transcriptId: string,
  taskId: string,
  request: ExternalInteractionRequest,
  principalId?: string,
): boolean {
  const sig = taskApprovalSignature(taskId, request);
  if (!sig) return false;
  return isSessionApprovalRemembered({
    conversationId,
    transcriptId,
    signature: sig,
    principalId,
  });
}

/** Remember a user's "Approve for this Task" choice for delegated external runs. */
export function rememberExternalTaskApproval(
  conversationId: string,
  transcriptId: string,
  taskId: string,
  request: ExternalInteractionRequest,
  principalId?: string,
): boolean {
  const scope = buildExternalRememberScope(request);
  if (!scope) return false;
  rememberSessionApproval({
    conversationId,
    transcriptId,
    signature: `${EXTERNAL_TASK_GRANT_PREFIX}${taskId}:${scope.signature}`,
    label: scope.label.replace(/this session$/i, 'this task'),
    principalId,
    toolName: request.kind === 'approval' ? request.actionKind : undefined,
  });
  return true;
}

/** Remember a pre-validated approval signature scoped to a specific Task (used on parked HITL resume). */
export function rememberExternalTaskApprovalBySignature(input: {
  conversationId: string;
  transcriptId: string;
  taskId: string;
  signature: string;
  label?: string;
  principalId?: string;
  toolName?: string;
}): void {
  rememberSessionApproval({
    conversationId: input.conversationId,
    transcriptId: input.transcriptId,
    signature: `${EXTERNAL_TASK_GRANT_PREFIX}${input.taskId}:${input.signature}`,
    label: input.label ?? 'Approved for this task',
    principalId: input.principalId,
    toolName: input.toolName,
  });
}

/** Clear all remembered external approvals scoped to a specific Task. */
export function clearExternalTaskApprovals(conversationId: string, taskId: string): void {
  revokeSessionApprovalGrantsByPrefix(conversationId, `${EXTERNAL_TASK_GRANT_PREFIX}${taskId}:`);
}

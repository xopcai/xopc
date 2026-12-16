import { isAbsolute, normalize, resolve } from 'node:path';

import type {
  TaskDelegationPolicy,
  TaskForbiddenAction,
  TaskOutboxCategory,
} from '@xopcai/gateway-contract';

import type { AgentTurnPolicy } from '../agent/orchestration/agent-turn-policy.js';
import { classifyToolSideEffect } from '../agent/orchestration/tool-side-effect.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { findSessionInputByRunId } from '../storage/sqlite/session-input-repository.js';
import { createLogger } from '../utils/logger.js';
import { TaskOutboxService } from './task-outbox-service.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';

const log = createLogger('TaskOutboxGuard');

const LOCAL_FILE_WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'patch_file',
  'apply_patch',
]);

const MESSAGE_TOOL_RE = /^(?:message|send_media|send_message|channel_send|im_send|telegram_send|weixin_send|dingtalk_send)$/i;
const EMAIL_TOOL_RE = /^(?:send_email|send_mail|mail_send|mail_reply|mail_forward|email_send|email_reply)$/i;
const EXTERNAL_DOC_TOOL_RE = /^(?:write_external_doc|update_external_doc|doc_write|wiki_write|publish_doc|create_pr|create_issue|comment_pr|comment_issue)$/i;
const PAYMENT_TOOL_RE = /(?:payment|pay_|checkout|billing_charge|purchase|transfer_funds)/i;
const DELETE_FILE_TOOL_RE = /^(?:delete_file|remove_file|rm_file|unlink_file)$/i;

export interface OutboxClassification {
  kind: 'allow' | 'forbidden' | 'stage';
  forbiddenAction?: TaskForbiddenAction;
  category?: TaskOutboxCategory;
  targetSummary?: string;
  draftPreview?: string;
  rationale?: string;
  reason?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pickString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function extractShellCommand(toolName: string, args: Record<string, unknown>): string | undefined {
  if (!/^(?:exec_command|shell|bash|run_command)$/i.test(toolName)) return undefined;
  return pickString(args, ['command', 'cmd', 'script']);
}

function extractToolRef(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'xopc_tool_execute') {
    const ref = pickString(args, ['toolRef', 'tool', 'name']);
    if (ref) return ref;
  }
  return toolName;
}

const SENSITIVE_KEY_RE = /(?:token|api[_-]?key|secret|password|passwd|authorization|cookie|credential)/i;

function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redactSensitive(val, depth + 1);
  }
  return out;
}

function extractPatchTargets(args: Record<string, unknown>): { paths: string[]; hasDelete: boolean } {
  const raw = pickString(args, ['patch', 'input', 'diff', 'content']);
  if (!raw) return { paths: [], hasDelete: false };
  const paths: string[] = [];
  let hasDelete = false;
  for (const match of raw.matchAll(/^\*\*\*\s+(Add|Update|Delete)\s+File:\s*(.+?)\s*$/gmu)) {
    const op = match[1];
    const target = match[2]?.trim();
    if (op === 'Delete') hasDelete = true;
    if (target) paths.push(target);
  }
  for (const match of raw.matchAll(/^\*\*\*\s+Move to:\s*(.+?)\s*$/gmu)) {
    const target = match[1]?.trim();
    if (target) paths.push(target);
  }
  return { paths, hasDelete };
}

function inferForbiddenAction(toolName: string, args: Record<string, unknown>): TaskForbiddenAction | undefined {
  const effectiveName = extractToolRef(toolName, args);
  if (PAYMENT_TOOL_RE.test(effectiveName)) return 'payment';
  if (DELETE_FILE_TOOL_RE.test(effectiveName)) return 'delete_files';
  if (toolName === 'apply_patch' || toolName === 'patch_file') {
    if (extractPatchTargets(args).hasDelete) return 'delete_files';
  }
  if (EMAIL_TOOL_RE.test(effectiveName) || /(?:mail|email)[._:-](?:send|reply|forward)/i.test(effectiveName)) {
    return 'send_email';
  }
  if (MESSAGE_TOOL_RE.test(effectiveName) || /(?:chat|im|message|slack|telegram|weixin|dingtalk)[._:-](?:send|post|reply)/i.test(effectiveName)) {
    return 'send_message';
  }
  if (EXTERNAL_DOC_TOOL_RE.test(effectiveName)
    || /(?:doc|wiki|notion|confluence|github|jira|linear)[._:-](?:create|update|write|append|edit|comment|publish|merge)/i.test(effectiveName)) {
    return 'write_external_doc';
  }
  const cmd = extractShellCommand(toolName, args);
  if (cmd) {
    if (/\bgit\s+push\b/i.test(cmd)) return 'git_push';
    if (/(?:^|[;&|]\s*)(?:rm|unlink)\s+/i.test(cmd) || /\bgit\s+clean\s+-[a-z]*f/i.test(cmd)) return 'delete_files';
    if (/\bgh\s+(?:pr|issue)\s+(?:create|comment|close|merge|edit)\b/i.test(cmd)) return 'write_external_doc';
    if (/\bgh\s+api\b.*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b/i.test(cmd)) return 'write_external_doc';
  }
  return undefined;
}

function inferOutboxCategory(toolName: string, args: Record<string, unknown>): TaskOutboxCategory | undefined {
  const effectiveName = extractToolRef(toolName, args);
  if (EMAIL_TOOL_RE.test(effectiveName) || /(?:mail|email)[._:-](?:send|reply|forward)/i.test(effectiveName)) {
    return 'email';
  }
  if (MESSAGE_TOOL_RE.test(effectiveName) || /(?:chat|im|message|slack|telegram|weixin|dingtalk)[._:-](?:send|post|reply)/i.test(effectiveName)) {
    return 'message';
  }
  if (EXTERNAL_DOC_TOOL_RE.test(effectiveName)
    || /(?:doc|wiki|notion|confluence|github|jira|linear)[._:-](?:create|update|write|append|edit|comment|publish)/i.test(effectiveName)) {
    return 'external_doc';
  }
  if (toolName === 'browser_use') {
    const action = pickString(args, ['action', 'operation', 'intent', 'goal']) ?? '';
    if (/(?:submit|upload|publish|send|checkout|post|confirm)/i.test(action)) {
      return 'browser_action';
    }
  }
  const cmd = extractShellCommand(toolName, args);
  if (cmd) {
    if (/\bgh\s+(?:pr|issue)\s+(?:create|comment|edit)\b/i.test(cmd)) return 'external_doc';
    if (/\bgh\s+api\b.*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b/i.test(cmd)) return 'external_doc';
    if (/\bcurl\b.*(?:(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b|-d\b|--data(?:-[a-z]+)?\b)/i.test(cmd)) {
      return 'external_doc';
    }
  }
  return undefined;
}

function summarizeTarget(category: TaskOutboxCategory, toolName: string, args: Record<string, unknown>): string {
  const effectiveName = extractToolRef(toolName, args);
  const recipient = pickString(args, ['to', 'recipient', 'chatId', 'channel', 'target', 'url', 'docId', 'title', 'subject']);
  if (recipient) {
    return `${category}: ${effectiveName} → ${recipient}`.slice(0, 260);
  }
  const cmd = extractShellCommand(toolName, args);
  if (cmd) return `${category}: ${cmd.slice(0, 220)}`;
  return `${category}: ${effectiveName}`;
}

function buildDraftPreview(args: Record<string, unknown>): string {
  const text = pickString(args, ['body', 'text', 'content', 'message', 'markdown', 'draft', 'caption', 'command']);
  if (text) return text.slice(0, 8_000);
  return JSON.stringify(redactSensitive(args), null, 2).slice(0, 8_000);
}

function stripTrailingSeparators(value: string): string {
  if (value === '/' || value === '\\') return value;
  return value.replace(/[/\\]+$/u, '');
}

function isPathAllowed(targetPath: string, allowedPaths: readonly string[], workspaceRoot?: string): boolean {
  const base = workspaceRoot ? resolve(workspaceRoot) : process.cwd();
  const normalizedTarget = stripTrailingSeparators(normalize(isAbsolute(targetPath) ? targetPath : resolve(base, targetPath)));
  return allowedPaths.some((allowed) => {
    const normalizedAllowed = stripTrailingSeparators(normalize(isAbsolute(allowed) ? allowed : resolve(base, allowed)));
    return normalizedTarget === normalizedAllowed
      || normalizedTarget.startsWith(`${normalizedAllowed}/`)
      || normalizedTarget.startsWith(`${normalizedAllowed}\\`);
  });
}

export function evaluateOutboxPolicy(input: {
  toolName: string;
  args: unknown;
  policy: TaskDelegationPolicy;
  workspaceRoot?: string;
}): OutboxClassification {
  const args = asRecord(input.args);
  const sideEffect = classifyToolSideEffect(input.toolName, args);
  if (sideEffect === 'read_only') {
    return { kind: 'allow' };
  }

  // 1. Hard-enforced forbidden actions (never staged, never executed).
  const forbiddenSet = new Set(input.policy.forbidden ?? []);
  const matchedForbidden = inferForbiddenAction(input.toolName, args);
  if (matchedForbidden && forbiddenSet.has(matchedForbidden)) {
    return {
      kind: 'forbidden',
      forbiddenAction: matchedForbidden,
      reason: `Blocked by overnight task contract forbidden policy (${matchedForbidden}). Do not attempt workarounds.`,
    };
  }

  // 2. Local file write scope guard if writablePaths is explicitly configured (fail-closed).
  const writablePaths = input.policy.scope?.writablePaths;
  if (writablePaths && writablePaths.length > 0 && LOCAL_FILE_WRITE_TOOLS.has(input.toolName)) {
    const directPath = pickString(args, ['path', 'filePath', 'file_path', 'targetPath']);
    const targets = directPath
      ? [directPath]
      : (input.toolName === 'apply_patch' || input.toolName === 'patch_file')
        ? extractPatchTargets(args).paths
        : [];
    if (targets.length === 0) {
      return {
        kind: 'forbidden',
        reason: `Blocked ${input.toolName}: target path could not be verified against task writablePaths.`,
      };
    }
    const disallowed = targets.find((targetPath) => !isPathAllowed(targetPath, writablePaths, input.workspaceRoot));
    if (disallowed) {
      return {
        kind: 'forbidden',
        reason: `Blocked write to "${disallowed}": outside allowed task writablePaths.`,
      };
    }
  }

  // 3. Stage external side-effect actions into Task Outbox when stage_all_external is active.
  const stageExternal = input.policy.scope?.outboxPolicy === 'stage_all_external'
    || input.policy.executionMode === 'overnight';
  if (stageExternal) {
    const category = inferOutboxCategory(input.toolName, args);
    if (category) {
      return {
        kind: 'stage',
        category,
        targetSummary: summarizeTarget(category, input.toolName, args),
        draftPreview: buildDraftPreview(args),
        rationale: pickString(args, ['rationale', 'reason', 'summary']) ?? `Staged external ${category} action during overnight run`,
      };
    }
  }

  return { kind: 'allow' };
}

export interface CreateTaskOutboxGuardOptions {
  taskId: string;
  taskRunId: string;
  conversationId?: string;
  policy: TaskDelegationPolicy;
  workspaceRoot?: string;
  outboxService?: TaskOutboxService;
}

/**
 * Turn policy that enforces overnight forbidden actions, writablePaths scope, and stages
 * outbound side-effect calls into Task Outbox while returning a structured synthetic tool
 * receipt so the agent continues remaining read-only research and report drafting.
 */
export function createTaskOutboxGuard(options: CreateTaskOutboxGuardOptions): AgentTurnPolicy {
  const outboxService = options.outboxService ?? new TaskOutboxService();

  return {
    reset() {},

    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      const args = asRecord(context.args);
      if (extractToolRef(context.toolCall.name, args) === 'github_review_reply')
        return { block: true, reason: 'GitHub review replies require individual owner confirmation in Chat info.' };
      const evaluation = evaluateOutboxPolicy({
        toolName: context.toolCall.name,
        args,
        policy: options.policy,
        workspaceRoot: options.workspaceRoot,
      });

      if (evaluation.kind === 'allow') {
        return undefined;
      }

      if (evaluation.kind === 'forbidden') {
        log.warn(
          {
            taskId: options.taskId,
            taskRunId: options.taskRunId,
            toolName: context.toolCall.name,
            forbiddenAction: evaluation.forbiddenAction,
          },
          `Blocked forbidden tool call during overnight task: ${context.toolCall.name}`,
        );
        return {
          block: true,
          reason: evaluation.reason ?? 'Blocked by task delegation policy.',
        };
      }

      const staged = outboxService.stage({
        taskId: options.taskId,
        taskRunId: options.taskRunId,
        conversationId: options.conversationId,
        category: evaluation.category ?? 'other',
        toolName: context.toolCall.name,
        args,
        targetSummary: evaluation.targetSummary ?? context.toolCall.name,
        draftPreview: evaluation.draftPreview ?? '',
        rationale: evaluation.rationale ?? 'Staged during overnight run',
      });

      log.info(
        {
          taskId: options.taskId,
          taskRunId: options.taskRunId,
          outboxId: staged.item.id,
          category: staged.item.category,
          toolName: staged.item.toolName,
          created: staged.created,
        },
        `Staged external action into Task Outbox (${staged.item.id})`,
      );

      return {
        block: true,
        reason: JSON.stringify({
          staged: true,
          outboxId: staged.item.id,
          category: staged.item.category,
          status: 'pending_morning_approval',
          alreadyStaged: !staged.created,
          message: 'External action has been safely staged as a draft in Task Outbox for morning user review. Do not retry this action or send via another tool; continue your remaining read-only research and draft deliverables.',
        }),
      };
    },

    async afterToolCall() {
      return undefined;
    },

    shouldStopAfterTurn() {
      return false;
    },
  };
}

export function resolveTaskOutboxGuardForSession(
  conversationId: string,
  runId: string,
  workspaceRoot?: string,
): AgentTurnPolicy | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const input = findSessionInputByRunId(conversationId, runId);
  if (!input?.taskRunId) return undefined;
  const run = new TaskRunRepository().get(input.taskRunId);
  if (!run) return undefined;
  const task = new TaskRepository().get(run.taskId);
  const delegationPolicy = task?.contract?.delegationPolicy;
  if (!task || !delegationPolicy) return undefined;

  const active = delegationPolicy.executionMode === 'overnight'
    || delegationPolicy.scope?.outboxPolicy === 'stage_all_external'
    || (delegationPolicy.forbidden?.length ?? 0) > 0
    || (delegationPolicy.scope?.writablePaths?.length ?? 0) > 0;
  if (!active) return undefined;

  return createTaskOutboxGuard({
    taskId: task.id,
    taskRunId: run.id,
    conversationId,
    policy: delegationPolicy,
    workspaceRoot,
  });
}

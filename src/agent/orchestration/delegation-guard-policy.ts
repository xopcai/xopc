import { createLogger } from '../../utils/logger.js';
import type { AgentTurnPolicy } from './agent-turn-policy.js';

const log = createLogger('DelegationGuardPolicy');

const CJK_RE = /[\u3400-\u9fff]/u;
const MAX_ACK_LABEL_CHARS = 48;

export interface SpawnedTaskSummary {
  taskId: string;
  title?: string;
  objective?: string;
  ephemeral?: boolean;
}

export interface CreateDelegationGuardPolicyOptions {
  conversationId?: string;
  preferZh?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractResultText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type?: string; text?: string } => Boolean(block && typeof block === 'object'))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!)
    .join('\n')
    .trim();
}

/**
 * Extracts the leading JSON object even when `appendProductDeliveryText` appends
 * markdown links and `xopc-product-delivery:...` trailers after the JSON payload.
 */
function parseLeadingJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{');
  if (start === -1) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1)) as unknown;
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function truncateLabel(value: string): string {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  if (normalized.length <= MAX_ACK_LABEL_CHARS) return normalized;
  return `${normalized.slice(0, MAX_ACK_LABEL_CHARS - 1).trimEnd()}…`;
}

/**
 * Deterministic foreground guard for Personal AI task delegation:
 * 1. Blocks same-turn polling (`delegate_task(get | list)`) after a task is submitted.
 * 2. Injects a corrective guard when `delegate_task(submit)` fails so the model does not
 *    falsely promise that background execution started.
 * 3. Synthesizes a concise locale-appropriate confirmation if a task was persisted in the
 *    turn but the model ended with empty text.
 */
export function createDelegationGuardPolicy(
  options: CreateDelegationGuardPolicyOptions = {},
): AgentTurnPolicy & { getSpawnedTasks: () => readonly SpawnedTaskSummary[] } {
  const spawnedTasks: SpawnedTaskSummary[] = [];

  const isZh = (fallbackSample?: string): boolean => {
    if (options.preferZh !== undefined) return options.preferZh;
    if (fallbackSample && CJK_RE.test(fallbackSample)) return true;
    return spawnedTasks.some(
      (task) => Boolean((task.title && CJK_RE.test(task.title)) || (task.objective && CJK_RE.test(task.objective))),
    );
  };

  return {
    reset() {
      spawnedTasks.length = 0;
    },

    getSpawnedTasks() {
      return [...spawnedTasks];
    },

    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      if (context.toolCall.name !== 'delegate_task') return undefined;
      const args = asRecord(context.args);
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      if (spawnedTasks.length === 0) return undefined;

      const requestedTaskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      const isPollingNewTask = command === 'list'
        || (command === 'get' && (!requestedTaskId || spawnedTasks.some((task) => task.taskId === requestedTaskId)));
      if (isPollingNewTask) {
        log.info(
          {
            conversationId: options.conversationId,
            command,
            requestedTaskId: requestedTaskId || undefined,
            spawnedTaskIds: spawnedTasks.map((task) => task.taskId),
          },
          `Blocked same-turn delegate_task(${command}) polling after task submission`,
        );
        return {
          block: true,
          reason: 'Task already submitted in this turn. Reply briefly to the user and end the turn; do not poll newly created tasks.',
        };
      }
      return undefined;
    },

    async afterToolCall(context) {
      if (context.toolCall.name !== 'delegate_task') return undefined;
      const args = asRecord(context.args);
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      if (command !== 'submit') return undefined;

      const rawText = extractResultText(context.result?.content);
      const parsed = parseLeadingJsonObject(rawText);
      const taskRecord = asRecord(parsed?.task);
      const taskId = typeof taskRecord.id === 'string' ? taskRecord.id.trim() : '';
      const succeeded = !context.isError && parsed?.ok === true && taskId.length > 0;

      if (succeeded) {
        const title = typeof taskRecord.title === 'string' ? taskRecord.title.trim() : undefined;
        const objective = typeof args.objective === 'string' ? args.objective.trim() : undefined;
        const ephemeral = parsed?.visibility === 'ephemeral' || args.ephemeral === true;
        if (!spawnedTasks.some((entry) => entry.taskId === taskId)) {
          spawnedTasks.push({
            taskId,
            ...(title ? { title } : {}),
            ...(objective ? { objective } : {}),
            ...(ephemeral ? { ephemeral } : {}),
          });
        }
        return undefined;
      }

      const sample = typeof args.objective === 'string' ? args.objective.trim() : rawText;
      const failedLabel = typeof args.objective === 'string' && args.objective.trim()
        ? truncateLabel(args.objective)
        : '';
      log.warn(
        {
          conversationId: options.conversationId,
          isError: context.isError,
          priorSpawnedCount: spawnedTasks.length,
          errorPreview: rawText.slice(0, 240),
        },
        'delegate_task(submit) failed; injecting anti-false-promise guard',
      );
      return {
        appendText: isZh(sample)
          ? `[系统护栏] delegate_task(submit)${failedLabel ? `（${failedLabel}）` : ''} 未成功创建后台任务。请向用户如实说明具体的失败或阻塞原因，切勿声称该项已交给后台或已经开始处理。`
          : `[Host guard] delegate_task(submit)${failedLabel ? ` (${failedLabel})` : ''} did not create a background task. Explain the actual error or blocker clearly to the user, and do NOT claim that this background work has started.`,
      };
    },

    shouldStopAfterTurn() {
      return false;
    },

    resolveFallbackAssistantText() {
      if (spawnedTasks.length === 0) return undefined;
      const zh = isZh();
      if (spawnedTasks.length === 1) {
        const first = spawnedTasks[0]!;
        const rawLabel = first.title || first.objective;
        const label = rawLabel ? truncateLabel(rawLabel) : '';
        if (zh) {
          return label
            ? `已交给后台处理（${label}），有结果会直接发给你。`
            : '已交给后台处理，有结果会直接发给你。';
        }
        return label
          ? `Sent to the background (${label})—I'll share the result here once it's ready.`
          : "Sent to the background—I'll share the result here once it's ready.";
      }
      return zh
        ? `已将 ${spawnedTasks.length} 项任务交给后台处理，有结果会陆续发给你。`
        : `Sent ${spawnedTasks.length} tasks to the background—I'll share the results here once they're ready.`;
    },
  };
}

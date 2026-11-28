import { finalReplyCharacterLimit, isChatReplyOutput } from './task-final-reply.js';
import {
  defineTaskContract,
  inferFastTaskCapabilities,
  type TaskContractDefinition,
} from './task-contract-definition.js';
import { resolveTaskLocale } from './task-language.js';
import { EXECUTION_CAPABILITIES, type ExecutionCapability } from './task-execution-capabilities.js';

export interface TaskContractPlanningInput {
  objective: string;
  locale?: 'en' | 'zh';
  taskContext?: string;
  projectContext?: string;
  userContext?: string;
  signal?: AbortSignal;
}

export interface TaskContractPlanner {
  plan(input: TaskContractPlanningInput): Promise<TaskContractDefinition>;
}

function parseObject(raw: string): Record<string, unknown> | undefined {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

function strings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean))].slice(0, max);
}

export function parseTaskContractResponse(raw: string): TaskContractDefinition | undefined {
  const parsed = parseObject(raw);
  if (!parsed) return undefined;
  if (['expectedOutputs', 'acceptanceCriteria', 'constraints', 'approvalRequired', 'assumptions', 'risks'].some(key =>
    parsed[key] !== undefined && (!Array.isArray(parsed[key]) || (parsed[key] as unknown[]).some(value => typeof value !== 'string')))) return undefined;
  if (parsed.acceptancePolicy !== undefined && !['verified_auto', 'manual'].includes(String(parsed.acceptancePolicy))) return undefined;
  const objective = typeof parsed.objective === 'string' ? parsed.objective.trim() : '';
  const expectedOutputs = strings(parsed.expectedOutputs, 8);
  const plannedCriteria = strings(parsed.acceptanceCriteria, 40);
  const writeBoundary = (criterion: string) => /(?:仅|只)(?:能)?写入|未(?:覆盖|修改).*其他文件|(?:write only|only write)|(?:not|never) (?:overwrite|modify).*other files/i.test(criterion);
  const deliveryPhrase = /最终(?:的)?(?:回复|答复)|交付说明(?:仅|只|中|不|未)|(?:final|future) (?:chat )?(?:reply|response)|(?:delivery|chat) (?:message|reply)/i;
  const chatReplyOutput = expectedOutputs.some(isChatReplyOutput);
  const deliveryBoundary = (criterion: string) => !chatReplyOutput
    && finalReplyCharacterLimit(criterion) === undefined && deliveryPhrase.test(criterion);
  const boundary = (criterion: string) => writeBoundary(criterion) || deliveryBoundary(criterion);
  const acceptanceCriteria = plannedCriteria.filter(criterion => !writeBoundary(criterion)).flatMap(criterion => {
    if (!deliveryBoundary(criterion)) return [criterion];
    const position = criterion.search(deliveryPhrase);
    const prefix = criterion.slice(0, position).replace(/[，,;；。\s]*(?:并且|且|并|and)?\s*$/i, '').trim();
    return prefix && /运行|执行|发布|生成|校验|\b(?:run|execut|publish|generat|verif)/i.test(prefix) ? [prefix] : [];
  }).filter(criterion =>
    !(/publish_task_result/.test(criterion) && /调用|使用|提交|返回|检查|验收|call|submit|review/i.test(criterion)
      && !/报告.*(?:说明|描述)|文档.*(?:说明|描述)|(?:report|document).*describe/i.test(criterion)));
  if (Array.isArray(parsed.acceptanceCriteria) && parsed.acceptanceCriteria.length > 40) return undefined;
  if (!objective || expectedOutputs.length === 0 || acceptanceCriteria.length === 0) return undefined;
  if (parsed.requiredCapabilities !== undefined && (!Array.isArray(parsed.requiredCapabilities)
    || parsed.requiredCapabilities.some(name => typeof name !== 'string' || !Object.hasOwn(EXECUTION_CAPABILITIES, name)))) return undefined;
  return {
    objective,
    ...(parsed.acceptancePolicy === undefined ? {} : { acceptancePolicy: parsed.acceptancePolicy as 'verified_auto' | 'manual' }),
    ...(parsed.requiredCapabilities === undefined ? {} : { requiredCapabilities: strings(parsed.requiredCapabilities, 6) as ExecutionCapability[] }),
    expectedOutputs,
    acceptanceCriteria,
    constraints: [...new Set([...strings(parsed.constraints, 10), ...plannedCriteria.filter(boundary)])],
    approvalRequired: strings(parsed.approvalRequired, 8),
    assumptions: strings(parsed.assumptions, 10),
    risks: strings(parsed.risks, 10),
  };
}

/**
 * Deterministic zero-LLM contract planner.
 * Preserves explicit user objectives without inventing speculative acceptance criteria,
 * and infers required execution capabilities directly from task signals.
 */
export class DeterministicTaskContractPlanner implements TaskContractPlanner {
  async plan(input: TaskContractPlanningInput): Promise<TaskContractDefinition> {
    input.signal?.throwIfAborted();
    const locale = resolveTaskLocale({ locale: input.locale, title: input.objective });
    const base = defineTaskContract(input.objective, locale);
    if ((input.taskContext?.length ?? 0) > 96_000) {
      return { ...base, capabilityPlanning: 'unavailable' };
    }
    const requiredCapabilities = inferFastTaskCapabilities({
      objective: base.objective,
      body: [input.taskContext, input.projectContext].filter(Boolean).join('\n'),
      expectedOutputs: base.expectedOutputs,
    });
    return {
      ...base,
      requiredCapabilities,
      capabilityPlanning: 'complete',
    };
  }
}

export { DeterministicTaskContractPlanner as ModelTaskContractPlanner };

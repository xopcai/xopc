import {
  defineTaskContract,
  inferFastTaskCapabilities,
  type TaskContractDefinition,
} from './task-contract-definition.js';
import { resolveTaskLocale } from './task-language.js';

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

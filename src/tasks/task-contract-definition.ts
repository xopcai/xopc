import type { TaskDelegationPolicy } from '@xopcai/gateway-contract';

export interface TaskContractDefinition {
  acceptancePolicy?: 'verified_auto' | 'manual';
  objective: string;
  expectedOutputs: string[];
  acceptanceCriteria: string[];
  constraints: string[];
  approvalRequired: string[];
  assumptions: string[];
  risks: string[];
  delegationPolicy?: TaskDelegationPolicy;
}

export function defineTaskContract(objectiveInput: string, locale?: 'en' | 'zh'): TaskContractDefinition {
  const objective = objectiveInput.trim();
  if (!objective) throw new Error('Objective is required');
  const chinese = locale ? locale === 'zh' : /[\u3400-\u9fff]/u.test(objective);
  return {
    objective,
    expectedOutputs: [objective],
    acceptanceCriteria: chinese
      ? [`已交付：${objective}`, '结果有可检查的证据，并满足用户明确提出的约束。']
      : [`Delivered: ${objective}`, 'The result has inspectable evidence and satisfies the user-provided constraints.'],
    constraints: [],
    approvalRequired: [],
    assumptions: [],
    risks: [],
  };
}

/**
 * Returns true when a task uses the default lightweight contract (including warm follow-ups)
 * rather than custom caller-specified acceptance criteria or high-risk approval gates.
 */
export function isLightweightDefaultContract(contract: {
  objective: string;
  expectedOutputs: readonly string[];
  acceptanceCriteria: readonly string[];
  approvalRequired?: readonly string[];
  constraints?: readonly string[];
  outputDestinations?: readonly unknown[];
  risks?: readonly string[];
  delegationPolicy?: TaskDelegationPolicy;
} | undefined): boolean {
  if (!contract) return false;
  if (contract.delegationPolicy?.executionMode === 'overnight') return false;
  if (contract.delegationPolicy?.budget || (contract.delegationPolicy?.forbidden?.length ?? 0) > 0) return false;
  if ((contract.approvalRequired?.length ?? 0) > 0 || (contract.risks?.length ?? 0) > 0) return false;
  if (contract.constraints?.length || contract.outputDestinations?.length) return false;
  const baseObjective = contract.objective.split(/\n(?:Current revision|Follow-up):/)[0]?.trim() ?? contract.objective.trim();
  if (!baseObjective || contract.expectedOutputs.length > 1) return false;
  if (contract.expectedOutputs.length && ![contract.objective.trim(), baseObjective].includes(contract.expectedOutputs[0]!)) return false;
  if (contract.acceptanceCriteria.length === 0) return true;
  for (const locale of ['zh', 'en'] as const) {
    for (const candidate of [contract.objective.trim(), baseObjective]) {
      const def = defineTaskContract(candidate, locale);
      if (JSON.stringify(contract.acceptanceCriteria) === JSON.stringify(def.acceptanceCriteria)) {
        return true;
      }
    }
  }
  return false;
}

import type { TaskDelegationPolicy } from '@xopcai/gateway-contract';

export interface TaskContractDefinition {
  objective: string;
  expectedOutputs: string[];
  constraints: string[];
  delegationPolicy?: TaskDelegationPolicy;
}

export function defineTaskContract(objectiveInput: string): TaskContractDefinition {
  const objective = objectiveInput.trim();
  if (!objective) throw new Error('Objective is required');
  return {
    objective,
    expectedOutputs: [objective],
    constraints: [],
  };
}

/**
 * Returns true when a task uses the default lightweight contract (including warm follow-ups)
 * rather than custom constraints, budgets, or workspace destinations.
 */
export function isLightweightDefaultContract(contract: {
  objective: string;
  expectedOutputs: readonly string[];
  constraints?: readonly string[];
  outputDestinations?: readonly unknown[];
  delegationPolicy?: TaskDelegationPolicy;
} | undefined): boolean {
  if (!contract) return false;
  if (contract.delegationPolicy?.budget || (contract.delegationPolicy?.forbidden?.length ?? 0) > 0) return false;
  if (contract.constraints?.length || contract.outputDestinations?.length) return false;
  const baseObjective = contract.objective.split(/\nFollow-up:/)[0]?.trim() ?? contract.objective.trim();
  if (!baseObjective || contract.expectedOutputs.length > 1) return false;
  if (contract.expectedOutputs.length && ![contract.objective.trim(), baseObjective].includes(contract.expectedOutputs[0]!)) return false;
  return true;
}

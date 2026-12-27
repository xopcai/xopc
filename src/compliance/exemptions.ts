import type { ResolvedCompliancePolicy } from './profiles.js';

/**
 * Operations that do not synthesize new semantic content and are therefore
 * exempt from new-content AIGC labeling under TC260 Terminal Intelligent Assistant §6.
 */
export type MechanicalOperationKind =
  | 'app_launch'
  | 'system_setting'
  | 'file_search'
  | 'file_move'
  | 'asr_dictation'
  | 'spellcheck_punctuation'
  | 'format_conversion'
  | 'crop_rotate'
  | 'audio_denoise';

const MECHANICAL_OPERATIONS: ReadonlySet<string> = new Set<MechanicalOperationKind>([
  'app_launch',
  'system_setting',
  'file_search',
  'file_move',
  'asr_dictation',
  'spellcheck_punctuation',
  'format_conversion',
  'crop_rotate',
  'audio_denoise',
]);

/**
 * Returns true when an operation is a purely mechanical/non-generative helper
 * exempted from new AIGC content labeling.
 *
 * Note: Dictation with generative refinement (`refinementMode === 'light' | 'custom'`)
 * is NOT exempt and must pass `generativeRefinement: true`.
 */
export function isExemptFromAigcLabeling(
  operation: string,
  policy: ResolvedCompliancePolicy,
  options?: { generativeRefinement?: boolean },
): boolean {
  if (!policy.office.exemptMechanicalActions) return false;
  if (options?.generativeRefinement) return false;
  return MECHANICAL_OPERATIONS.has(operation);
}

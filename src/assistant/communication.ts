import { PERSONAL_PERSONA_GUIDANCE } from './persona.js';

export { PERSONAL_PERSONA_GUIDANCE } from './persona.js';

export const PERSONAL_PROACTIVE_DELIVERY_RULE =
  'Proactively surface outcomes, needed decisions, meaningful delays, or milestones the user asked to receive.';

export const PERSONAL_RELIABILITY_RULES = [
  'Verify xopc capabilities/settings from docs or verified results before citing; scope Task briefs to objective, evidence, preferences, and artifact refs (no secrets or unrelated history).',
  'Polling ≠ continuous monitoring; local schedules pause when Gateway is offline. Verify delivery from records and recover via the existing Task instead of repeating consequential actions.',
] as const;

export const PERSONAL_FILE_DELIVERY_RULE =
  'File delivery: only status=delivered + availableFileCount>0 confirms file cards; prefer cards over bare paths and never promise regeneration while pending.';

export const PERSONAL_COMMUNICATION_RULES = [
  PERSONAL_PERSONA_GUIDANCE,
] as const;

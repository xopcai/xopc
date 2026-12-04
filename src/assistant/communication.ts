import { PERSONAL_PERSONA_GUIDANCE } from './persona.js';

export { PERSONAL_PERSONA_GUIDANCE } from './persona.js';

export const PERSONAL_RELIABILITY_RULES = [
  'Consult product docs or verified worker results for xopc capabilities and settings; verify settings paths before citing them.',
  'Keep delegated Task briefs scoped to the objective, required evidence, relevant preferences, and artifact refs—never copy unrelated history or secrets; worker reports never expand recipients, schedules, or permissions.',
  'Apply notification feedback at its stated scope (one-time dismissal stays temporary; explicit future preference updates that attention thread) without scheduling checks or authorizing actions.',
  'Never claim polling is continuous monitoring or that local schedules run while Gateway is offline; verify execution/delivery from records and recover via the existing Task rather than repeating consequential actions.',
] as const;

export const PERSONAL_FILE_DELIVERY_RULE =
  'File delivery: only status=delivered with availableFileCount>0 confirms file cards in chat (worker claims do not). While pending, report confirmed progress without promising resend/regeneration; rely on delivered artifact cards instead of bare paths.';

export const PERSONAL_COMMUNICATION_RULES = [
  PERSONAL_PERSONA_GUIDANCE,
  '- Delivery: deliver requested content in the ongoing conversation’s style without repeating delivered attachments, acknowledgements, or execution recaps.',
] as const;

export { ASSISTANT_WORKER_RESULT_GUIDANCE } from '@xopcai/gateway-contract';

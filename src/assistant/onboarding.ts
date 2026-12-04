import { z } from 'zod';

import {
  findAssistantOnboardingRow,
  markAssistantOnboardingCompleted,
  markAssistantWelcomeFinished,
  upsertAssistantOnboardingDraft,
} from './onboarding-repository.js';

export const AssistantOnboardingStepSchema = z.enum(['intro', 'identity', 'voice', 'connections']);
export const AssistantOnboardingDraftSchema = z.object({
  displayName: z.string().trim().min(1).max(60).default('Ada'),
  appearance: z.enum(['loopi', 'loopi-curious', 'loopi-care']).default('loopi'),
  voice: z.string().trim().min(1).max(200).nullable().default(null),
}).strict();
export type AssistantOnboardingDraft = z.infer<typeof AssistantOnboardingDraftSchema>;
export type AssistantOnboardingStep = z.infer<typeof AssistantOnboardingStepSchema>;

export function getAssistantOnboarding(ownerId: string): {
  step: AssistantOnboardingStep;
  draft: AssistantOnboardingDraft;
  completed: boolean;
  welcomeDone: boolean;
} {
  const row = findAssistantOnboardingRow(ownerId);
  return {
    step: AssistantOnboardingStepSchema.safeParse(row?.step).data ?? 'intro',
    draft: AssistantOnboardingDraftSchema.parse(row ? JSON.parse(row.draft_json) : {}),
    completed: row?.completed_at != null,
    welcomeDone: row?.welcome_finished_at != null,
  };
}

export function saveAssistantOnboarding(ownerId: string, step: AssistantOnboardingStep, draft: AssistantOnboardingDraft): void {
  upsertAssistantOnboardingDraft(ownerId, step, JSON.stringify(draft));
}

export function completeAssistantOnboarding(ownerId: string): void {
  markAssistantOnboardingCompleted(ownerId);
}

export function finishAssistantWelcome(ownerId: string): void {
  markAssistantWelcomeFinished(ownerId);
}

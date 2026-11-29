import { z } from 'zod';

import {
  findPersonalOnboardingRow,
  markPersonalOnboardingCompleted,
  markPersonalWelcomeFinished,
  upsertPersonalOnboardingDraft,
} from './onboarding-repository.js';

export const PersonalOnboardingStepSchema = z.enum(['intro', 'identity', 'voice', 'connections']);
export const PersonalOnboardingDraftSchema = z.object({
  displayName: z.string().trim().min(1).max(60).default('Ada'),
  appearance: z.enum(['loopi', 'loopi-curious', 'loopi-care']).default('loopi'),
  voice: z.string().trim().min(1).max(200).nullable().default(null),
}).strict();
export type PersonalOnboardingDraft = z.infer<typeof PersonalOnboardingDraftSchema>;
export type PersonalOnboardingStep = z.infer<typeof PersonalOnboardingStepSchema>;

export function getPersonalOnboarding(ownerId: string): {
  step: PersonalOnboardingStep;
  draft: PersonalOnboardingDraft;
  completed: boolean;
  welcomeDone: boolean;
} {
  const row = findPersonalOnboardingRow(ownerId);
  return {
    step: PersonalOnboardingStepSchema.safeParse(row?.step).data ?? 'intro',
    draft: PersonalOnboardingDraftSchema.parse(row ? JSON.parse(row.draft_json) : {}),
    completed: row?.completed_at != null,
    welcomeDone: row?.welcome_finished_at != null,
  };
}

export function savePersonalOnboarding(ownerId: string, step: PersonalOnboardingStep, draft: PersonalOnboardingDraft): void {
  upsertPersonalOnboardingDraft(ownerId, step, JSON.stringify(draft));
}

export function completePersonalOnboarding(ownerId: string): void {
  markPersonalOnboardingCompleted(ownerId);
}

export function finishPersonalWelcome(ownerId: string): void {
  markPersonalWelcomeFinished(ownerId);
}

import { z } from 'zod';

export const suggestionIntentSchema = z.enum([
  'deepen',
  'challenge',
  'plan',
  'execute',
  'verify',
  'refine',
  'pivot',
  'express',
]);
export type SuggestionIntent = z.infer<typeof suggestionIntentSchema>;

export const suggestionKindSchema = z.enum(['question', 'action', 'expression']);
export type SuggestionKind = z.infer<typeof suggestionKindSchema>;

export const suggestionStyleSchema = z.enum(['terse', 'direct', 'conversational']);
export type SuggestionStyle = z.infer<typeof suggestionStyleSchema>;

export const nextTurnSuggestionSchema = z.object({
  id: z.string().uuid(), conversationId: z.string(), transcriptId: z.string(), sourceRunId: z.string(),
  inputRevision: z.number().int().nonnegative(), transcriptCursor: z.number().int().nonnegative(),
  agentId: z.string(), locale: z.enum(['zh', 'en']), prompt: z.string().min(1).max(160), expiresAt: z.number(),
  intent: suggestionIntentSchema.optional(),
  kind: suggestionKindSchema.optional(),
  phaseIndex: z.number().int().nonnegative().optional(),
  phaseReason: z.string().min(1).max(64).optional(),
});
export type NextTurnSuggestion = z.infer<typeof nextTurnSuggestionSchema>;
export const nextTurnSuggestionResponseSchema = z.object({
  status: z.enum(['ready', 'pending', 'none']),
  suggestion: nextTurnSuggestionSchema.optional(),
  nextRefreshAt: z.number().int().positive().optional(),
});
export type NextTurnSuggestionResponse = z.infer<typeof nextTurnSuggestionResponseSchema>;
export const nextTurnSuggestionFeedbackSchema = z.object({
  suggestionId: z.string().uuid(), impressionId: z.string().uuid(),
  event: z.enum(['shown', 'accepted', 'dismissed', 'submitted']), edited: z.boolean().optional(),
}).strict();
export type NextTurnSuggestionFeedback = z.infer<typeof nextTurnSuggestionFeedbackSchema>;

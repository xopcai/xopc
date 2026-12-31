import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const choice = z.strictObject({ id, label: z.string().trim().min(1).max(120), description: z.string().max(500).optional() });
const common = { id, header: z.string().trim().min(1).max(24), question: z.string().trim().min(1).max(1000) };
const clarificationQuestionSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('text') }),
  z.strictObject({ ...common, type: z.literal('single_choice'), choices: z.array(choice).min(2).max(10), recommendedChoiceId: id.optional() }),
  z.strictObject({ ...common, type: z.literal('multi_choice'), choices: z.array(choice).min(2).max(10), recommendedChoiceIds: z.array(id).min(1).max(10).optional() }),
]);
export const clarificationQuestionsSchema = z.array(clarificationQuestionSchema).min(1).max(3).superRefine((questions, ctx) => {
  if (new Set(questions.map(q => q.id)).size !== questions.length) ctx.addIssue({ code: 'custom', message: 'Duplicate question IDs' });
  questions.forEach((q, index) => {
    if (q.type !== 'single_choice' && q.type !== 'multi_choice') return;
    if (new Set(q.choices.map(c => c.id)).size !== q.choices.length) ctx.addIssue({ code: 'custom', path: [index, 'choices'], message: 'Duplicate choice IDs' });
    if (q.type === 'single_choice' && q.recommendedChoiceId && !q.choices.some(c => c.id === q.recommendedChoiceId)) {
      ctx.addIssue({ code: 'custom', path: [index, 'recommendedChoiceId'], message: 'Unknown recommended choice' });
    }
    if (q.type === 'multi_choice' && q.recommendedChoiceIds) {
      if (new Set(q.recommendedChoiceIds).size !== q.recommendedChoiceIds.length) {
        ctx.addIssue({ code: 'custom', path: [index, 'recommendedChoiceIds'], message: 'Duplicate recommended choices' });
      }
      if (q.recommendedChoiceIds.some(choiceId => !q.choices.some(c => c.id === choiceId))) {
        ctx.addIssue({ code: 'custom', path: [index, 'recommendedChoiceIds'], message: 'Unknown recommended choice' });
      }
    }
  });
});
export const clarificationAnswersSchema = z.array(z.strictObject({
  questionId: id,
  choiceId: id.optional(),
  choiceIds: z.array(id).min(1).max(10).optional(),
  text: z.string().trim().max(2000).optional(),
})).min(1).max(3);
export type ClarificationQuestion = z.infer<typeof clarificationQuestionSchema>;
export const clarifyToolInputV2Schema = z.strictObject({ schemaVersion: z.literal(2), questions: clarificationQuestionsSchema });
export type ClarificationQuestionAnswer = z.infer<typeof clarificationAnswersSchema>[number];
export const interactionCapabilitiesSchema = z.strictObject({ clarificationVersions: z.array(z.union([z.literal(1), z.literal(2)])).min(1).max(2) });
export type InteractionCapabilities = z.infer<typeof interactionCapabilitiesSchema>;

export function assertClarificationSize(value: unknown): void {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 32 * 1024) throw new Error('Clarification exceeds 32 KiB');
}

export function normalizeQuestionAnswers(questions: ClarificationQuestion[], raw: unknown): { answers: ClarificationQuestionAnswer[]; answer: string } {
  const submitted = clarificationAnswersSchema.parse(raw);
  assertClarificationSize(submitted);
  if (submitted.length !== questions.length || new Set(submitted.map(a => a.questionId)).size !== submitted.length
    || submitted.some(a => !questions.some(q => q.id === a.questionId))) throw new Error('Answer every question exactly once');
  const answers: ClarificationQuestionAnswer[] = questions.map(q => {
    const a = submitted.find(item => item.questionId === q.id)!;
    const text = a.text?.trim() || undefined;
    if (a.choiceId && a.choiceIds) throw new Error(`Conflicting choice fields: ${q.id}`);
    if (q.type === 'text') {
      if (a.choiceId || a.choiceIds) throw new Error(`Unexpected choice: ${q.id}`);
      if (!text) throw new Error(`Answer required: ${q.id}`);
      return { questionId: q.id, text };
    }
    if (q.type === 'single_choice') {
      if (a.choiceIds) throw new Error(`Unexpected multi-choice answer: ${q.id}`);
      if (a.choiceId && !q.choices.some(c => c.id === a.choiceId)) throw new Error(`Unknown choice: ${q.id}`);
      if (!a.choiceId && !text) throw new Error(`Answer required: ${q.id}`);
      return { questionId: q.id, ...(a.choiceId ? { choiceId: a.choiceId } : {}), ...(text ? { text } : {}) };
    }
    if (a.choiceId) throw new Error(`Use choiceIds for multi-choice question: ${q.id}`);
    let normalizedChoiceIds: string[] | undefined;
    if (a.choiceIds) {
      if (new Set(a.choiceIds).size !== a.choiceIds.length) throw new Error(`Duplicate choice IDs: ${q.id}`);
      if (a.choiceIds.some(choiceId => !q.choices.some(c => c.id === choiceId))) throw new Error(`Unknown choice: ${q.id}`);
      const selected = new Set(a.choiceIds);
      normalizedChoiceIds = q.choices.filter(c => selected.has(c.id)).map(c => c.id);
    }
    if (!normalizedChoiceIds?.length && !text) throw new Error(`Answer required: ${q.id}`);
    return {
      questionId: q.id,
      ...(normalizedChoiceIds?.length ? { choiceIds: normalizedChoiceIds } : {}),
      ...(text ? { text } : {}),
    };
  });
  const answer = questions.map((q, index) => {
    const a = answers[index];
    if (!a) throw new Error(`Answer required: ${q.id}`);
    const label = q.type === 'single_choice'
      ? q.choices.find(c => c.id === a.choiceId)?.label
      : q.type === 'multi_choice' && a.choiceIds?.length
        ? a.choiceIds.map(choiceId => q.choices.find(c => c.id === choiceId)?.label).filter(Boolean).join(', ')
        : undefined;
    return `${q.header}: ${q.question}\n${[label, a.text].filter(Boolean).join('\n')}`;
  }).join('\n\n');
  return { answers, answer };
}

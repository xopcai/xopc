import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/clarification-v2.json';
import {
  clarificationChoiceReceipt,
  clarifyToolInputV2Schema,
  normalizeClarificationQuestion,
  normalizeClarificationSubmission,
} from './clarifications.js';

const batch = { ...clarifyToolInputV2Schema.parse(fixture), question: 'Publish content' };
const answers = [{ questionId: 'channel', choiceId: 'blog', text: '  Include diagrams  ' }, { questionId: 'frequency', choiceId: 'weekly' }, { questionId: 'direction', text: 'Engineering notes' }];
describe('multi-question clarification contract', () => {
  it('normalizes by stored IDs and question order, preserving custom text', () => {
    const a = normalizeClarificationSubmission(batch, { schemaVersion: 2, answers });
    const b = normalizeClarificationSubmission(batch, { schemaVersion: 2, answers: [...answers].reverse() });
    expect(a).toEqual(b);
    expect(a.answers?.[0]).toEqual({ questionId: 'channel', choiceId: 'blog', text: 'Include diagrams' });
    expect(a.answer).toContain('Channel: Where should we publish?\nBlog\nInclude diagrams');
  });
  it('rejects partial, duplicate, unknown and legacy submissions', () => {
    for (const invalid of [
      { response: { text: 'Everything' } }, { schemaVersion: 2, answers: answers.slice(1) },
      { schemaVersion: 2, answers: [answers[0], answers[0], answers[2]] },
      { schemaVersion: 2, answers: [answers[0], answers[1], { questionId: 'other', text: 'x' }] },
      { schemaVersion: 2, answers: [answers[0], answers[1], { questionId: 'direction', choiceId: 'blog' }] },
      { schemaVersion: 2, answers: [{ questionId: 'channel', choiceId: 'unknown' }, ...answers.slice(1)] },
    ]) expect(() => normalizeClarificationSubmission(batch, invalid)).toThrow();
  });
  it('enforces catalog bounds, unique question IDs and approval separation', () => {
    expect(() => clarifyToolInputV2Schema.parse({ ...fixture, questions: [...fixture.questions, fixture.questions[0]] })).toThrow();
    expect(() => clarifyToolInputV2Schema.parse({ ...fixture, questions: [fixture.questions[0], fixture.questions[0]] })).toThrow();
    expect(() => normalizeClarificationQuestion({ ...batch, kind: 'approval' })).toThrow();
    expect(() => normalizeClarificationSubmission(batch, { schemaVersion: 2, answers: [...answers.slice(0, 2), { questionId: 'direction', text: 'x'.repeat(2001) }] })).toThrow();
  });

  it('supports multi_choice questions, canonicalizes selected order, and produces multi-choice receipt', () => {
    const choices = [
      { id: 'calendar', label: 'Calendar' },
      { id: 'notes', label: 'Apple Notes' },
      { id: 'github', label: 'GitHub' },
    ];
    const multiBatch = {
      ...clarifyToolInputV2Schema.parse({
        schemaVersion: 2,
        questions: [{
          id: 'sources',
          header: 'Sources',
          question: 'Which sources should we inspect?',
          type: 'multi_choice',
          choices,
          recommendedChoiceIds: ['calendar', 'notes'],
        }],
      }),
      question: 'Sources',
      kind: 'input' as const,
    };

    const normalized = normalizeClarificationSubmission(multiBatch, {
      schemaVersion: 2,
      answers: [{ questionId: 'sources', choiceIds: ['github', 'calendar'] }],
    });
    expect(normalized.answers).toEqual([{ questionId: 'sources', choiceIds: ['calendar', 'github'] }]);
    expect(normalized.answer).toBe('Sources: Which sources should we inspect?\nCalendar, GitHub');
    expect(clarificationChoiceReceipt(multiBatch, normalized)).toEqual({
      question: 'Which sources should we inspect?',
      choiceIds: ['calendar', 'github'],
      choices,
    });

    for (const bad of [
      { schemaVersion: 2, answers: [{ questionId: 'sources', choiceId: 'calendar' }] },
      { schemaVersion: 2, answers: [{ questionId: 'sources', choiceIds: ['calendar', 'calendar'] }] },
      { schemaVersion: 2, answers: [{ questionId: 'sources', choiceIds: ['unknown'] }] },
      { schemaVersion: 2, answers: [{ questionId: 'sources' }] },
    ]) {
      expect(() => normalizeClarificationSubmission(multiBatch, bad)).toThrow();
    }
  });
});

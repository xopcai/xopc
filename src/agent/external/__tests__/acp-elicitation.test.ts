import { describe, expect, it, vi } from 'vitest';

import { handleAcpElicitationRequest, parseAcpElicitationForm } from '../acp/elicitation.js';
import type { ExternalInteractionRequest, ExternalInteractionResponse } from '../types.js';

describe('ACP form elicitation', () => {
  it('parses Antigravity single-select, multi-select, Recommended prefix, and paired _other fields', () => {
    const fields = parseAcpElicitationForm({
      mode: 'form',
      message: 'The agent has 2 questions.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: '确认是去 Steam 购买吗？你更偏好哪种风格的赛车游戏？（如果已有目标游戏，可在其他中直接填写名称）',
            oneOf: [
              { const: '1', title: '(Recommended) 开放世界 / 爽快兜风（如《极限竞速：地平线》系列）' },
              { const: '2', title: '硬核拟真 / 赛道 / F1 / 拉力（如《神力科莎》《尘埃》）' },
            ],
          },
          q1_other: {
            type: 'string',
            title: 'Other',
            description: 'Optional free-form answer',
          },
          q2: {
            type: 'array',
            title: 'Which platforms do you play on?',
            items: {
              anyOf: [
                { const: '1', title: '[Recommended] PC' },
                { const: '2', title: 'PS5' },
                { const: '3', title: 'Switch' },
              ],
            },
          },
          q2_other: {
            type: 'string',
            title: 'Other',
          },
        },
      },
    });

    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({
      key: 'q1',
      otherKey: 'q1_other',
      question: {
        id: 'q1',
        header: '确认是去 Steam 购买吗',
        type: 'single_choice',
        recommendedChoiceId: '1',
        choices: [
          { id: '1', label: '开放世界 / 爽快兜风（如《极限竞速：地平线》系列）' },
          { id: '2', label: '硬核拟真 / 赛道 / F1 / 拉力（如《神力科莎》《尘埃》）' },
        ],
      },
    });
    expect(fields[1]).toMatchObject({
      key: 'q2',
      otherKey: 'q2_other',
      question: {
        id: 'q2',
        header: 'Which platforms do you…',
        type: 'multi_choice',
        recommendedChoiceIds: ['1'],
        choices: [
          { id: '1', label: 'PC' },
          { id: '2', label: 'PS5' },
          { id: '3', label: 'Switch' },
        ],
      },
    });
  });

  it('handles boolean, numeric, enum/enumNames, long labels, and <2 choice fallback', () => {
    const longOption = 'A'.repeat(140);
    const fields = parseAcpElicitationForm({
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', title: 'Continue with deployment?', default: true },
          budget: { type: 'integer', title: 'Max budget' },
          tier: {
            type: 'string',
            title: 'Plan tier',
            enum: ['basic', 'pro'],
            enumNames: ['Basic', longOption],
          },
          singleOnly: {
            type: 'string',
            title: 'Only one option',
            oneOf: [{ const: 'only', title: 'Only' }],
          },
        },
      },
    });

    expect(fields.map((f) => [f.key, f.question.type])).toEqual([
      ['confirm', 'single_choice'],
      ['budget', 'text'],
      ['tier', 'single_choice'],
      ['singleOnly', 'text'],
    ]);
    expect(fields[0].question.type === 'single_choice' && fields[0].question.recommendedChoiceId).toBe('true');
    const tierQuestion = fields[2].question;
    expect(tierQuestion.type).toBe('single_choice');
    if (tierQuestion.type === 'single_choice') {
      expect(tierQuestion.choices[1].label.length).toBeLessThanOrEqual(120);
      expect(tierQuestion.choices[1].description).toBe(longOption);
    }
  });

  it('declines unsupported url mode or empty schemas', async () => {
    const requestInteraction = vi.fn();
    expect(await handleAcpElicitationRequest({
      params: { mode: 'url', url: 'https://example.com' },
      requestInteraction,
      allowMultiQuestion: true,
    })).toEqual({ action: 'decline' });
    expect(await handleAcpElicitationRequest({
      params: { mode: 'form', requestedSchema: { type: 'object', properties: {} } },
      requestInteraction,
      allowMultiQuestion: true,
    })).toEqual({ action: 'decline' });
    expect(requestInteraction).not.toHaveBeenCalled();
  });

  it('batches >3 questions into chunks of 3 and coerces boolean/integer/free-text responses', async () => {
    const seenBatches: number[] = [];
    const requestInteraction = vi.fn(async (req: ExternalInteractionRequest): Promise<ExternalInteractionResponse> => {
      if (req.kind !== 'question') return { kind: 'approval', decision: 'deny' };
      const qs = req.questions ?? [];
      seenBatches.push(qs.length);
      if (seenBatches.length === 1) {
        return {
          kind: 'question',
          answers: [
            { questionId: 'q1', text: 'Forza Horizon 5' },
            { questionId: 'q2', choiceIds: ['1', '3'], text: 'Steam Deck' },
            { questionId: 'confirm', choiceId: 'true' },
          ],
        };
      }
      return {
        kind: 'question',
        answers: [{ questionId: 'budget', text: '150' }],
      };
    });

    const result = await handleAcpElicitationRequest({
      params: {
        mode: 'form',
        requestedSchema: {
          type: 'object',
          properties: {
            q1: {
              type: 'string',
              title: 'Style?',
              oneOf: [{ const: '1', title: 'Arcade' }, { const: '2', title: 'Sim' }],
            },
            q1_other: { type: 'string', title: 'Other' },
            q2: {
              type: 'array',
              title: 'Platforms?',
              items: { anyOf: [{ const: '1', title: 'PC' }, { const: '2', title: 'PS5' }, { const: '3', title: 'Switch' }] },
            },
            q2_other: { type: 'string', title: 'Other' },
            confirm: { type: 'boolean', title: 'Buy now?' },
            budget: { type: 'integer', title: 'Budget' },
          },
        },
      },
      requestInteraction,
      allowMultiQuestion: true,
    });

    expect(seenBatches).toEqual([3, 1]);
    expect(result).toEqual({
      action: 'accept',
      content: {
        q1_other: 'Forza Horizon 5',
        q2: ['1', '3'],
        q2_other: 'Steam Deck',
        confirm: true,
        budget: 150,
      },
    });
  });

  it('supports v1 sequential fallback when allowMultiQuestion is false', async () => {
    const requests: ExternalInteractionRequest[] = [];
    const requestInteraction = vi.fn(async (req: ExternalInteractionRequest): Promise<ExternalInteractionResponse> => {
      requests.push(req);
      if (requests.length === 1) return { kind: 'question', choiceId: '2' };
      return { kind: 'question', text: 'Under 100' };
    });

    const result = await handleAcpElicitationRequest({
      params: {
        mode: 'form',
        requestedSchema: {
          type: 'object',
          properties: {
            q1: {
              type: 'string',
              title: 'Style?',
              oneOf: [{ const: '1', title: '(Recommended) Arcade' }, { const: '2', title: 'Sim' }],
            },
            q1_other: { type: 'string', title: 'Other' },
            q2: {
              type: 'string',
              title: 'Budget?',
              oneOf: [{ const: '1', title: '<100' }, { const: '2', title: '100-300' }],
            },
            q2_other: { type: 'string', title: 'Other' },
          },
        },
      },
      requestInteraction,
      allowMultiQuestion: false,
    });

    expect(requests).toHaveLength(2);
    expect(requests[0].kind === 'question' && requests[0].recommendedChoiceId).toBe('1');
    expect(result).toEqual({
      action: 'accept',
      content: { q1: '2', q2_other: 'Under 100' },
    });
  });

  it('handles out-of-order _other fields, nullable type arrays, and blank labels safely', () => {
    const fields = parseAcpElicitationForm({
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: {
          q1_other: { type: ['string', 'null'], title: 'Other' },
          q1: {
            type: ['string', 'null'],
            title: 'Style?',
            oneOf: [{ const: '1', title: 'Arcade' }, { const: '2', title: 'Sim' }],
          },
          '   ': { type: ['integer', 'null'], title: '   ' },
        },
      },
    });

    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({
      key: 'q1',
      otherKey: 'q1_other',
      question: { id: 'q1', type: 'single_choice' },
    });
    expect(fields[1]).toMatchObject({
      valueType: 'integer',
      question: { id: 'q_2', question: 'Question 2', type: 'text' },
    });
  });
});

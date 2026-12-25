import { describe, it, expect, vi } from 'vitest';
import { createClarifyTool } from '../clarify-tool.js';

describe('clarify tool', () => {
  it('returns unavailable without silently using a recommendation', async () => {
    const tool = createClarifyTool({
      resolveAskUser: () => null,
    });
    const r = await tool.execute('1', {
      questions: [{ id: 'q1', header: 'Choice', question: 'Which one?', type: 'text' }],
    });
    expect(r.details?.answer).toBe('');
    expect((r.content[0] as { text: string }).text).toContain('not available');
  });

  it('calls askUser with v2 questions and returns answer', async () => {
    const ask = vi.fn().mockResolvedValue({ status: 'answered', answer: 'blue' });
    const tool = createClarifyTool({
      resolveAskUser: () => ask,
    });
    const r = await tool.execute('3', {
      questions: [{ id: 'color', header: 'Color', question: 'Which color?', type: 'text' }],
    });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({
      schemaVersion: 2,
      question: 'Color',
      questions: [expect.objectContaining({ id: 'color', header: 'Color', question: 'Which color?', type: 'text' })],
    }));
    expect(r.details?.answer).toBe('blue');
  });

  it('returns a durable waiting result without choosing the recommendation', async () => {
    const ask = vi.fn().mockResolvedValue({ status: 'waiting', waitId: 'wait-1' });
    const tool = createClarifyTool({
      resolveAskUser: () => ask,
    });
    const r = await tool.execute('4', {
      questions: [{
        id: 'opt',
        header: 'Option',
        question: 'Pick one',
        type: 'single_choice',
        choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        recommendedChoiceId: 'a',
      }],
    });
    expect(r.details).toMatchObject({ answer: '', waitId: 'wait-1', status: 'waiting' });
  });

  it('rejects legacy single-question payloads and keeps schema compact', async () => {
    const ask = vi.fn().mockResolvedValue({ status: 'answered', answer: 'a' });
    const tool = createClarifyTool({ resolveAskUser: () => ask });
    await expect(tool.execute('legacy', { question: 'Old format?' })).rejects.toThrow();
    expect(tool.description.length + JSON.stringify(tool.parameters).length).toBeLessThanOrEqual(1_600);
  });
});

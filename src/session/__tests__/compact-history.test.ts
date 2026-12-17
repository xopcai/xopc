import { describe, expect, it } from 'vitest';
import { compactHistory, productDeliveries } from '../compact-history.js';
import { transcriptRowsToClientHistory } from '../client-history.js';

describe('compact history', () => {
  it('retains interrupted reply semantics in the compact projection', () => {
    const [message] = compactHistory([{ role: 'assistant', content: 'Draft', stopReason: 'aborted' }]);
    expect(message?.stopReason).toBe('aborted');
  });
  it('anchors generated media to the first reply that introduced it', () => {
    const id = 'a'.repeat(64);
    const receipt = { name: 'music_generation', result: JSON.stringify({ id, prompt: 'private prompt' }) };
    const compact = compactHistory([
      { id: 'tool', role: 'assistant', turnId: 'first', content: '', toolCalls: [receipt] },
      { id: 'reply', role: 'assistant', turnId: 'first', content: 'Queued' },
      { id: 'update', role: 'assistant', turnId: 'second', content: '', toolCalls: [receipt] },
      { id: 'follow-up', role: 'assistant', turnId: 'second', content: 'Ready' },
    ]);
    expect(compact.filter(message => message.generatedMediaIds).map(message => message.id)).toEqual(['reply']);
    expect(compact.find(message => message.id === 'reply')?.generatedMediaIds).toEqual([id]);
    expect(JSON.stringify(compact)).not.toContain('private prompt');
  });
  it('restores the music anchor from stored receipt details even without a text result', () => {
    const id = 'a'.repeat(64);
    const history = transcriptRowsToClientHistory([
      { role: 'assistant', turnId: 'run', content: [
        { type: 'toolCall', id: 'create', name: 'music_generation', arguments: { action: 'generate' } },
      ] },
      { role: 'toolResult', turnId: 'run', toolCallId: 'create', content: [], details: { id, lyrics: 'private lyrics' } },
      { role: 'assistant', turnId: 'run', content: [{ type: 'text', text: 'Song queued' }] },
    ] as never);
    const compact = compactHistory(history, true);
    expect(compact.find(message => message.content === 'Song queued')?.generatedMediaIds).toEqual([id]);
    expect(JSON.stringify(compact)).not.toContain('private lyrics');
  });
  it('removes private reasoning and tool data without modifying the default response', () => {
    const messages = transcriptRowsToClientHistory([
      { role: 'user', content: 'hello', metadata: { clientMessageId: 'client' } },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' },
        { type: 'text', text: 'Checking '.repeat(100) }, { type: 'toolCall', id: 't', name: 'read', arguments: { secret: 'secret' } }] },
      { role: 'toolResult', toolCallId: 't', content: [{ type: 'text', text: 'output'.repeat(10000) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'final'.repeat(5000) }] },
    ] as never);
    const before = JSON.stringify(messages);
    const compact = compactHistory(messages);
    expect(compact[0].metadata?.clientMessageId).toBe('client');
    expect(compact[1].content.length).toBeLessThanOrEqual(160);
    expect(compact[1].rawContent).toMatchObject([{ presentation: 'narration' }, { type: 'tool_use', id: 't', name: 'read', status: 'done' }]);
    expect(compact[2].content).toBe('final'.repeat(5000));
    expect(JSON.stringify(compact)).not.toMatch(/private|secret|toolCalls|output/);
    expect(JSON.stringify(messages)).toBe(before);
  });
  it('keeps only Personal reply text and still attaches generated media to the actual reply', () => {
    const id = 'a'.repeat(64);
    const label = '<think>private text</think>\nActual answer with `<think>` as an example';
    const compact = compactHistory([
      { role: 'user', content: '<think>I wrote these tags</think>' },
      { id: 'tool', role: 'assistant', turnId: 'run', content: 'Interim narration',
        toolCalls: [{ name: 'music_generation', result: JSON.stringify({ id }) }] },
      { id: 'reply', role: 'assistant', turnId: 'run', content: `ignored intermediate ${label}`, rawContent: [
        { type: 'thinking', thinking: 'structured reasoning' },
        { type: 'text', text: 'intermediate narration', presentation: 'narration' },
        { type: 'text', text: 'intermediate draft', presentation: 'pending' },
        { type: 'text', text: label, presentation: 'answer' },
      ] },
      { id: 'aborted', role: 'assistant', turnId: 'run', content: '<analysis>unfinished reasoning' },
    ], true);
    expect(compact.map(message => message.content)).toEqual([
      '<think>I wrote these tags</think>', '', 'Actual answer with `<think>` as an example',
    ]);
    expect(compact.find(message => message.id === 'reply')).toMatchObject({ generatedMediaIds: [id],
      rawContent: [{ type: 'text', text: 'Actual answer with `<think>` as an example', presentation: 'answer' }] });
    expect(JSON.stringify(compact)).not.toMatch(/private text|structured reasoning|intermediate|unfinished reasoning/);
  });
  it('keeps outcomes, media, reviews and typed deliveries', () => {
    const delivery = { version: 2, operation: 'created', primary: { kind: 'note', id: 'n', title: 'Note', capabilities: ['open'] } };
    const result = compactHistory([{ role: 'assistant', content: '',
      rawContent: [{ type: 'review', summary: 'done' }, { type: 'audio', uri: 'media://voice' }],
      toolCalls: [{ name: 'create', result: 'large', details: { delivery, secret: 'hidden' } }],
    }]);
    expect(result[0].deliveries).toEqual([delivery]);
    expect(result[0].rawContent).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain('hidden');
    expect(productDeliveries(null)).toEqual([]);
  });
  it('omits read-only search table deliveries from compact history and stream extraction', () => {
    const searchTable = {
      version: 2,
      operation: 'opened',
      presentation: {
        kind: 'table',
        query: 'browser',
        truncated: false,
        items: [{ kind: 'session', id: 'conv-1', title: 'Browser E2E', capabilities: ['open'] }],
      },
    };
    expect(productDeliveries({ details: { delivery: searchTable } })).toEqual([]);
    const result = compactHistory([{
      role: 'assistant',
      content: 'Found it.',
      toolCalls: [{ id: 's1', name: 'product_search', result: 'ok', details: { delivery: searchTable } }],
    }]);
    expect(result[0]?.deliveries).toEqual([]);
  });
  it('keeps a failed action without exposing its arguments or raw error', () => {
    const result = compactHistory([{ id: 'm', role: 'assistant', content: '',
      toolCalls: [{ id: 't', name: 'read_file', args: { path: '/private' }, isError: true, result: 'secret failure' }] }]);
    expect(result[0].rawContent).toEqual([{ type: 'tool_use', id: 't', name: 'read_file', status: 'error' }]);
    expect(JSON.stringify(result)).not.toMatch(/private|secret/);
  });
});

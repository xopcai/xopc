import Ajv from 'ajv';

import { describe, expect, it } from 'vitest';

import { createTaskResultTool } from '../task-result-tool.js';
import { withTaskEvidenceIdentity } from '../task-evidence.js';
import { bindResearchSources } from '../../../tasks/task-research-result.js';

describe('Task source identity', () => {
  it('exposes the host protocol ID while auto-collecting or range-binding read metadata', async () => {
    const tool = {
      name: 'exec_command', label: 'Run', description: '', parameters: {} as never,
      execute: async () => ({ content: [{ type: 'text' as const, text: 'Fixture files verified\nEXIT=0' }], details: { id: 'command-run-id', status: 'success' } }),
    };
    const result = await withTaskEvidenceIdentity(tool).execute('call_00_actual', {});
    expect(result.details.id).toBe('command-run-id');
    expect(result.content).toContainEqual({ type: 'text', text: 'Task source toolCallId: call_00_actual' });

    const records = [{ toolCallId: 'call_00_actual', toolName: 'exec_command', body: 'Fixture files verified\nEXIT=0', observedAt: 1 }];
    const autoCollected = bindResearchSources({ sources: [], claims: [] }, records);
    expect(autoCollected).toHaveLength(1);
    expect(autoCollected[0]).toMatchObject({ toolCallId: 'call_00_actual', toolName: 'exec_command', excerpt: 'Fixture files verified\nEXIT=0' });

    const ranged = bindResearchSources(
      { sources: [{ id: 'ranged', toolCallId: 'call_00_actual', excerptRange: { start: 0, end: 29 } }], claims: [] },
      records,
    );
    expect(ranged[0].excerpt).toBe('Fixture files verified\nEXIT=0');
    const source = bindResearchSources(
      { sources: [{ id: 'run', toolCallId: 'call_00_actual', excerpt: 'Fixture files verified\nEXIT=0' }], claims: [] },
      records,
    );
    expect(source[0].toolCallId).toBe('call_00_actual');
  });

  it.each(['publish_artifacts', 'image_generation'])('exposes exact %s artifact IDs so final selection never requires guessing filenames', async name => {
    const tool = {
      name, label: 'Publish', description: '', parameters: {} as never,
      execute: async () => ({
        content: [{ type: 'text' as const, text: '1 artifact published: report.md' }],
        details: { artifacts: [{ artifactId: 'opaque-id', title: 'report.md', availability: 'available' }] },
      }),
    };
    const result = await withTaskEvidenceIdentity(tool).execute('actual-call', {});
    expect(JSON.stringify(result.content)).toContain('opaque-id');
    expect(JSON.stringify(result.content)).toContain('report.md');
  });

  it('binds visual inspection toolCallIds cleanly without bloating context with range hints', async () => {
    const tool = {
      name: 'image', label: 'Inspect', description: '', parameters: {} as never,
      execute: async () => ({ content: [{ type: 'text' as const, text: 'The kitten is centered and fully visible.' }], details: {} }),
    };
    const result = await withTaskEvidenceIdentity(tool).execute('vision-call', {});
    expect(result.content).toContainEqual({ type: 'text', text: 'Task source toolCallId: vision-call' });
    expect(bindResearchSources(
      { sources: [{ id: 'vision', toolCallId: 'vision-call', excerpt: 'The kitten is centered and fully visible.' }], claims: [] },
      [{ toolCallId: 'vision-call', toolName: 'image', body: 'The kitten is centered and fully visible.', observedAt: 1 }],
    )[0].excerpt).toBe('The kitten is centered and fully visible.');
  });

  it('accepts both lightweight zero-ledger submissions and explicit source-claim ledgers', () => {
    const validate = new Ajv({ strict: false }).compile(createTaskResultTool(() => undefined).parameters);
    expect(validate({ finalText: 'Concise answer' })).toBe(true);
    expect(validate({ finalArtifactIds: ['art-1'] })).toBe(true);
    const valid = { sources: [{ id: 's', excerpt: 'Observed fact' }], claims: [{ id: 'c', statement: 'Fact', kind: 'fact', sourceIds: ['s'] }] };
    expect(validate(valid)).toBe(true);
    expect(validate({ ...valid, sources: [{ id: 's', toolCallId: 'actual', excerptRange: { start: 0, end: 20 } }] })).toBe(true);
    expect(validate({ ...valid, sources: [{ id: 's', excerptRange: { start: 0, end: 20 } }] })).toBe(false);
    expect(validate({ ...valid, sources: [{ id: 's', excerpt: 'quote', toolCallId: 'actual', excerptRange: { start: 0, end: 20 } }] })).toBe(false);
    expect(validate({ ...valid, claims: [{ ...valid.claims[0], note: 'Reviewer note cannot be resubmitted' }] })).toBe(false);
    expect(validate({ ...valid, sources: [{ ...valid.sources[0], support: 'supported' }] })).toBe(false);
  });

  it('leaves non-evidence tools unchanged', () => {
    const tool = { name: 'delegate_task' };
    expect(withTaskEvidenceIdentity(tool as never)).toBe(tool);
  });

  it('does not advertise collaboration listings or evidence replays as new source reads', async () => {
    const content = [{ type: 'text' as const, text: '{"toolCallId":"original-read","text":"Observed fact"}' }];
    const tool = {
      name: 'task_collaboration', label: 'Task', parameters: {} as never, description: '',
      execute: async () => ({ content, details: {} }),
    };
    expect((await withTaskEvidenceIdentity(tool).execute('replay-call', {})).content).toEqual(content);
    const sourceTool = { ...tool, execute: async () => ({ content, details: { taskSourceRead: { taskId: 'task' } } }) };
    expect(JSON.stringify((await withTaskEvidenceIdentity(sourceTool).execute('source-call', {})).content)).toContain('Task source toolCallId: source-call');
  });

  it('tags completed managed jobs with source toolCallId without noisy excerptRanges', async () => {
    const tool = {
      name: 'managed_job', label: 'Job', parameters: {} as never, description: '',
      execute: async () => ({
        content: [{ type: 'text' as const, text: 'Fixture files verified' }],
        details: { status: 'success', exitCode: 0 },
      }),
    };
    const result = await withTaskEvidenceIdentity(tool).execute('job-success', { action: 'wait' });
    expect(result.content).toContainEqual({ type: 'text', text: 'Task source toolCallId: job-success' });
    expect(JSON.stringify(result.content)).not.toContain('excerptRanges');
  });
});

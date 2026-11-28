import { beforeEach, describe, expect, it, vi } from 'vitest';

const { complete, getApiKey } = vi.hoisted(() => ({ complete: vi.fn(), getApiKey: vi.fn() }));
vi.mock('../../providers/model-call.js', () => ({ completeWithResolvedCredentials: complete }));
vi.mock('../../providers/index.js', () => ({ getApiKey, resolveModel: (ref: string) => ({ id: ref, provider: ref.split('/')[0] }) }));
vi.mock('../../config/schema.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../config/schema.js')>(),
  getAgentDefaultChatModelConfig: () => ({ primary: 'primary', fallbacks: ['backup'] }),
}));
import { completeTaskModelCall } from '../task-model-call.js';
import { DeterministicTaskContractPlanner } from '../task-contract-planner.js';
import { resolveAvailableTaskModels } from '../../agent/models/turn-candidates.js';

const success = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' });
const outage = { role: 'assistant', content: [], stopReason: 'error', errorMessage: '502 provider_error' };
const call = (signal?: AbortSignal) => completeTaskModelCall({ primary: 'primary', fallbacks: ['backup'] },
  { messages: [] }, { signal }, { operation: 'task.research_review' });

describe('task background model recovery', () => {
  beforeEach(() => { complete.mockReset(); });
  it('uses the configured backup after a returned 502 and preserves the caller deadline', async () => {
    const signal = AbortSignal.timeout(1000);
    complete.mockResolvedValueOnce(outage).mockResolvedValueOnce(success());
    await expect(call(signal)).resolves.toMatchObject({ stopReason: 'stop' });
    expect(complete.mock.calls.map(args => args[0].id)).toEqual(['primary', 'backup']);
    expect(complete.mock.calls.every(args => args[2].signal === signal)).toBe(true);
  });
  it('does not switch models for authentication, quota or cancelled requests', async () => {
    for (const message of ['401 Unauthorized', '502 insufficient_quota']) {
      complete.mockReset().mockRejectedValue(new Error(message));
      await expect(call()).rejects.toThrow(message);
      expect(complete).toHaveBeenCalledTimes(1);
    }
    complete.mockReset();
    await expect(call(AbortSignal.abort())).rejects.toThrow();
    expect(complete).not.toHaveBeenCalled();
  });
  it('uses a configured backup when the primary has no configured API key', async () => {
    complete.mockRejectedValueOnce(new Error('No API key for provider: primary')).mockResolvedValueOnce(success());
    await expect(call()).resolves.toMatchObject({ stopReason: 'stop' });
    expect(complete.mock.calls.map(args => args[0].id)).toEqual(['primary', 'backup']);
  });
  it('preflights credentials and returns only usable models in the configured order', async () => {
    getApiKey.mockReset().mockImplementation(async provider => provider === 'backup' ? 'fixture-key' : undefined);
    await expect(resolveAvailableTaskModels(['primary/default', 'backup/model1', 'backup/model2'], 'primary/default'))
      .resolves.toMatchObject([{ ref: 'backup/model1' }, { ref: 'backup/model2' }]);
    expect(getApiKey.mock.calls.flat()).toEqual(['primary', 'backup']);
    await expect(resolveAvailableTaskModels(['primary/default'], 'primary/default'))
      .rejects.toMatchObject({ code: 'provider_setup_required', provider: 'primary' });
  });
  it('stops after the configured bounded chain fails', async () => {
    complete.mockResolvedValue(outage);
    await expect(call()).rejects.toThrow('502');
    expect(complete).toHaveBeenCalledTimes(2);
  });
  it('bounds rate-limit recovery to the configured chain and keeps its original deadline', async () => {
    const signal = AbortSignal.timeout(1000);
    complete.mockRejectedValue(new Error('429 rate limit exceeded'));
    await expect(call(signal)).rejects.toThrow('429');
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls.every(args => args[2].signal === signal)).toBe(true);
  });
  it('plans contracts deterministically without invoking background LLM calls', async () => {
    const contract = await new DeterministicTaskContractPlanner().plan({
      objective: '生成 report.md 汇总表',
      taskContext: 'Read sales.csv, run reproduce.mjs, and search https://example.com for official rates',
    });
    expect(contract.capabilityPlanning).toBe('complete');
    expect(contract.acceptanceCriteria[0]).toBe('已交付：生成 report.md 汇总表');
    expect(contract.requiredCapabilities).toEqual(expect.arrayContaining(['read_input', 'execute_code', 'publish_files', 'web_research']));
    expect(complete).not.toHaveBeenCalled();
  });

  it('marks capability planning unavailable when task context exceeds the deterministic budget', async () => {
    const planned = await new DeterministicTaskContractPlanner().plan({
      objective: 'Deliver summary',
      taskContext: 'x'.repeat(96_001),
    });
    expect(planned.capabilityPlanning).toBe('unavailable');
    expect(complete).not.toHaveBeenCalled();
  });
});

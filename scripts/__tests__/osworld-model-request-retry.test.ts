import { describe, expect, it, vi } from 'vitest';

import { CloudDecisionError, cloudDecisionError, retryCloudDecision } from '../osworld/model-request-retry.mjs';

describe('OSWorld Cloud decision recovery', () => {
  it('uses HTTP status and a bounded server-specified delay, without retaining prose', () => {
    const error = cloudDecisionError({ errorMessage: 'temporary upstream failure with diagnostic text' },
      { status: 503, headers: new Headers({ 'retry-after': '2' }) });
    expect(error.message).toBe('OSWORLD_MODEL_HTTP_503');
    expect(error.retryDelayMs).toBe(2000);
    expect(cloudDecisionError({}, { status: 429, headers: new Headers({ 'retry-after': '120' }) }).retryDelayMs).toBeUndefined();
    expect(cloudDecisionError({}, { status: 503, headers: new Headers({ 'x-should-retry': 'false' }) }).retryDelayMs).toBeUndefined();
  });

  it('distinguishes failed streams from permission and credit failures', () => {
    expect(cloudDecisionError({ errorMessage: 'Stream ended without finish_reason' }).message).toBe('OSWORLD_MODEL_STREAM_TRUNCATED');
    expect(cloudDecisionError({ rawStopReason: 'network_error' }).retryDelayMs).toBeDefined();
    for (const reply of [
      { rawStopReason: 'content_filter', errorMessage: 'network failure' },
      { errorMessage: '429 insufficient_quota' },
      { errorMessage: '401 invalid_api_key' },
      { errorMessage: 'Unidentified failure' },
    ]) expect(cloudDecisionError(reply).retryDelayMs).toBeUndefined();
  });

  it('surfaces the recovered proposal after exactly one additional request', async () => {
    const proposal = { kind: 'action', action: { kind: 'click', point: { x: 20, y: 40 }, button: 'left', count: 1 } };
    const predict = vi.fn().mockRejectedValueOnce(new CloudDecisionError('OSWORLD_MODEL_HTTP_503', 0)).mockResolvedValueOnce(proposal);
    const report = vi.fn();
    await expect(retryCloudDecision(predict, new AbortController().signal, report)).resolves.toBe(proposal);
    expect(predict).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledExactlyOnceWith('OSWORLD_MODEL_HTTP_503');
  });

  it('stops after one retry and honors cancellation during the wait', async () => {
    const error = new CloudDecisionError('OSWORLD_MODEL_TRANSPORT_FAILED', 0);
    const predict = vi.fn().mockRejectedValue(error);
    await expect(retryCloudDecision(predict, new AbortController().signal, () => {})).rejects.toBe(error);
    expect(predict).toHaveBeenCalledTimes(2);

    const controller = new AbortController();
    const pending = vi.fn().mockRejectedValue(new CloudDecisionError('OSWORLD_MODEL_HTTP_429', 5000));
    const report = vi.fn();
    const result = retryCloudDecision(pending, controller.signal, report);
    controller.abort();
    await expect(result).rejects.toThrow();
    expect(pending).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });
});

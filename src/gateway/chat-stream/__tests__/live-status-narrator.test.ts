import { describe, expect, it, vi } from 'vitest';

import {
  parseNarratedLiveStatus,
  runLiveStatusNarrator,
  type NarratedLiveStatus,
} from '../live-status-narrator.js';
import type { LiveStatusNarrationSnapshot } from '../live-status-projector.js';

describe('parseNarratedLiveStatus', () => {
  it('accepts clean Chinese and English JSON payloads (with or without code fences)', () => {
    expect(
      parseNarratedLiveStatus(
        '```json\n{"status":"正在分析移动端状态流转。","ambient":"正在分析移动端架构","phase":"analyzing"}\n```',
        'zh',
      ),
    ).toEqual({
      text: '正在分析移动端状态流转',
      ambientText: '正在分析移动端架构',
      phase: 'analyzing',
    });

    expect(
      parseNarratedLiveStatus(
        '{"status":"Tracing mobile status pipeline","ambient":"Analyzing the pipeline","phase":"analyzing"}',
        'en',
      ),
    ).toEqual({
      text: 'Tracing mobile status pipeline',
      ambientText: 'Analyzing the pipeline',
      phase: 'analyzing',
    });
  });

  it('rejects sensitive strings, file paths, or language-mismatched outputs', () => {
    expect(
      parseNarratedLiveStatus('{"status":"正在读取 /Users/a/.env 秘钥","ambient":"正在读取","phase":"reading"}', 'zh'),
    ).toBeNull();
    expect(
      parseNarratedLiveStatus('{"status":"Analyzing codebase","ambient":"Analyzing","phase":"analyzing"}', 'zh'),
    ).toBeNull();
    expect(
      parseNarratedLiveStatus('{"status":"正在读取 sk-1234567890abcdef","ambient":"正在处理","phase":"reading"}', 'zh'),
    ).toBeNull();
  });
});

describe('runLiveStatusNarrator', () => {
  it('emits refined status after initial delay and repeats only when signalRevision advances', async () => {
    const controller = new AbortController();
    const emitted: NarratedLiveStatus[] = [];
    let revision = 0;

    const generate = vi.fn(async (snap: LiveStatusNarrationSnapshot): Promise<NarratedLiveStatus | null> => {
      if (snap.signalRevision === 0) {
        return { text: '正在定位移动端状态缺失根因', ambientText: '正在排查原因', phase: 'analyzing' };
      }
      return { text: '正在梳理三端防抖优化方案', ambientText: '正在整理方案', phase: 'analyzing' };
    });

    const task = runLiveStatusNarrator({
      conversationId: 'c1',
      runId: 'r1',
      agentId: 'main',
      signal: controller.signal,
      isActive: () => true,
      getSnapshot: () => ({
        locale: 'zh',
        userText: '为什么只看到 thinking',
        recentThinking: 'Checking dwell lock',
        recentTools: [],
        currentText: '正在定位问题原因',
        currentAmbientText: '正在排查问题原因',
        signalRevision: revision,
      }),
      emit: (item) => emitted.push(item),
      resolveModelRef: () => 'test/fast',
      generate,
      initialDelayMs: 15,
      repeatIntervalMs: 25,
      callTimeoutMs: 200,
      maxCalls: 3,
    });

    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.text).toBe('正在定位移动端状态缺失根因');

    // No revision bump -> should not call again
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(generate).toHaveBeenCalledTimes(1);

    // Bump revision -> triggers second narration
    revision = 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.abort();
    await task;

    expect(generate).toHaveBeenCalledTimes(2);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.text).toBe('正在梳理三端防抖优化方案');
  });

  it('aborts silently before calling the model if first answer text arrives quickly', async () => {
    const controller = new AbortController();
    const generate = vi.fn();
    const task = runLiveStatusNarrator({
      conversationId: 'c1',
      runId: 'r1',
      agentId: 'main',
      signal: controller.signal,
      isActive: () => true,
      getSnapshot: () => ({
        locale: 'zh',
        userText: '你好',
        recentThinking: '',
        recentTools: [],
        currentText: '正在理解你的问题',
        currentAmbientText: '正在理解你的问题',
        signalRevision: 0,
      }),
      emit: () => {},
      resolveModelRef: () => 'test/fast',
      generate,
      initialDelayMs: 80,
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    controller.abort();
    await task;
    expect(generate).not.toHaveBeenCalled();
  });
});

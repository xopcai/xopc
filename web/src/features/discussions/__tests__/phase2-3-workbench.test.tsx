// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  askDiscussionLiveCopilot: vi.fn(),
}));

vi.mock('../discussion-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../discussion-api')>();
  return {
    ...actual,
    askDiscussionLiveCopilot: apiMocks.askDiscussionLiveCopilot,
  };
});

import { DiscussionAudioPlayer } from '../discussion-audio-player';
import { useLiveCaptureStore } from '../live-capture-store';
import { encodeLiveAudioBinaryFrame } from '../live-stream-client';
import { NetworkTierPill } from '../network-tier-pill';
import { RecordingWorkbench } from '../recording-workbench';

describe('Phase 2 & 3 live streaming, workbench & waveform playback', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    useLiveCaptureStore.getState().resetLive();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useLiveCaptureStore.getState().resetLive();
  });

  it('encodes binary PCM16 frames matching the backend gateway protocol', () => {
    const pcm = new Int16Array([0, 16_384, -16_384, 32_767]);
    const buf = encodeLiveAudioBinaryFrame('mic', 42_500.25, pcm);
    expect(buf.byteLength).toBe(10 + pcm.byteLength);
    const view = new DataView(buf);
    expect(view.getUint8(0)).toBe(1); // mic
    expect(view.getUint8(1)).toBe(1); // pcm_s16le
    expect(view.getFloat64(2, true)).toBeCloseTo(42_500.25, 3);
    expect(view.getInt16(10, true)).toBe(0);
    expect(view.getInt16(12, true)).toBe(16_384);
    expect(view.getInt16(14, true)).toBe(-16_384);
  });

  it('manages live capture store waveform cap, per-track interims, rolling chapters & final segments', () => {
    const store = useLiveCaptureStore.getState();
    for (let i = 0; i < 45; i += 1) {
      store.pushWaveformLevel(0.2);
    }
    expect(useLiveCaptureStore.getState().waveformHistory).toHaveLength(36);

    store.upsertInterim({
      utteranceId: 'u1',
      track: 'mic',
      speakerLabel: '我',
      startedAtMs: 1_000,
      text: '正在说...',
    });
    expect(useLiveCaptureStore.getState().interimByTrack.mic?.text).toBe('正在说...');

    store.clearInterimForTrack('mic');
    expect(useLiveCaptureStore.getState().interimByTrack.mic).toBeUndefined();

    store.addRollingChapter({
      chapterIndex: 0,
      startedAtMs: 0,
      endedAtMs: 300_000,
      title: '架构评审',
      summary: '确定了分阶段交付方案。',
      keyPoints: ['阶段一优先解卡死'],
      candidateActions: [],
      createdAt: Date.now(),
    });
    expect(useLiveCaptureStore.getState().rollingChapters).toHaveLength(1);
  });

  it('renders NetworkTierPill across all 4 network tiers', async () => {
    const tiers = [
      { tier: 'tier1_streaming' as const, expected: '实时流式转写中' },
      { tier: 'tier2_degraded' as const, expected: '分段实时转写' },
      { tier: 'tier3_offline' as const, expected: '离线安全录制' },
      { tier: 'recovering' as const, expected: '网络恢复' },
    ];
    for (const item of tiers) {
      await act(async () => {
        root.render(<NetworkTierPill tier={item.tier} zh />);
      });
      expect(container.textContent).toContain(item.expected);
    }
  });

  it('renders RecordingWorkbench with quote insertion, rolling chapters, and Live Ask AI', async () => {
    const onInsertQuote = vi.fn();
    apiMocks.askDiscussionLiveCopilot.mockResolvedValue({
      answer: '已确认下周二联调。',
      evidenceSegmentIds: [0],
      modelRef: 'test/model',
    });

    useLiveCaptureStore.getState().syncSnapshot({
      active: true,
      discussionId: 'disc-1',
      noteId: 'note-1',
      phase: 'recording',
      elapsedMs: 125_000,
      networkTier: 'tier1_streaming',
      segments: [
        {
          discussionId: 'disc-1',
          sequence: 0,
          audioSha256: 'sha-0',
          startedAtMs: 10_000,
          endedAtMs: 15_000,
          status: 'confirmed',
          track: 'system',
          speakerLabel: '远端参会人',
          rawText: '我们下周二开始联调。',
          displayText: '我们下周二开始联调。',
          revision: 1,
          correctedByUser: false,
          attemptCount: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      rollingChapters: [
        {
          chapterIndex: 0,
          startedAtMs: 0,
          endedAtMs: 120_000,
          title: '排期对齐',
          summary: '明确下周二启动前后端联调。',
          keyPoints: ['联调时间下周二'],
          candidateActions: [{ title: '准备测试环境', owner: '后端' }],
          createdAt: 1,
        },
      ],
    });
    useLiveCaptureStore.getState().upsertInterim({
      utteranceId: 'u-live',
      track: 'mic',
      speakerLabel: '我',
      startedAtMs: 120_000,
      text: '好的没问题',
    });

    await act(async () => {
      root.render(
        <RecordingWorkbench
          zh
          noteTitle={<h1>周会记录</h1>}
          personalNotes={<textarea defaultValue="手动要点" />}
          onInsertQuote={onInsertQuote}
        />,
      );
    });

    expect(container.textContent).toContain('周会记录');
    expect(container.textContent).toContain('我们下周二开始联调。');
    expect(container.textContent).toContain('好的没问题');

    // Click "引用到笔记"
    const quoteBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('引用到笔记'),
    );
    expect(quoteBtn).toBeDefined();
    await act(async () => {
      quoteBtn!.click();
    });
    expect(onInsertQuote).toHaveBeenCalledWith(expect.stringContaining('我们下周二开始联调。'));

    // Switch to Rolling Chapters tab
    const chaptersTab = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('滚动要点'),
    );
    await act(async () => {
      chaptersTab!.click();
    });
    expect(container.textContent).toContain('排期对齐');
    expect(container.textContent).toContain('准备测试环境');

    // Switch to Ask AI tab and ask a question
    const askTab = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('问 AI'),
    );
    await act(async () => {
      askTab!.click();
    });
    const quickPromptBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('刚才 5 分钟说了什么'),
    );
    expect(quickPromptBtn).toBeDefined();
    await act(async () => {
      quickPromptBtn!.click();
    });
    expect(apiMocks.askDiscussionLiveCopilot).toHaveBeenCalledWith('disc-1', expect.any(String));
    expect(container.textContent).toContain('已确认下周二联调。');
  });

  it('renders waveform peaks and skips silence intervals in DiscussionAudioPlayer', async () => {
    const audioRef = createRef<HTMLAudioElement>();
    const onToggleSkipSilence = vi.fn();
    const onTimeUpdate = vi.fn();
    const peaks = Array.from({ length: 128 }, (_, i) => (i % 2 === 0 ? 0.8 : 0.2));

    await act(async () => {
      root.render(
        <DiscussionAudioPlayer
          audioRef={audioRef}
          audioSourceKey="a1"
          src="/api/audio/a1"
          zh
          positionMs={0}
          durationMs={60_000}
          segments={[]}
          waveformPeaks={peaks}
          silenceRanges={[[10_000, 15_000]]}
          skipSilence
          onToggleSkipSilence={onToggleSkipSilence}
          continuousMode
          onToggleContinuousMode={vi.fn()}
          autoFollow
          onToggleAutoFollow={vi.fn()}
          onUserScrub={vi.fn()}
          onDurationChange={vi.fn()}
          onTimeUpdate={onTimeUpdate}
          onLoadedMetadata={vi.fn()}
          onError={vi.fn()}
        />,
      );
    });

    const skipBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('跳过静音'),
    );
    expect(skipBtn).toBeDefined();
    expect(skipBtn!.getAttribute('aria-pressed')).toBe('true');

    // Simulate playback entering silence range [10s, 15s]
    const audioEl = audioRef.current!;
    expect(audioEl).not.toBeNull();
    Object.defineProperty(audioEl, 'paused', { value: false, configurable: true });
    audioEl.currentTime = 11;
    await act(async () => {
      audioEl.dispatchEvent(new Event('timeupdate'));
    });
    // Should jump past silence end (~14.85s)
    expect(audioEl.currentTime).toBeGreaterThanOrEqual(14.8);
    expect(onTimeUpdate).toHaveBeenCalled();
  });
});

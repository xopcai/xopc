// @vitest-environment jsdom

import { SEEDANCE_VIDEO_MODEL_REF, type VideoGenerationJob, type VideoGenerationSession } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { isVideoDraftConfirmation, useChatVideoGeneration } from '../chat-video-generation';

const cache = vi.hoisted(() => ({
  data: undefined as VideoGenerationSession | undefined,
  mutate: vi.fn(),
}));
vi.mock('swr', () => ({ default: () => cache }));

it('requires an explicit confirmation message before submitting a draft', () => {
  expect(isVideoDraftConfirmation(' 就按这个生成。 ')).toBe(true);
  expect(isVideoDraftConfirmation('Confirm video generation!')).toBe(true);
  expect(isVideoDraftConfirmation('可以')).toBe(false);
  expect(isVideoDraftConfirmation('就按这个生成，改成竖屏')).toBe(false);
  expect(isVideoDraftConfirmation('不要确认生成视频')).toBe(false);
});

it('starts polling when the first job appears and stops when it completes', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const root = createRoot(document.createElement('div'));
  const job: VideoGenerationJob = {
    id: 'job', transcriptId: 'transcript', modelRef: SEEDANCE_VIDEO_MODEL_REF,
    prompt: 'A boat', duration: 4, ratio: '16:9', resolution: '480P',
    state: 'queued', imageName: null, error: null, createdAt: 1,
  };
  function Harness({ jobs }: { jobs: VideoGenerationJob[] }) {
    cache.data = { transcriptId: 'transcript', modelRef: SEEDANCE_VIDEO_MODEL_REF, configured: true, defaults: { duration: 5, resolution: '720P' }, jobs };
    useChatVideoGeneration('conversation', 'en', []);
    return null;
  }
  try {
    act(() => root.render(<Harness jobs={[]} />));
    act(() => vi.advanceTimersByTime(3_000));
    expect(cache.mutate).not.toHaveBeenCalled();
    act(() => root.render(<Harness jobs={[job]} />));
    act(() => vi.advanceTimersByTime(3_000));
    expect(cache.mutate).toHaveBeenCalledTimes(1);
    act(() => root.render(<Harness jobs={[{ ...job, state: 'completed' }]} />));
    act(() => vi.advanceTimersByTime(3_000));
    expect(cache.mutate).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reserves video preview frame dimensions before metadata loads and caches adaptive ratios across remounts', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const baseJob: VideoGenerationJob = {
    id: 'video-1', transcriptId: 'transcript', modelRef: SEEDANCE_VIDEO_MODEL_REF,
    prompt: 'Two geese', summary: 'Geese swimming', duration: 5, ratio: '16:9', resolution: '720P',
    state: 'completed', imageName: null, error: null, createdAt: 1,
  };
  function Harness({ job }: { job: VideoGenerationJob }) {
    cache.data = {
      transcriptId: 'transcript', modelRef: SEEDANCE_VIDEO_MODEL_REF, configured: true,
      defaults: { duration: 5, resolution: '720P' }, jobs: [job],
    };
    const { timelineEntries } = useChatVideoGeneration('conversation', 'en', []);
    return <>{timelineEntries.map(entry => <div key={entry.id}>{entry.content}</div>)}</>;
  }
  try {
    act(() => root.render(<Harness job={baseJob} />));
    const trigger16x9 = host.querySelector<HTMLButtonElement>('button[aria-label="Preview Geese swimming"]');
    expect(parseFloat(trigger16x9?.style.aspectRatio ?? '')).toBeCloseTo(16 / 9, 4);
    expect(trigger16x9?.style.width).toBe('19.556rem');

    act(() => root.render(<Harness job={{ ...baseJob, id: 'video-2', ratio: '9:16' }} />));
    const trigger9x16 = host.querySelector<HTMLButtonElement>('button[aria-label="Preview Geese swimming"]');
    expect(parseFloat(trigger9x16?.style.aspectRatio ?? '')).toBeCloseTo(9 / 16, 4);
    expect(trigger9x16?.style.width).toBe('6.188rem');

    const adaptiveJob: VideoGenerationJob = { ...baseJob, id: 'video-3', ratio: 'adaptive' };
    act(() => root.render(<Harness job={adaptiveJob} />));
    const video = host.querySelector('video')!;
    Object.defineProperties(video, { videoWidth: { value: 720 }, videoHeight: { value: 960 } });
    act(() => { video.dispatchEvent(new Event('loadedmetadata')); });
    expect(parseFloat(host.querySelector<HTMLButtonElement>('button[aria-label="Preview Geese swimming"]')?.style.aspectRatio ?? '')).toBeCloseTo(0.75, 4);

    // Simulating a Virtuoso unmount/remount retains the cached aspect ratio before metadata reloads.
    act(() => root.render(null));
    act(() => root.render(<Harness job={adaptiveJob} />));
    expect(parseFloat(host.querySelector<HTMLButtonElement>('button[aria-label="Preview Geese swimming"]')?.style.aspectRatio ?? '')).toBeCloseTo(0.75, 4);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

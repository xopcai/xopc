import { create } from 'zustand';

import type { DiscussionAudioCaptureMode } from './audio-capture-mixer';
import type { DiscussionRollingChapter } from './discussion-api';
import type { DiscussionTranscriptSegment } from './discussion-types';
import type { LiveInterimUtterance, LiveNetworkTier } from './live-stream-client';
import type { DiscussionRecorderPhase } from './use-discussion-recorder';

export interface LiveCaptureControls {
  pause: () => void;
  resume: () => void;
  stop: () => void;
  mark: () => void;
  selectAudioMode: (mode: DiscussionAudioCaptureMode) => void;
}

export interface LiveCaptureStoreState {
  active: boolean;
  discussionId: string | null;
  noteId: string | null;
  phase: DiscussionRecorderPhase;
  elapsedMs: number;
  audioMode: DiscussionAudioCaptureMode;
  networkTier: LiveNetworkTier;
  waveformHistory: number[];
  interimByTrack: Record<string, LiveInterimUtterance>;
  rollingChapters: DiscussionRollingChapter[];
  segments: DiscussionTranscriptSegment[];
  liveText: string;
  pendingSegments: number;
  controls: LiveCaptureControls | null;

  syncSnapshot: (patch: Partial<Omit<LiveCaptureStoreState, 'syncSnapshot' | 'pushWaveformLevel' | 'upsertInterim' | 'clearInterimForTrack' | 'addRollingChapter' | 'appendFinalSegment' | 'resetLive'>>) => void;
  pushWaveformLevel: (level: number) => void;
  upsertInterim: (utterance: LiveInterimUtterance) => void;
  clearInterimForTrack: (track: string) => void;
  addRollingChapter: (chapter: DiscussionRollingChapter) => void;
  appendFinalSegment: (segment: DiscussionTranscriptSegment) => void;
  resetLive: () => void;
}

const MAX_WAVEFORM_SAMPLES = 36;

export const useLiveCaptureStore = create<LiveCaptureStoreState>((set) => ({
  active: false,
  discussionId: null,
  noteId: null,
  phase: 'idle',
  elapsedMs: 0,
  audioMode: 'microphone',
  networkTier: 'tier2_degraded',
  waveformHistory: [],
  interimByTrack: {},
  rollingChapters: [],
  segments: [],
  liveText: '',
  pendingSegments: 0,
  controls: null,

  syncSnapshot: (patch) => set((state) => ({ ...state, ...patch })),

  pushWaveformLevel: (level) =>
    set((state) => {
      const clamped = Math.max(0.04, Math.min(1, level * 3.4));
      const next = [...state.waveformHistory, clamped];
      if (next.length > MAX_WAVEFORM_SAMPLES) next.shift();
      return { waveformHistory: next };
    }),

  upsertInterim: (utterance) =>
    set((state) => ({
      interimByTrack: {
        ...state.interimByTrack,
        [utterance.track]: utterance,
      },
    })),

  clearInterimForTrack: (track) =>
    set((state) => {
      if (!(track in state.interimByTrack)) return state;
      const next = { ...state.interimByTrack };
      delete next[track];
      return { interimByTrack: next };
    }),

  addRollingChapter: (chapter) =>
    set((state) => {
      const filtered = state.rollingChapters.filter((c) => c.chapterIndex !== chapter.chapterIndex);
      return {
        rollingChapters: [...filtered, chapter].sort((a, b) => a.chapterIndex - b.chapterIndex),
      };
    }),

  appendFinalSegment: (segment) =>
    set((state) => {
      const nextSegments = [
        ...state.segments.filter((s) => s.sequence !== segment.sequence),
        segment,
      ].sort((a, b) => a.sequence - b.sequence);
      const liveText = nextSegments
        .map((s) => s.displayText ?? s.rawText ?? '')
        .filter(Boolean)
        .join('\n');
      return { segments: nextSegments, liveText };
    }),

  resetLive: () =>
    set({
      active: false,
      discussionId: null,
      noteId: null,
      phase: 'idle',
      elapsedMs: 0,
      waveformHistory: [],
      interimByTrack: {},
      rollingChapters: [],
      segments: [],
      liveText: '',
      pendingSegments: 0,
    }),
}));

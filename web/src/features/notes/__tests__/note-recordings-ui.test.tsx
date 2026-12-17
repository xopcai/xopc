// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecording } from '@xopcai/gateway-contract';

import { NotePostRecordSuggestions } from '../recordings/note-post-record-suggestions';
import { NoteRecordingsBar } from '../recordings/note-recordings-bar';
import { NoteTranscriptDrawer } from '../recordings/note-transcript-drawer';

const CLIPS: NoteRecording[] = [
  {
    id: 'rec-1',
    noteId: 'note-1',
    clipIndex: 1,
    status: 'ready',
    audioAttachmentId: 'att-1',
    durationMs: 138_000,
    transcriptText: '上午讨论去掉旧 SaaS 表单',
    source: 'web',
    recordedAt: Date.UTC(2026, 11, 12, 1, 30),
    createdAt: 1000,
    updatedAt: 1000,
    segments: [
      { sequence: 0, startedAtMs: 8_000, endedAtMs: 25_000, text: '上午讨论去掉旧 SaaS 表单' },
    ],
  },
  {
    id: 'rec-2',
    noteId: 'note-1',
    clipIndex: 2,
    status: 'ready',
    audioAttachmentId: 'att-2',
    durationMs: 84_000,
    transcriptText: '下午补充支持多段追加录音',
    source: 'web',
    recordedAt: Date.UTC(2026, 11, 12, 6, 15),
    createdAt: 2000,
    updatedAt: 2000,
    segments: [
      { sequence: 0, startedAtMs: 12_000, endedAtMs: 30_000, text: '下午补充支持多段追加录音' },
    ],
  },
];

describe('AI-Native multi-clip Note Recordings UI', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders multi-clip selector pills and triggers transcript drawer', async () => {
    const onOpenTranscript = vi.fn();
    await act(async () => {
      root.render(
        <NoteRecordingsBar
          noteId="note-1"
          recordings={CLIPS}
          zh
          onOpenTranscript={onOpenTranscript}
        />,
      );
    });
    expect(container.textContent).toContain('录音 1');
    expect(container.textContent).toContain('录音 2');
    expect(container.textContent).toContain('查看全部原话 (2 段)');

    const openBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('查看全部原话'),
    )!;
    await act(async () => openBtn.click());
    expect(onOpenTranscript).toHaveBeenCalledTimes(1);
  });

  it('shows handwritten-aware post-record suggestions without mutating canvas', async () => {
    const onOrganize = vi.fn();
    const onTodos = vi.fn();
    const onChat = vi.fn();
    const onDismiss = vi.fn();

    await act(async () => {
      root.render(
        <NotePostRecordSuggestions
          recording={CLIPS[1]}
          totalClips={2}
          hasHandwrittenNotes
          zh
          onOrganizeIntoNote={onOrganize}
          onExtractTodos={onTodos}
          onOpenChat={onChat}
          onDismiss={onDismiss}
        />,
      );
    });

    expect(container.textContent).toContain('录音 2 已追加保存');
    expect(container.textContent).toContain('结合我的手记，整理成完整笔记');
    const fuseBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('结合我的手记'),
    )!;
    await act(async () => fuseBtn.click());
    expect(onOrganize).toHaveBeenCalledTimes(1);
  });

  it('keeps partial text visible and lets the user retry only the failed clip', async () => {
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const show = async (clip: NoteRecording) => {
      await act(async () => {
        root.render(<NoteTranscriptDrawer recordings={[clip]} zh onRetry={onRetry} onJumpToSegment={vi.fn()} onClose={vi.fn()} />);
      });
    };
    await show({ ...CLIPS[0], transcriptionStatus: 'failed', transcriptionError: 'provider' });
    expect(container.textContent).toContain('语音识别服务暂不可用');
    expect(container.textContent).toContain(CLIPS[0].transcriptText);
    const retry = [...container.querySelectorAll('button')].find(b => b.textContent === '重试转写');
    await act(async () => retry!.click());
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('rec-1');
    await show({ ...CLIPS[0], transcriptionStatus: 'transcribing' });
    expect(container.textContent).toContain('正在转写');
    expect(container.textContent).not.toContain('重试转写');
    await show({ ...CLIPS[0], transcriptText: '', segments: [] });
    expect(container.textContent).toContain('重试转写');
  });

  it('groups transcripts by clip and jumps playback when clicking a segment', async () => {
    const onJump = vi.fn();
    await act(async () => {
      root.render(
        <NoteTranscriptDrawer
          recordings={CLIPS}
          zh
          onJumpToSegment={onJump}
          onClose={() => {}}
        />,
      );
    });

    expect(container.textContent).toContain('上午讨论去掉旧 SaaS 表单');
    expect(container.textContent).toContain('下午补充支持多段追加录音');

    const segBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('下午补充支持多段追加录音'),
    )!;
    await act(async () => segBtn.click());
    expect(onJump).toHaveBeenCalledWith('rec-2', 12_000);
  });
});

// @vitest-environment jsdom

import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageBubble } from '@/features/chat/messages/message-bubble';
import { ExtensionProvider } from '@/features/extensions/extension-provider';
import type { Message } from '@/features/chat/messages/messages.types';
import * as workspaceApi from '@/features/workspace/workspace-api';
import { useLocaleStore } from '@/stores/locale-store';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

describe('Personal AI message styling', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'en' });
    useUiPreferencesStore.setState({ showRawToolData: false });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    useUiPreferencesStore.setState({ showRawToolData: false });
    useRightWorkspaceStore.getState().setPreviewPath(null);
    vi.restoreAllMocks();
    act(() => root.unmount());
    container.remove();
  });

  function render(message: Message, personal: boolean, isStreaming: boolean) {
    act(() => root.render(
      <ExtensionProvider><MemoryRouter>
        <MessageBubble message={message} personal={personal} isStreaming={isStreaming} progress={null} conversationId="personal-chat" />
      </MemoryRouter></ExtensionProvider>,
    ));
  }

  it('opens personal task result links using their producing run', async () => {
    const resolveFile = vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      inputPath: 'report.html', displayName: 'report.html', scope: 'external', exists: true,
      absolutePath: '/worker/report.html', capabilities: ['preview'],
    });
    render({
      ...taskReply([], 'producing-run'),
      content: [{ type: 'text', text: '[HTML](xopc://workspace/file?path=report.html)' }],
    }, true, false);
    await act(async () => { container.querySelector<HTMLAnchorElement>('a')?.click(); });
    expect(resolveFile).toHaveBeenCalledWith('report.html', expect.objectContaining({ taskRunId: 'producing-run' }));
  });

  function taskReply(deliverables: NonNullable<Message['outcome']>['deliverables'] = [], taskRunId = 'worker'): Message {
    return {
      role: 'assistant', content: [{ type: 'text', text: 'Here is the answer.' }],
      taskResultDelivery: {
        version: 1, deliveryId: 'reply:result', taskId: 'task', taskRunId,
        taskTitle: 'Tomorrow’s exhibitions', conversationId: 'personal-chat',
        originTranscriptId: 'transcript', assignmentEpoch: 0, resultRevision: 2, createdAt: 1,
        outcome: { version: 1, outcomeId: 'outcome', runId: taskRunId, turnId: taskRunId,
          status: 'succeeded', deliverables, evidence: [], createdAt: '2026-10-17T00:00:00Z' },
      },
    };
  }

  it('keeps personal conversation replies free of task references and result versions', () => {
    render(taskReply(), true, false);
    expect(container.textContent).toContain('Here is the answer.');
    expect(container.querySelector('[data-result-follow-up]')).toBeNull();
    expect(container.querySelector('[data-result-revision]')).toBeNull();
    expect(container.querySelector('[data-result-attachment]')).toBeNull();
  });

  it('shows a generated report card and reveals its version only in the preview details', async () => {
    render(taskReply([{ artifactId: 'report', title: 'Exhibition report.pdf', kind: 'pdf',
      availability: 'available', location: 'artifact_store', capabilities: ['preview'],
      uri: 'media://outbound/report.pdf', mimeType: 'application/pdf' }]), true, false);
    const card = container.querySelector<HTMLButtonElement>('[data-result-attachment] button');
    expect(card?.textContent).toContain('Exhibition report.pdf');
    expect(container.querySelector('[data-result-follow-up]')).toBeNull();
    expect(document.querySelector('[data-result-revision]')).toBeNull();
    await act(async () => card?.click());
    expect(document.querySelector('[role="dialog"] [data-result-revision]')?.textContent)
      .toBe('Result version 2');
  });

  it('passes the result version into workspace file details and clears it for other files', () => {
    render(taskReply([{ artifactId: 'report', title: 'Report.md', kind: 'document',
      availability: 'available', location: 'workspace', capabilities: ['preview'],
      workspaceRelativePath: 'Report.md' }]), true, false);
    act(() => container.querySelector<HTMLButtonElement>('[data-result-attachment] button')?.click());
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({
      path: 'Report.md', conversationId: 'personal-chat', resultRevision: 2,
    });
    useRightWorkspaceStore.getState().setPreviewPath('Other.md');
    expect(useRightWorkspaceStore.getState().preview.resultRevision).toBeUndefined();
  });

  it('preserves task follow-up controls outside personal conversations', () => {
    render(taskReply(), false, false);
    expect(container.querySelector('[data-result-follow-up]')?.textContent).toContain('Ask about:');
  });

  it('uses consistent rounded corners for Personal AI and regular user bubbles', () => {
    const message: Message = { role: 'user', content: [{ type: 'text', text: 'Hello' }] };
    render(message, true, false);
    expect(container.querySelector('.chat-user-message')?.classList.contains('rounded-2xl')).toBe(true);
    expect(container.querySelector('.chat-user-message')?.classList.contains('rounded-tr-sm')).toBe(false);

    render(message, false, false);
    expect(container.querySelector('.chat-user-message')?.classList.contains('rounded-2xl')).toBe(true);
    expect(container.querySelector('.chat-user-message')?.classList.contains('rounded-tr-sm')).toBe(false);
  });

  it('shows only a passive reaction on the Personal Agent user bubble', () => {
    const message: Message = { role: 'user', content: [{ type: 'text', text: 'We shipped' }],
      agentReaction: { emoji: '🎉', actorName: 'Ada', entryId: 'user-row', clientMessageId: 'input' } };
    render(message, true, false);
    const badge = container.querySelector('.chat-user-message [role="img"]');
    expect(badge?.getAttribute('aria-label')).toBe('Ada 🎉');
    expect(badge?.closest('button')).toBeNull();
    render(message, false, false);
    expect(container.querySelector('.chat-user-message [role="img"]')).toBeNull();
  });

  it('shows the pure three-dot waiting bubble until an assistant answer starts', () => {
    render({ role: 'assistant', content: [], pendingResponseStatus: 'waiting' }, true, true);
    expect(container.querySelector('[data-status-phase="waiting"]')).toBeNull();
    expect(container.querySelectorAll('.xopc-personal-thinking-dots i')).toHaveLength(3);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();

    render({ role: 'assistant', content: [{ type: 'text', text: 'Hello back' }] }, true, true);
    expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
    const cursor = container.querySelector('[data-chat-streaming-cursor]');
    expect(cursor).not.toBeNull();
    expect(cursor?.classList.contains('animate-pulse')).toBe(false);

    render({ role: 'assistant', content: [] }, false, true);
    expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
  });

  it('keeps the live opening visible while a Personal task is created and confirmed', () => {
    const opening = { type: 'text', text: '我先看看视频。', segmentId: 'opening', presentation: 'pending' } as const;
    const narration = { ...opening, presentation: 'narration' } as const;
    const task = { type: 'tool_use', id: 'submit', name: 'delegate_task', status: 'running' } as const;
    const privateThought = { type: 'thinking', text: 'Private reasoning', streaming: true } as const;
    const markdown = () => container.querySelector('.assistant-markdown-content');

    render({ role: 'assistant', content: [opening] }, true, true);
    const openingNode = markdown();
    expect(openingNode?.textContent).toBe(opening.text);

    for (const content of [[narration], [narration, task], [narration, { ...task, status: 'done' as const }, privateThought]]) {
      render({ role: 'assistant', content }, true, true);
      expect(markdown()).toBe(openingNode);
      expect(markdown()?.textContent).toBe(opening.text);
      expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
      expect(container.querySelector('[data-chat-streaming-cursor]')).toBeNull();
      expect(container.textContent).not.toContain(privateThought.text);
    }

    const confirmation = { type: 'text', text: '任务已提交。', segmentId: 'confirmation', presentation: 'pending' } as const;
    const completedTool = { ...task, status: 'done' as const };
    for (const text of [' ', 'NO_', 'NO_REPLY']) {
      render({ role: 'assistant', content: [narration, completedTool, { ...confirmation, text }] }, true, true);
      expect(markdown()?.textContent).toBe(opening.text);
    }
    render({ role: 'assistant', content: [narration, completedTool, confirmation] }, true, true);
    expect(markdown()?.textContent).toBe(confirmation.text);
    render({ role: 'assistant', content: [narration, completedTool, { ...confirmation, presentation: 'answer' }] }, true, false);
    expect(markdown()?.textContent).toBe(confirmation.text);
    render({ role: 'assistant', content: [narration, completedTool] }, true, false);
    expect(markdown()).toBeNull();
  });

  it.each([false, true])('uses only dots during Personal activity with raw tool data=%s', (showRawToolData) => {
    useUiPreferencesStore.setState({ showRawToolData });
    const opening: Message = { role: 'assistant', content: [{ type: 'text', text: '我先核对论文里的数值。', segmentId: 'first', presentation: 'pending' }] };
    render(opening, true, true);
    expect(container.querySelector('.assistant-markdown-content')?.textContent).toContain('我先核对论文里的数值。');
    expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
    render({ ...opening, content: [{ type: 'text', text: '我先核对论文里的数值。', segmentId: 'first', presentation: 'narration' },
      { type: 'text', text: '这项结果检验的是轨道衰减。', presentation: 'answer' }] }, true, false);
    expect(container.querySelector('.assistant-markdown-content')?.textContent).not.toContain('我先核对论文里的数值。');
    expect(container.textContent).toContain('这项结果检验的是轨道衰减。');
    render({ ...opening, content: [{ type: 'text', text: '我先核对论文里的数值。', presentation: 'narration' }] }, true, false);
    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();
    expect(container.textContent).not.toContain('我先核对论文里的数值。');
    render({ role: 'assistant', content: [
      { type: 'thinking', text: 'Private reasoning', streaming: true },
      { type: 'tool_use', id: 'lookup', name: 'read_file', status: 'running' },
    ] }, true, true);
    expect(container.querySelectorAll('.xopc-personal-thinking-dots i')).toHaveLength(3);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();
    expect(container.querySelector('.assistant-activity-busy')).toBeNull();
    render({ role: 'assistant', content: [
      { type: 'tool_use', id: 'lookup', name: 'read_file', status: 'done' },
      { type: 'text', text: 'Done.', presentation: 'answer' },
    ] }, true, false);
    expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();
    expect(container.textContent).toContain('Done.');
  });

  it('does not reveal a fragmented silent-reply marker in the Personal conversation', () => {
    for (const text of ['N', 'NO_', 'NO_REPLY']) {
      render({ role: 'assistant', content: [{ type: 'text', text, presentation: 'pending' }] }, true, true);
      expect(container.querySelector('.assistant-markdown-content')).toBeNull();
    }
    render({ role: 'assistant', content: [{ type: 'text', text: 'No problem.', presentation: 'pending' }] }, true, true);
    expect(container.querySelector('.assistant-markdown-content')?.textContent?.trim()).toBe('No problem.');
    render({ role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY', presentation: 'answer' }] }, true, false);
    expect(container.querySelector('.assistant-markdown-content')).toBeNull();
  });

  it('applies the reply unfurl class synchronously before paint when Personal thinking transitions to text', () => {
    render({ role: 'assistant', content: [], pendingResponseStatus: 'waiting' }, true, true);
    expect(container.querySelector('.xopc-personal-thinking')).not.toBeNull();

    // Flush synchronous commit + layout effects without running passive useEffect callbacks.
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      flushSync(() => {
        root.render(
          <ExtensionProvider><MemoryRouter>
            <MessageBubble
              message={{ role: 'assistant', content: [{ type: 'text', text: '你好！', presentation: 'answer' }] }}
              personal
              isStreaming
              progress={null}
              conversationId="personal-chat"
            />
          </MemoryRouter></ExtensionProvider>,
        );
      });
      expect(container.querySelector('.xopc-personal-thinking')).toBeNull();
      expect(container.querySelector('.xopc-reply-unfurl')).not.toBeNull();
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });
});

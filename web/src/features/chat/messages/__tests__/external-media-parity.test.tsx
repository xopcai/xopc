// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { findMediaGenerationReplyIndexes } from '@/features/chat/media-generation-replies';
import { AssistantResultTail } from '@/features/chat/messages/assistant-result-tail';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import { hasSpecificToolExecutionTitle } from '@/features/chat/messages/tool-friendly-title';
import type { Message } from '@/features/chat/messages/messages.types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

function renderTail(message: Message) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const view = buildAssistantTurnViewModel({
    message,
    isStreaming: false,
    reasoningLevel: 'off',
  });
  return act(async () => {
    root!.render(
      <MemoryRouter>
        <AssistantResultTail view={view} conversationId="conv-1" />
      </MemoryRouter>,
    );
  });
}

describe('external agent media & deliverable UI parity', () => {
  it('recognizes all xopc MCP media and delivery tool names for friendly titles', () => {
    for (const toolName of [
      'mcp__xopc__xopc_media_generate_image',
      'xopc__xopc_media_send',
      'xopc_artifacts_publish',
      'mcp__xopc__xopc_share_create',
      'xopc_media_tts',
      'mcp__xopc__xopc_media_music_generation',
      'xopc_media_video_draft',
    ]) {
      expect(hasSpecificToolExecutionTitle(toolName)).toBe(true);
    }
  });

  it('anchors music_generation and video_draft timeline cards from external MCP tool calls', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        timestamp: 1000,
        content: [
          {
            type: 'tool_use',
            id: 'call-music',
            name: 'mcp__xopc__xopc_media_music_generation',
            status: 'done',
            result: JSON.stringify({ structuredContent: { ok: true, id: 'music-job-1', state: 'queued' } }),
          },
        ],
      },
      {
        role: 'assistant',
        timestamp: 2000,
        content: [
          {
            type: 'tool_use',
            id: 'call-video',
            name: 'xopc__xopc_media_video_draft',
            status: 'done',
            details: { id: 'video-draft-1' },
          },
        ],
      },
    ];

    expect(findMediaGenerationReplyIndexes(messages, 'music_generation').get('music-job-1')).toBe(0);
    expect(findMediaGenerationReplyIndexes(messages, 'video_draft').get('video-draft-1')).toBe(1);
  });

  it('renders deliverable image inline when reply only has a text link, and deduplicates when reply embeds the same image inline', async () => {
    const deliverable = {
      artifactId: 'img-cat-1',
      title: 'cat.png',
      kind: 'image' as const,
      mimeType: 'image/png',
      sizeBytes: 1024,
      availability: 'available' as const,
      location: 'artifact_store' as const,
      capabilities: ['preview', 'download'] as Array<'preview' | 'download'>,
      uri: 'media://outbound/img-cat-1.png',
      workspaceRelativePath: 'cat.png',
    };

    await renderTail({
      role: 'assistant',
      timestamp: 1000,
      content: [
        { type: 'text', text: '原图已放到工作区。[点这里打开 PNG 原图](xopc://workspace/file?path=cat.png)。' },
      ],
      outcome: {
        version: 1,
        outcomeId: 'out-1',
        runId: 'run-1',
        turnId: 'run-1',
        status: 'succeeded',
        deliverables: [deliverable],
        evidence: [],
        createdAt: '2026-12-28T00:00:00Z',
      },
    });
    expect(container!.innerHTML).not.toBe('');

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;

    await renderTail({
      role: 'assistant',
      timestamp: 2000,
      content: [
        { type: 'text', text: '![小橘猫](xopc://workspace/file?path=cat.png)' },
      ],
      outcome: {
        version: 1,
        outcomeId: 'out-2',
        runId: 'run-2',
        turnId: 'run-2',
        status: 'succeeded',
        deliverables: [deliverable],
        evidence: [],
        createdAt: '2026-12-28T00:00:00Z',
      },
    });
    expect(container!.innerHTML).toBe('');

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;

    await renderTail({
      role: 'assistant',
      timestamp: 3000,
      content: [
        { type: 'text', text: '![my cat](my%20cat.png)' },
      ],
      outcome: {
        version: 1,
        outcomeId: 'out-3',
        runId: 'run-3',
        turnId: 'run-3',
        status: 'succeeded',
        deliverables: [{
          ...deliverable,
          artifactId: 'img-cat-space',
          title: 'my cat.png',
          workspaceRelativePath: 'my cat.png',
        }],
        evidence: [],
        createdAt: '2026-12-28T00:00:00Z',
      },
    });
    expect(container!.innerHTML).toBe('');
  });
});

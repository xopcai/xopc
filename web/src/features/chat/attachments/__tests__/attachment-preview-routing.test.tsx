// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageAttachment } from '@/features/chat/messages/messages.types';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

vi.mock('../attachment-tile', () => ({
  AttachmentTile: ({ attachment, onOpen }: { attachment: MessageAttachment; onOpen: (attachment: MessageAttachment) => void }) => (
    <button onClick={() => onOpen(attachment)}>{attachment.name}</button>
  ),
}));
vi.mock('../attachment-preview-dialog', () => ({
  AttachmentPreviewDialog: ({ open, images, attachment }: { open: boolean; images?: MessageAttachment[]; attachment?: MessageAttachment }) => open
    ? <dialog open data-image-count={images?.length} data-active-image={attachment?.id} /> : null,
}));

import { AttachmentRenderer } from '../attachment-renderer';
import { AssistantResultTail } from '@/features/chat/messages/assistant-result-tail';
import type { AssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import type { TurnOutcome } from '@xopcai/gateway-contract';

describe('file preview entry points', () => {
  let container: HTMLDivElement;
  let root: Root;
  const file: MessageAttachment = {
    id: 'report', name: 'report.md', mimeType: 'text/markdown',
    uri: 'media://outbound/report.md', workspaceRelativePath: 'output/report.md',
  };
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useRightWorkspaceStore.getState().setPreviewPath(null);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useRightWorkspaceStore.getState().setPreviewPath(null);
  });

  it('opens AI deliverables in the workspace preview with their source session', () => {
    const outcome: TurnOutcome = {
      version: 1, outcomeId: 'outcome-1', runId: 'run-1', turnId: 'turn-1',
      createdAt: '2026-09-03T00:00:00Z', status: 'succeeded', evidence: [],
      deliverables: [{
        artifactId: 'report', title: 'report.md', kind: 'document',
        availability: 'available', location: 'workspace', capabilities: ['preview', 'download'],
        uri: file.uri, workspaceRelativePath: file.workspaceRelativePath,
      }],
    };
    const view: AssistantTurnViewModel = {
      answerContent: [],
      workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
      answer: { started: true, showStreamingCursor: false },
      lifecycle: { state: 'completed' },
      outcome,
      deliveries: [],
      sources: [],
    };
    act(() => root.render(<AssistantResultTail view={view} conversationId="session-a" projectId="project-a" />));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({ path: 'output/report.md', conversationId: 'session-a', projectId: 'project-a' });
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('uses the same workspace preview for generated message attachments', () => {
    act(() => root.render(<AttachmentRenderer attachments={[file]} conversationId="session-b" />));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({ path: 'output/report.md', conversationId: 'session-b' });
    act(() => useRightWorkspaceStore.getState().setPreviewPath('another.md'));
    expect(useRightWorkspaceStore.getState().preview.conversationId).toBeNull();
  });

  it('uses the parent workspace for generated Sidechat attachments', () => {
    act(() => root.render(
      <AttachmentRenderer
        attachments={[file]}
        conversationId="side-chat-id"
        workspaceConversationId="parent-session-id"
      />,
    ));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({
      path: 'output/report.md',
      conversationId: 'parent-session-id',
    });
  });

  it('opens the complete generated image gallery from the image stack, including workspace images', () => {
    const images: MessageAttachment[] = Array.from({ length: 25 }, (_, index) => ({
      ...file, id: `image-${index}`, name: `image-${index}.png`, type: 'image', mimeType: 'image/png',
    }));
    act(() => root.render(<AttachmentRenderer attachments={images} conversationId="session-images" />));
    expect(container.querySelector('[data-image-stack]')?.getAttribute('data-image-stack-count')).toBe('25');
    const nextButton = container.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;
    act(() => nextButton.click());
    const activeCardButton = container.querySelector<HTMLButtonElement>('[data-image-stack-active-card="true"] button')!;
    act(() => activeCardButton.click());
    expect(useRightWorkspaceStore.getState().preview.path).toBeNull();
    expect(container.querySelector('dialog')?.dataset).toMatchObject({ imageCount: '25', activeImage: 'image-1' });
  });

  it.each([
    { layout: 'user' as const, attachment: file, conversationId: 'session-a' },
    { layout: 'assistant' as const, attachment: { ...file, workspaceRelativePath: undefined }, conversationId: 'session-a' },
    { layout: 'assistant' as const, attachment: file, conversationId: undefined },
  ])('keeps media attachments in the attachment preview when workspace scope is unavailable', ({ layout, attachment, conversationId }) => {
    act(() => root.render(<AttachmentRenderer attachments={[attachment]} layout={layout} conversationId={conversationId} />));
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());
    expect(useRightWorkspaceStore.getState().preview.path).toBeNull();
    expect(container.querySelector('dialog')).not.toBeNull();
  });
});

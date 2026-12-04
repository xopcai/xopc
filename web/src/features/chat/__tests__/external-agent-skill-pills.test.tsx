// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  invalidateAgentRuntimeModelsCache,
  type ExternalAgentRuntimeModelsPayload,
} from '@/features/chat/api/registry-api';
import {
  handleComposerBackspace,
  serializeEditorToWire,
} from '@/features/chat/composer/composer-editor-wire';
import { useComposerEditor, type UseComposerEditorReturn } from '@/features/chat/composer/use-composer-editor';
import { UserMessageSegments } from '@/features/chat/messages/user-message-segments';
import { refreshSlashCommandWireIndex } from '@/features/chat/palette/slash-command-wire';
import { useGatewayStore } from '@/stores/gateway-store';

vi.mock('@/features/chat/palette/command-palette-api', () => ({
  getChatSkillsCached: vi.fn().mockResolvedValue({ skills: [] }),
}));
vi.mock('@/features/chat/markdown/markdown-view', () => ({
  MarkdownView: ({ content }: { content: string }) => <>{content}</>,
}));

const apiFetchMock = vi.fn();
vi.mock('@/lib/gateway-startup-retry', () => ({
  apiFetchWithStartupRetry: (...args: unknown[]) => apiFetchMock(...args),
}));

function runtimeResponse(payload: ExternalAgentRuntimeModelsPayload): Response {
  return new Response(JSON.stringify({ ok: true, payload }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('external agent skill pills in composer and user messages', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let editorApi: UseComposerEditorReturn | null = null;

  function Harness({
    externalAgentId,
    initialValue = '',
    messageText = '',
  }: {
    externalAgentId?: string;
    initialValue?: string;
    messageText?: string;
  }) {
    const shouldSyncSelectionRef = useRef(false);
    const editor = useComposerEditor({
      disabled: false,
      agentId: externalAgentId ?? 'main',
      externalAgentId,
      conversationId: 'conv-ext-1',
      initialValue,
      shouldSyncSelectionRef,
    });
    editorApi = editor;
    return (
      <div>
        <div data-editor ref={editor.editorRef} contentEditable suppressContentEditableWarning />
        {messageText ? (
          <div data-message>
            <UserMessageSegments
              text={messageText}
              conversationId="conv-ext-1"
              externalAgentId={externalAgentId}
            />
          </div>
        ) : null}
      </div>
    );
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.localStorage.clear();
    await invalidateAgentRuntimeModelsCache();
    refreshSlashCommandWireIndex([]);
    useGatewayStore.setState({ conversationId: 'gw-test', baseUrl: 'http://localhost:18790' });
    apiFetchMock.mockReset();
    editorApi = null;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    act(() => root.unmount());
    container.remove();
    window.localStorage.clear();
    await invalidateAgentRuntimeModelsCache();
    useGatewayStore.setState({ conversationId: undefined });
  });

  it('renders pills for Antigravity commands/skills in both composer input and user bubble, and clears them on native switch', async () => {
    apiFetchMock.mockResolvedValueOnce(
      runtimeResponse({
        runtimeKind: 'agy',
        runtimeLabel: 'Antigravity',
        status: 'ready',
        defaultModel: 'gemini-4-neon',
        models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'agy' }],
        commands: [
          { name: 'wt-start-worktree', description: 'Start worktree workflow', source: 'command' },
        ],
      }),
    );

    await act(async () => {
      root.render(
        <Harness
          externalAgentId="antigravity"
          messageText="/wt-start-worktree 修复这个问题"
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Simulate selecting `/wt-start-worktree` from palette (`resetEditor` with leading `/<name> `).
    await act(async () => {
      editorApi!.resetEditor({
        nextText: '/wt-start-worktree 修复这个问题',
        caretOffset: '/wt-start-worktree '.length,
        focus: true,
      });
    });

    const editorEl = container.querySelector<HTMLElement>('[data-editor]')!;
    const composerPill = editorEl.querySelector<HTMLElement>('.chat-command-pill');
    expect(composerPill).not.toBeNull();
    expect(composerPill?.textContent).toBe('/wt-start-worktree');
    expect(serializeEditorToWire(editorEl)).toBe('/wt-start-worktree 修复这个问题');

    const messagePill = container.querySelector<HTMLElement>('[data-message] .chat-command-pill');
    expect(messagePill).not.toBeNull();
    expect(messagePill?.textContent).toBe('/wt-start-worktree');

    // Backspace deletes the external pill atomically when caret is at EOW.
    await act(async () => {
      editorApi!.resetEditor({
        nextText: '/wt-start-worktree ',
        caretOffset: '/wt-start-worktree '.length,
        focus: true,
      });
    });
    expect(handleComposerBackspace(editorEl)).toBe(true);
    expect(serializeEditorToWire(editorEl)).toBe('');

    // Restoring draft and switching to native agent removes the external-only pill.
    await act(async () => {
      editorApi!.resetEditor({
        nextText: '/wt-start-worktree 修复这个问题',
        caretOffset: '/wt-start-worktree 修复这个问题'.length,
      });
    });
    expect(editorEl.querySelector('.chat-command-pill')).not.toBeNull();

    await act(async () => {
      root.render(
        <Harness
          externalAgentId={undefined}
          messageText="/wt-start-worktree 修复这个问题"
        />,
      );
    });
    expect(editorEl.querySelector('.chat-command-pill')).toBeNull();
    expect(container.querySelector('[data-message] .chat-command-pill')).toBeNull();
    expect(serializeEditorToWire(editorEl)).toBe('/wt-start-worktree 修复这个问题');
  });

  it('renders Codex source="skill" items as skill pills and upgrades restored drafts once runtime metadata arrives', async () => {
    let resolveFetch!: (res: Response) => void;
    apiFetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));

    await act(async () => {
      root.render(
        <Harness
          externalAgentId="codex"
          initialValue="/review-agent 检查改动"
          messageText="/review-agent 检查改动"
        />,
      );
    });

    const editorEl = container.querySelector<HTMLElement>('[data-editor]')!;
    expect(editorEl.querySelector('.chat-skill-pill')).toBeNull();

    await act(async () => {
      resolveFetch(
        runtimeResponse({
          runtimeKind: 'codex',
          runtimeLabel: 'Codex',
          status: 'ready',
          defaultModel: 'gpt-5-codex',
          models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', provider: 'codex' }],
          commands: [
            { name: 'review-agent', description: 'Review diff', source: 'skill' },
          ],
        }),
      );
      await Promise.resolve();
    });

    const composerPill = editorEl.querySelector<HTMLElement>('[data-external-skill="review-agent"]');
    expect(composerPill).not.toBeNull();
    expect(composerPill?.className).toBe('chat-skill-pill');
    expect(composerPill?.textContent).toBe('/review-agent');
    expect(serializeEditorToWire(editorEl)).toBe('/review-agent 检查改动');

    const messagePill = container.querySelector<HTMLElement>('[data-message] [data-external-skill="review-agent"]');
    expect(messagePill).not.toBeNull();
    expect(messagePill?.className).toContain('chat-skill-pill');
    expect(messagePill?.textContent).toBe('/review-agent');
  });

  it('does not convert a bare typed /query into a pill mid-typing when runtime metadata arrives', async () => {
    let resolveFetch!: (res: Response) => void;
    apiFetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));

    await act(async () => {
      root.render(<Harness externalAgentId="antigravity" initialValue="/wt-start-worktree" />);
    });

    const editorEl = container.querySelector<HTMLElement>('[data-editor]')!;
    act(() => {
      editorEl.focus();
      editorApi!.resetEditor({ nextText: '/wt-start-worktree', caretOffset: '/wt-start-worktree'.length, focus: true });
    });

    await act(async () => {
      resolveFetch(
        runtimeResponse({
          runtimeKind: 'agy',
          runtimeLabel: 'Antigravity',
          status: 'ready',
          defaultModel: 'gemini-4-neon',
          models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'agy' }],
          commands: [
            { name: 'wt-start-worktree', description: 'Start worktree', source: 'command' },
          ],
        }),
      );
      await Promise.resolve();
    });

    expect(editorEl.querySelector('.chat-command-pill')).toBeNull();
    expect(serializeEditorToWire(editorEl)).toBe('/wt-start-worktree');
  });
});

// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SideChatListResult } from '@/features/side-chat/side-chat-api';

const { deleteSideChat, listSideChats } = vi.hoisted(() => ({
  deleteSideChat: vi.fn(async (_id: string) => undefined),
  listSideChats: vi.fn(async (): Promise<SideChatListResult> => ({
    sideChats: [],
    limit: 100,
    serverNow: new Date().toISOString(),
  })),
}));

vi.mock('@/features/side-chat/side-chat-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/side-chat/side-chat-api')>(),
  deleteSideChat,
  listSideChats,
}));
vi.mock('@/features/side-chat/side-chat-column', () => ({
  SideChatColumn: () => null,
}));
vi.mock('@/components/shell/workspace-column', () => ({
  WorkspaceColumn: () => null,
}));

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { RightWorkspace } from '@/features/right-workspace/right-workspace';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';

describe('RightWorkspace side chat guards and LIMIT_REACHED recovery', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.clearAllMocks();
    window.matchMedia ??= () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
    useGatewayStore.setState({ conversationId: 'gateway-token' });
    useLocaleStore.setState({ language: 'zh' });
    useRightWorkspaceStore.getState().reset();
    useSideChatStore.getState().reset();
    useChatSessionStore.setState({ sessions: {} });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('disables creating a side chat while the conversation is still a local draft and enables it once persisted', async () => {
    useChatSessionStore.setState({
      sessions: {
        'draft-conv': { localDraft: true } as never,
      },
    });
    useRightWorkspaceStore.getState().openTools('draft-conv');

    await act(async () => {
      root.render(<MemoryRouter><RightWorkspace scope="draft-conv" enabled /></MemoryRouter>);
    });

    const sideChatButton = () => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('侧聊'));
    expect(sideChatButton()?.disabled).toBe(true);

    await act(async () => {
      useChatSessionStore.setState({
        sessions: {
          'draft-conv': { localDraft: false, streaming: true } as never,
        },
      });
    });

    expect(sideChatButton()?.disabled).toBe(false);
  });

  it('lists active side chats on LIMIT_REACHED and lets the user close one to free a slot', async () => {
    listSideChats.mockResolvedValueOnce({
      limit: 100,
      serverNow: new Date().toISOString(),
      sideChats: [
        {
          id: 'side-old-1',
          parentConversationId: 'other-conv',
          parentTitle: '旧对话',
          preview: '查一下配置',
          clientInstanceId: 'client-1',
          status: 'idle',
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          messageCount: 1,
          context: {
            parentConversationId: 'other-conv',
            parentTranscriptId: 't-1',
            parentMessageCount: 2,
            createdAt: new Date().toISOString(),
            selections: [],
            contentHash: 'hash',
          },
          config: { agentId: 'main', modelRef: 'openai/gpt-4o', thinkingLevel: 'medium' },
        },
      ],
    });
    useSideChatStore.getState().addTab({ id: 'side-old-1', parentConversationId: 'other-conv', title: 'Side chat' }, false);
    useRightWorkspaceStore.getState().openTools('current-conv');
    useRightWorkspaceStore.getState().setNotice('current-conv', '已有 100 个临时对话，请先关闭一个。', 'LIMIT_REACHED');

    await act(async () => {
      root.render(<MemoryRouter><RightWorkspace scope="current-conv" enabled /></MemoryRouter>);
      await Promise.resolve();
    });

    expect(listSideChats).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('旧对话');
    expect(container.textContent).toContain('查一下配置');

    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="关闭 旧对话"]');
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      closeBtn?.click();
      await Promise.resolve();
    });

    expect(deleteSideChat).toHaveBeenCalledWith('side-old-1');
    expect(useSideChatStore.getState().tabs.some((tab) => tab.id === 'side-old-1')).toBe(false);
    expect(container.textContent).toContain('立即新建侧聊');

    const createNowBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === '立即新建侧聊');
    await act(async () => {
      createNowBtn?.click();
    });

    expect(useSideChatStore.getState().pendingCreate?.parentConversationId).toBe('current-conv');
  });
});

// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  createSideChat,
  deleteSideChat,
  fetchChatAgents,
  getSideChatMessages,
  pauseSideChatQueue,
  promoteSideChat,
  realtime,
  removeSideChatFollowUp,
  resumeSideChatQueue,
  sendSideChatFollowUp,
  sendSideChatInput,
  sideChatSelections,
  steerSideChatFollowUp,
  updateSideChatConfig,
  updateSideChatFollowUp,
} = vi.hoisted(() => ({
  fetchChatAgents: vi.fn(async () => ({
    defaultId: 'main',
    items: [
      { id: 'main', name: 'Main' },
      { id: 'agy-1', name: 'Antigravity', execution: 'agy' as const },
    ],
  })),
  createSideChat: vi.fn(async (parentConversationId: string, selections: unknown[]) => ({
    id: 'side-2',
    parentConversationId,
    context: { selections },
  })),
  getSideChatMessages: vi.fn(async () => [] as unknown[]),
  deleteSideChat: vi.fn(async () => undefined),
  promoteSideChat: vi.fn(async () => ({ conversationId: 'side-1', created: true })),
  realtime: {
    onEvent: null as null | ((event: { event: string; data?: unknown }) => void),
    onGap: null as null | (() => void),
    onExpiry: null as null | ((event: { event: string; data?: unknown }) => void),
  },
  sendSideChatInput: vi.fn(async (): Promise<{
    runId?: string;
    delivery: 'next' | 'steer';
    queued?: boolean;
    inputId?: string;
    sideChat?: Record<string, unknown>;
  }> => ({ runId: 'run-1', delivery: 'next' })),
  updateSideChatFollowUp: vi.fn(),
  removeSideChatFollowUp: vi.fn(),
  steerSideChatFollowUp: vi.fn(),
  sendSideChatFollowUp: vi.fn(),
  pauseSideChatQueue: vi.fn(),
  resumeSideChatQueue: vi.fn(),
  updateSideChatConfig: vi.fn(async (_id: string, config: { agentId?: string; modelRef?: string; thinkingLevel?: string; serviceTier?: string | null }) => ({
    id: 'side-1',
    parentConversationId: 'parent',
    clientInstanceId: 'tab-1',
    status: 'idle' as const,
    createdAt: new Date(0).toISOString(),
    lastActiveAt: new Date(0).toISOString(),
    expiresAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
    messageCount: 0,
    context: {
      parentConversationId: 'parent', parentTranscriptId: 'parent-id', parentMessageCount: 0,
      createdAt: new Date(0).toISOString(), selections: [], contentHash: 'hash',
    },
    config: {
      agentId: config.agentId ?? 'main',
      modelRef: config.modelRef ?? (config.agentId === 'agy-1' ? 'gemini-4-neon' : 'openai/test'),
      thinkingLevel: config.thinkingLevel ?? 'medium',
      ...(config.serviceTier ? { serviceTier: config.serviceTier } : {}),
    },
  })),
  sideChatSelections: { current: [] as Array<{ id: string; type: 'text'; text: string; label?: string }> },
}));

vi.mock('@/features/side-chat/side-chat-api', () => ({
  abortSideChat: vi.fn(),
  answerSideChatClarification: vi.fn(),
  createSideChat,
  deleteSideChat,
  getSideChat: vi.fn(async () => ({
    id: 'side-1',
    parentConversationId: 'parent',
    clientInstanceId: 'tab-1',
    status: 'idle',
    createdAt: new Date(0).toISOString(),
    lastActiveAt: new Date(0).toISOString(),
    expiresAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
    messageCount: 0,
    context: {
      parentConversationId: 'parent',
      parentTranscriptId: 'parent-id',
      parentMessageCount: 0,
      createdAt: new Date(0).toISOString(),
      selections: sideChatSelections.current,
      contentHash: 'hash',
    },
    config: { agentId: 'main', modelRef: 'openai/test', thinkingLevel: 'medium' },
  })),
  getSideChatMessages,
  heartbeatSideChat: vi.fn(),
  pauseSideChatQueue,
  promoteSideChat,
  removeSideChatFollowUp,
  resumeSideChatQueue,
  sendSideChatFollowUp,
  steerSideChatFollowUp,
  extendSideChat: vi.fn(),
  getSideChatClientInstanceId: () => 'tab-1',
  sendSideChatInput,
  updateSideChatConfig,
  updateSideChatFollowUp,
}));

vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({
  fetchChatAgents,
}));

vi.mock('@/features/chat/model/composer-model-config-control', () => ({
  ComposerModelConfigControl: ({ sessionModel, externalAgentId, onModelChange }: {
    sessionModel: string;
    externalAgentId?: string;
    onModelChange: (model: string, thinking?: string) => void;
  }) => (
    <button
      type="button"
      aria-label="Side chat model"
      data-external-agent-id={externalAgentId ?? ''}
      onClick={() => onModelChange('openai/changed', 'high')}
    >
      {sessionModel}
    </button>
  ),
}));

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: vi.fn((_topic: string, handlers: {
    onEvent: (event: { event: string; data?: unknown }) => void;
    onGap: () => void;
  }) => {
    if (_topic.startsWith('side-chat:')) { realtime.onExpiry = handlers.onEvent; return () => {}; }
    realtime.onEvent = handlers.onEvent;
    realtime.onGap = handlers.onGap;
    return () => {};
  }),
}));

vi.mock('@/features/chat/messages/message-list', () => ({
  MessageList: ({
    messages,
    registerListContentRef,
    conversationId,
    workspaceConversationId,
  }: {
    messages: Array<{ content: Array<{ type: string; text?: string }> }>;
    registerListContentRef: (element: HTMLDivElement | null) => void;
    conversationId?: string | null;
    workspaceConversationId?: string | null;
  }) => (
    <div
      ref={registerListContentRef}
      data-testid="message-thread"
      data-conversation-id={conversationId}
      data-workspace-conversation-id={workspaceConversationId}
    >
      {messages.flatMap((message) => message.content).map((block) => block.type === 'text' ? block.text : '').join('\n')}
    </div>
  ),
}));

import { getSideChat, heartbeatSideChat, extendSideChat } from '../side-chat-api';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { useSideChatStore } from '@/stores/side-chat-store';
import { useLocaleStore } from '@/stores/locale-store';
import { SideChatColumn, SideChatConversation } from '../side-chat-column';

describe('SideChatConversation composer', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let resizeCallback: ResizeObserverCallback | null;
  let resizeObserver: ResizeObserver | null;

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useRightWorkspaceStore.getState().reset();
    sendSideChatInput.mockClear();
    createSideChat.mockClear();
    deleteSideChat.mockClear();
    promoteSideChat.mockClear();
    updateSideChatConfig.mockClear();
    localStorage.removeItem('xopc:side-chat-close-confirm-disabled:v1');
    sideChatSelections.current = [];
    getSideChatMessages.mockReset();
    getSideChatMessages.mockResolvedValue([]);
    realtime.onEvent = null;
    realtime.onGap = null;
    realtime.onExpiry = null;
    resizeCallback = null;
    resizeObserver = null;
    class ResizeObserverMock implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
        resizeObserver = this;
      }
      disconnect() {}
      observe() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  async function renderConversation() {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/parent']}><SideChatConversation
          sideChatId="side-1"
          onRunIdChange={() => {}}
          parentConversationId="parent"
        /></MemoryRouter>,
      );
    });
  }

  afterEach(() => {
    act(() => root.unmount());
    useSideChatStore.setState({ panes: {}, tabs: [], pendingCreate: null, creatingRequests: {}, drafts: {}, readings: {} });
    useLocaleStore.setState({ language: 'en' });
    container.remove();
    localStorage.removeItem('xopc:side-chat-close-confirm-disabled:v1');
    vi.unstubAllGlobals();
  });

  async function typeDraft(value: string) {
    const input = container.querySelector<HTMLDivElement>('[role="textbox"]');
    await act(async () => {
      if (input) input.textContent = value;
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return input;
  }

  it('clears the editor immediately when Enter sends the draft', async () => {
    await renderConversation();
    const input = await typeDraft('hello');
    expect(input).not.toBeNull();
    expect(input?.textContent).toBe('hello');

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    expect(sendSideChatInput).toHaveBeenCalledWith('side-1', 'hello', []);
    expect(input?.textContent).toBe('');
  });

  it('keeps the Sidechat message identity while resolving files from the parent workspace', async () => {
    getSideChatMessages.mockResolvedValue([{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }]);
    await renderConversation();

    const thread = container.querySelector<HTMLElement>('[data-testid="message-thread"]');
    expect(thread?.dataset.conversationId).toBe('side-1');
    expect(thread?.dataset.workspaceConversationId).toBe('parent');
  });

  it('promotes completed messages from the top-right toolbar and keeps an explicit link to the saved chat', async () => {
    getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: 'keep this' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'saved answer' }] },
    ]);
    const navigate = vi.fn();
    window.addEventListener('navigate-to-chat', navigate);
    await renderConversation();

    const toolbar = container.querySelector('[data-side-chat-toolbar]');
    const composer = container.querySelector('[data-side-chat-composer]');
    const save = toolbar?.querySelector<HTMLButtonElement>('button[aria-label="Save as chat"]') ?? null;
    expect(toolbar).not.toBeNull();
    expect(save).not.toBeNull();
    expect(save?.textContent?.trim()).toBe('Save as chat');
    expect(save?.classList.contains('rounded-full')).toBe(true);
    expect(composer?.querySelector('button[aria-label="Save as chat"]')).toBeNull();
    expect(save?.disabled).toBe(false);
    await act(async () => { save?.click(); });

    expect(promoteSideChat).toHaveBeenCalledWith('side-1');
    expect(container.textContent).toContain('Saved as a chat');
    expect(container.querySelector('[data-side-chat-toolbar]')).toBeNull();
    expect(container.querySelector('[data-side-chat-composer]')).toBeNull();
    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Open chat')?.click();
    });
    expect(navigate).toHaveBeenCalledOnce();
    window.removeEventListener('navigate-to-chat', navigate);
  });

  it('warns that an unsent draft is excluded before promotion', async () => {
    getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: 'sent message' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    ]);
    await renderConversation();
    await typeDraft('not sent yet');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Save as chat"]')?.click();
    });
    expect(promoteSideChat).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('The current unsent draft will not be saved.');

    await act(async () => {
      [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'Save anyway')?.click();
    });
    expect(promoteSideChat).toHaveBeenCalledWith('side-1');
  });

  it('clears the editor immediately when the send button submits the draft', async () => {
    await renderConversation();
    const input = await typeDraft('hello');
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');

    await act(async () => { send?.click(); });

    expect(sendSideChatInput).toHaveBeenCalledWith('side-1', 'hello', []);
    expect(input?.textContent).toBe('');
  });

  it('keeps the sent user message when the initial empty snapshot resolves later', async () => {
    let resolveInitialMessages!: (messages: unknown[]) => void;
    getSideChatMessages.mockImplementationOnce(() => new Promise((resolve) => {
      resolveInitialMessages = resolve;
    }));
    await renderConversation();
    const textarea = await typeDraft('hello');

    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-testid="message-thread"]')?.textContent).toContain('hello');

    await act(async () => resolveInitialMessages([]));

    expect(container.querySelector('[data-testid="message-thread"]')?.textContent).toContain('hello');
    expect(container.querySelector('button[aria-label="Abort"]')).not.toBeNull();
  });

  it('keeps the sent user message when a post-send gap snapshot does not contain it yet', async () => {
    await renderConversation();
    const textarea = await typeDraft('hello');
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(realtime.onGap).not.toBeNull();

    await act(async () => {
      realtime.onGap?.();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="message-thread"]')?.textContent).toContain('hello');
  });

  it('preserves history while typing, sending, and receiving streamed content', async () => {
    await renderConversation();

    const viewport = container.querySelector('[data-side-chat-scroll-viewport]') as HTMLDivElement;
    let scrollHeight = 1_000;
    const clientHeight = 300;
    let scrollTop = 700;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => { scrollTop = value; },
      },
    });

    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true }));
      scrollTop = 300;
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const textarea = await typeDraft('hello');
    expect(scrollTop).toBe(300);
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(sendSideChatInput).toHaveBeenCalledOnce();
    expect(scrollTop).toBe(300);
    scrollHeight = 1_100;
    act(() => resizeCallback?.([], resizeObserver!));

    expect(scrollTop).toBe(300);
    expect(container.querySelector('[data-scroll-to-bottom-dock]')?.getAttribute('aria-hidden')).toBe('true');

    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true }));
      scrollTop = 380;
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(container.querySelector('[data-scroll-to-bottom-dock]')?.getAttribute('aria-hidden')).toBe('false');

    await act(async () => {
      viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true }));
      scrollTop = 300;
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(container.querySelector('[data-scroll-to-bottom-dock]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders selected context as a reference chip inside the composer', async () => {
    sideChatSelections.current = [{ id: 'selection-1', type: 'text', text: 'quoted text', label: 'Selected text' }];
    await renderConversation();

    const form = container.querySelector('form');
    expect(form?.textContent).toContain('1 selection');
    expect(container.querySelector('[data-side-chat-scroll-viewport]')?.textContent).not.toContain('1 selection');
  });

  it('renders side chat chrome and selection counts in Chinese', async () => {
    useLocaleStore.setState({ language: 'zh' });
    sideChatSelections.current = [{ id: 'selection-1', type: 'text', text: 'quoted text', label: '所选文本' }];
    await renderConversation();

    expect(container.querySelector('[data-side-chat-scroll-viewport]')?.textContent).toContain('侧边对话');
    expect(container.querySelector('form')?.textContent).toContain('1 处选中内容');
    expect([...container.querySelectorAll('button')].some((button) => button.textContent === '临时')).toBe(false);
    expect(container.querySelector('[title="沿用主任务的工具与审批策略"]')).toBeNull();
    expect(container.querySelector('form')?.textContent).not.toContain('主任务权限');
  });

  it('updates only the side chat model configuration', async () => {
    await renderConversation();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Side chat model"]')?.click();
    });

    expect(updateSideChatConfig).toHaveBeenCalledWith('side-1', {
      modelRef: 'openai/changed',
      thinkingLevel: 'high',
    });
    expect(container.querySelector('button[aria-label="Side chat model"]')?.textContent).toBe('openai/changed');
  });

  it('sends an attachment-only draft through the shared composer payload', async () => {
    useSideChatStore.setState({
      drafts: {
        'side-1': {
          text: '',
          attachments: [{ type: 'document', name: 'notes.txt', mimeType: 'text/plain', size: 5, content: 'aGVsbG8=' }],
        },
      },
    });
    await renderConversation();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click();
    });

    expect(sendSideChatInput).toHaveBeenCalledWith('side-1', '', [{
      type: 'document',
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 5,
      data: 'aGVsbG8=',
    }]);
    expect(useSideChatStore.getState().drafts['side-1']).toEqual({ text: '', attachments: [] });
  });

  it('localizes side chat API errors by error code', async () => {
    useLocaleStore.setState({ language: 'zh' });
    sendSideChatInput.mockRejectedValueOnce(Object.assign(
      new Error('A side chat run is already active'),
      { body: { code: 'CONFLICT' } },
    ));
    await renderConversation();
    const textarea = await typeDraft('hello');

    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(container.textContent).toContain('此侧边对话正忙，请等待当前回复完成。');
    expect(container.textContent).not.toContain('A side chat run is already active');
  });

  it('translates the side chat pane controls and legacy default tab title', async () => {
    useLocaleStore.setState({ language: 'zh' });
    useSideChatStore.setState({
      panes: { parent: { open: true, activeId: 'side-1' } },
      tabs: [{ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' }],
      pendingCreate: null,
    });
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });

    expect(container.querySelector('aside')?.getAttribute('aria-label')).toBe('侧边对话');
    expect(container.querySelector('button')?.textContent).toBe('侧边对话');
    expect(container.querySelector('button[aria-label="新建侧边对话"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="收起侧边对话"]')).not.toBeNull();
    expect(container.querySelector('[data-side-chat-header]')?.classList.contains('border-b')).toBe(false);
    expect(container.querySelector('[data-side-chat-composer]')?.classList.contains('border-t')).toBe(false);
  });

  it('confirms before permanently closing a side chat', async () => {
    getSideChatMessages.mockResolvedValue([{ role: 'user', content: 'keep me', timestamp: 1 }]);
    useLocaleStore.setState({ language: 'zh' });
    useSideChatStore.setState({
      panes: { parent: { open: true, activeId: 'side-1' } },
      tabs: [{ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' }],
      pendingCreate: null,
    });
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="关闭侧边对话"]')?.click();
    });

    expect(document.body.textContent).toContain('结束这段临时对话？');
    expect(document.body.textContent).toContain('无法恢复');
    expect(useSideChatStore.getState().tabs).toHaveLength(1);
    expect(deleteSideChat).not.toHaveBeenCalled();

    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === '关闭侧边对话');
    await act(async () => confirm?.click());

    expect(useSideChatStore.getState().tabs).toHaveLength(0);
    expect(deleteSideChat).toHaveBeenCalledWith('side-1');
  });

  it('can remember not to ask before closing another side chat', async () => {
    getSideChatMessages.mockResolvedValue([{ role: 'user', content: 'keep me', timestamp: 1 }]);
    useSideChatStore.setState({
      panes: { parent: { open: true, activeId: 'side-1' } },
      tabs: [{ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' }],
      pendingCreate: null,
    });
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close side chat"]')?.click();
    });

    const checkbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      checkbox?.click();
    });
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Close side chat');
    await act(async () => confirm?.click());

    expect(localStorage.getItem('xopc:side-chat-close-confirm-disabled:v1')).toBe('true');

    useSideChatStore.getState().addTab({ id: 'side-2', parentConversationId: 'parent', title: 'Side chat' });
    await act(async () => {});
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close side chat"]')?.click();
    });

    expect(deleteSideChat).toHaveBeenLastCalledWith('side-2');
    expect(document.body.textContent).not.toContain('Close side chat?');
  });

  it('creates a new empty side chat from the top tab bar', async () => {
    useSideChatStore.setState({
      panes: { parent: { open: true, activeId: 'side-1' } },
      tabs: [{ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' }],
      pendingCreate: null,
    });
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });

    const create = container.querySelector<HTMLButtonElement>('button[aria-label="New side chat"]');
    await act(async () => {
      create?.click();
      await Promise.resolve();
    });

    expect(createSideChat).toHaveBeenCalledOnce();
    expect(createSideChat).toHaveBeenCalledWith('parent', []);
    expect(useSideChatStore.getState().tabs.map((tab) => tab.id)).toEqual(['side-1', 'side-2']);
  });

  async function flushAutoFocus() {
    await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  }

  function enableDesktopFocus() {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  }

  it('automatically creates and focuses a chat when the pane opens', async () => {
    enableDesktopFocus();
    useSideChatStore.getState().setOpen('parent', true);
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    await flushAutoFocus();
    expect(createSideChat).toHaveBeenCalledExactlyOnceWith('parent', []);
    expect(document.activeElement).toBe(container.querySelector('[role="textbox"]'));
  });

  it('restores and focuses the last selected chat without creating another', async () => {
    enableDesktopFocus();
    const store = useSideChatStore.getState();
    store.addTab({ id: 'side-1', parentConversationId: 'parent', title: 'First' });
    store.addTab({ id: 'side-2', parentConversationId: 'parent', title: 'Second' });
    store.setActive('side-1');
    store.setDraftText('side-1', 'unfinished question');
    store.setOpen('parent', false);
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    await act(async () => store.setOpen('parent', true));
    await flushAutoFocus();
    expect(createSideChat).not.toHaveBeenCalled();
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('unfinished question');
    expect(document.activeElement).toBe(container.querySelector('[role="textbox"]'));
  });

  it('offers a retry after automatic creation fails', async () => {
    createSideChat.mockRejectedValueOnce(new Error('try later'));
    useSideChatStore.getState().setOpen('parent', true);
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('try later');
    await act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Retry')?.click();
    });
    expect(createSideChat).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="textbox"]')).not.toBeNull();
  });

  it('reuses an in-flight creation after the pane is unmounted and reopened', async () => {
    let resolveCreation!: (value: Awaited<ReturnType<typeof createSideChat>>) => void;
    createSideChat.mockImplementationOnce(() => new Promise((resolve) => { resolveCreation = resolve; }));
    const store = useSideChatStore.getState();
    store.setOpen('parent', true);
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    await act(async () => { store.setOpen('parent', false); root.render(null); });
    store.setOpen('parent', true);
    await act(async () => {
      root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>);
    });
    expect(createSideChat).toHaveBeenCalledOnce();
    expect(container.querySelector('button[aria-label="New side chat"]')?.hasAttribute('disabled')).toBe(true);
    await act(async () => {
      resolveCreation({ id: 'side-2', parentConversationId: 'parent', context: { selections: [] } });
    });
    expect(container.querySelector('[role="textbox"]')).not.toBeNull();
    expect(useSideChatStore.getState().creatingRequests).toEqual({});
  });
  async function renderColumn() {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' });
    await act(async () => { root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" /></MemoryRouter>); });
  }

  it('retains reading content and the draft on expiry, replacing the tab only after a successful new chat', async () => {
    getSideChatMessages.mockResolvedValue([{ role: 'assistant', content: [{ type: 'text', text: 'useful answer' }], timestamp: 1 }]);
    await renderColumn();
    await typeDraft('keep my question');
    await act(async () => realtime.onExpiry?.({ event: 'expired', data: { reason: 'idle' } }));
    expect(container.textContent).toContain('Temporary chat ended');
    expect(container.textContent).toContain('useful answer');
    expect(container.querySelector('textarea')?.value).toBe('keep my question');
    expect(useSideChatStore.getState().tabs).toHaveLength(1);
    expect(sendSideChatInput).not.toHaveBeenCalled();
    const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'New chat with draft');
    createSideChat.mockRejectedValueOnce(new Error('try later'));
    await act(async () => create?.click());
    expect(container.querySelector('textarea')?.value).toBe('keep my question');
    expect(useSideChatStore.getState().tabs[0].id).toBe('side-1');
    await act(async () => create?.click());
    expect(useSideChatStore.getState().tabs.map((tab) => tab.id)).toEqual(['side-2']);
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('keep my question');
    expect(sendSideChatInput).not.toHaveBeenCalled();
  });

  it('restores the exact unsent draft when a send loses the expiry race', async () => {
    await renderConversation();
    const textarea = await typeDraft('  unfinished question  ');
    sendSideChatInput.mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 410, body: { code: 'EXPIRED', reason: 'idle' } }));
    await act(async () => { textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(container.textContent).toContain('Temporary chat ended');
    expect(container.querySelector('textarea')?.value).toBe('  unfinished question  ');
    expect(container.querySelector('[data-testid="message-thread"]')?.textContent ?? '').not.toContain('unfinished question');
  });

  it('keeps the ending warning after a failed extension and hides it after success', async () => {
    const view = await getSideChat('side-1');
    vi.mocked(getSideChat).mockResolvedValueOnce({ ...view, expiresAt: new Date(Date.now() + 4 * 60_000).toISOString() });
    vi.mocked(extendSideChat).mockRejectedValueOnce(new Error('offline'));
    await renderConversation();
    const extend = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Keep open');
    expect(extend).toBeDefined();
    await act(async () => extend?.click());
    expect(container.textContent).toContain('Please retry');
    expect(container.textContent).toContain('Keep open');
    vi.mocked(extendSideChat).mockResolvedValueOnce({ ...view, expiresAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString() });
    await act(async () => extend?.click());
    expect(container.textContent).toContain('Kept open for another 6 hours');
    expect(container.textContent).not.toContain('Keep open');
  });

  it('distinguishes an unavailable chat from a temporary connection failure', async () => {
    vi.mocked(getSideChat).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await renderColumn();
    await typeDraft('draft while offline');
    expect(container.textContent).toContain('Reconnecting');
    expect(useSideChatStore.getState().tabs[0].ended).toBeUndefined();
    vi.mocked(getSideChat).mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404, body: { ok: false, code: 'NOT_FOUND', error: 'Side chat not found' } }));
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(container.textContent).toContain('This temporary chat is no longer available');
    expect(container.querySelector('textarea')?.value).toBe('draft while offline');
    expect(useSideChatStore.getState().tabs).toHaveLength(1);
  });

  it('shows unavailable description rather than inactivity expiry when an active chat with messages returns NOT_FOUND', async () => {
    vi.mocked(getSideChatMessages).mockResolvedValueOnce([
      { role: 'user', content: [{ type: 'text', text: 'earlier question' }], timestamp: 1 },
      { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }], timestamp: 2 },
    ]);
    await renderColumn();
    expect(container.textContent).toContain('earlier answer');

    vi.mocked(getSideChat).mockRejectedValueOnce(
      Object.assign(new Error('gone'), { status: 404, body: { ok: false, code: 'NOT_FOUND', error: 'Side chat not found' } }),
    );
    await act(async () => { window.dispatchEvent(new Event('online')); });

    expect(container.textContent).toContain('This temporary chat is no longer available');
    expect(container.textContent).toContain('You can start a new side chat using the parent task.');
    expect(container.textContent).not.toContain('after a period of inactivity');
  });

  it('treats a bare proxy 404 (e.g. FRP reconnect) as a temporary disconnect and recovers on realtime reconnect', async () => {
    vi.useFakeTimers();
    try {
      await renderColumn();
      await typeDraft('keep draft across frp blip');
      vi.mocked(heartbeatSideChat).mockRejectedValueOnce(Object.assign(new Error('HTTP 404: Not Found'), { status: 404, body: {} }));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(container.textContent).toContain('Reconnecting');
      expect(container.textContent).not.toContain('This temporary chat is no longer available');
      expect(useSideChatStore.getState().tabs[0].ended).toBeUndefined();

      await act(async () => { window.dispatchEvent(new CustomEvent('gateway-realtime-connected')); });
      expect(container.textContent).not.toContain('Reconnecting');
      expect(container.querySelector('[role="textbox"]')?.textContent).toBe('keep draft across frp blip');
    } finally { vi.useRealTimers(); }
  });

  it('retries recovery automatically after a transient proxy 404 without waiting for the 30s heartbeat', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(getSideChat).mockRejectedValueOnce(Object.assign(new Error('HTTP 404: Not Found'), { status: 404, body: {} }));
      await renderColumn();
      expect(container.textContent).toContain('Reconnecting');
      expect(useSideChatStore.getState().tabs[0].ended).toBeUndefined();

      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(container.textContent).not.toContain('Reconnecting');
      expect(useSideChatStore.getState().tabs[0].ended).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it('does not permanently end the side chat when sending hits a bare proxy 404', async () => {
    sendSideChatInput.mockRejectedValueOnce(Object.assign(new Error('HTTP 404: Not Found'), { status: 404, body: {} }));
    await renderColumn();
    const textarea = await typeDraft('retry this message');
    await act(async () => textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(container.textContent).not.toContain('This temporary chat is no longer available');
    expect(useSideChatStore.getState().tabs[0].ended).toBeUndefined();
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('retry this message');
  });

  it('recovers waiting questions on reload and does not delete when the page is hidden', async () => {
    const view = await getSideChat('side-1');
    vi.mocked(getSideChat).mockResolvedValueOnce({ ...view, status: 'waiting-input', runId: 'run-waiting', clarification: { requestId: 'question-1', kind: 'input', question: 'Which option?', choiceDetails: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } });
    await renderColumn();
    expect(container.textContent).toContain('Which option?');
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(deleteSideChat).not.toHaveBeenCalled();
    expect(useSideChatStore.getState().tabs[0].runId).toBe('run-waiting');
  });

  it('retains the draft when collapsing and reopening the sidebar', async () => {
    await renderColumn();
    await typeDraft('read this later');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')?.click());
    expect(deleteSideChat).not.toHaveBeenCalled();
    await act(async () => useSideChatStore.getState().setOpen('parent', true));
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('read this later');
  });

  it('shows the ended state when a heartbeat finds an expired session and stops polling', async () => {
    vi.useFakeTimers();
    try {
      await renderColumn();
      vi.mocked(heartbeatSideChat).mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 410, body: { code: 'EXPIRED', reason: 'waiting' } }));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(container.textContent).toContain('ended while waiting');
      const calls = vi.mocked(heartbeatSideChat).mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(vi.mocked(heartbeatSideChat).mock.calls.length).toBe(calls);
    } finally { vi.useRealTimers(); }
  });

  it('restores a failed send even if the user collapsed the sidebar while it was in flight', async () => {
    let reject!: (error: Error) => void;
    sendSideChatInput.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await renderColumn();
    const textarea = await typeDraft('do not lose this');
    await act(async () => textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await act(async () => root.render(null));
    await act(async () => reject(new Error('network failed')));
    expect(useSideChatStore.getState().drafts['side-1']).toEqual({ text: 'do not lose this', attachments: [] });
    expect(useSideChatStore.getState().readings['side-1'].messages).toEqual([]);
  });

  it('removes an unaccepted optimistic message when expiry arrives before the send response', async () => {
    let reject!: (error: Error) => void;
    sendSideChatInput.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await renderColumn();
    const textarea = await typeDraft('pending question');
    await act(async () => textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await act(async () => realtime.onExpiry?.({ event: 'expired', data: { reason: 'idle' } }));
    await act(async () => reject(Object.assign(new Error('expired'), { status: 410 })));
    expect(container.querySelector('textarea')?.value).toBe('pending question');
    expect(container.querySelector('[data-testid="message-thread"]')?.textContent ?? '').not.toContain('pending question');
  });

  it('preserves background side chat subscriptions and drafts while a file tab is active', async () => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat', runId: 'run-1' });
    useSideChatStore.getState().setDraftText('side-1', 'side draft');
    useRightWorkspaceStore.getState().openFile({ path: 'report.md', conversationId: 'parent' }, 'parent');
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded visible={false} /></MemoryRouter>));
    expect(realtime.onEvent).not.toBeNull();
    expect(container.querySelector('[data-testid="message-thread"]')).toBeNull();
    await act(async () => dispatchFillChatComposer('main chat replacement'));
    expect(useSideChatStore.getState().drafts['side-1'].text).toBe('side draft');
    await act(async () => realtime.onEvent?.({ event: 'run_end', data: {} }));
    expect(useSideChatStore.getState().tabs.find((tab) => tab.id === 'side-1')?.runId).toBeUndefined();
    expect(useRightWorkspaceStore.getState().panes.parent.tabs).toHaveLength(2);
  });

  it('keeps an embedded side chat and its draft when stopping and closing fails', async () => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' });
    useSideChatStore.getState().setDraftText('side-1', 'keep me');
    localStorage.setItem('xopc:side-chat-close-confirm-disabled:v1', 'true');
    deleteSideChat.mockRejectedValueOnce(new Error('offline'));
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded /></MemoryRouter>));
    await act(async () => window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: 'side-1' })));
    expect(useSideChatStore.getState().tabs.some((tab) => tab.id === 'side-1')).toBe(true);
    expect(useSideChatStore.getState().drafts['side-1'].text).toBe('keep me');
    expect(container.textContent).toContain('offline');
  });


  it.each([
    ['clientInstanceId is required', '侧边对话缺少客户端标识，请更新桌面端后重试。'],
    ['selections must be an array', '侧边对话请求无效。 selections must be an array'],
  ])('shows the request failure instead of reconnecting: %s', async (detail, expected) => {
    useLocaleStore.setState({ language: 'zh' });
    vi.mocked(getSideChat).mockRejectedValueOnce(Object.assign(new Error(detail), {
      status: 400, body: { code: 'INVALID_REQUEST', error: detail },
    }));
    await renderConversation();
    expect(container.textContent).toContain(expected);
    expect(container.textContent).not.toContain('连接暂时中断');
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    expect(container.textContent).not.toContain(expected);
  });

  it('still reconnects after a transport failure and clears the notice after recovery', async () => {
    vi.mocked(getSideChat).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await renderConversation();
    expect(container.textContent).toContain('Connection interrupted');
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    expect(container.textContent).not.toContain('Connection interrupted');
  });

  it('lets the user close a local tab after deletion fails without discarding the draft first', async () => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat', runId: 'run-1' });
    useSideChatStore.getState().setDraftText('side-1', 'keep me');
    deleteSideChat.mockRejectedValueOnce(Object.assign(new Error('clientInstanceId is required'), {
      status: 400, body: { code: 'INVALID_REQUEST', error: 'clientInstanceId is required' },
    }));
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded /></MemoryRouter>));
    await act(async () => window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: 'side-1' })));
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Close side chat' || button.textContent === 'Stop and close');
    expect(confirm).toBeDefined();
    await act(async () => confirm?.click());
    expect(useSideChatStore.getState().drafts['side-1'].text).toBe('keep me');
    expect(container.textContent).toContain('Operations on the server may continue.');
    const closeLocal = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Close tab only');
    expect(closeLocal).toBeDefined();
    await act(async () => closeLocal?.click());
    expect(useSideChatStore.getState().tabs).toHaveLength(0);
    expect(useSideChatStore.getState().drafts['side-1']).toBeUndefined();
    expect(useRightWorkspaceStore.getState().panes.parent.tabs.some(tab => tab.id === 'side:side-1')).toBe(false);
    expect(deleteSideChat).toHaveBeenCalledTimes(1);
    expect(useRightWorkspaceStore.getState().notices.parent).toBeFalsy();
  });

  it('retries closing after a delete failure', async () => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' });
    localStorage.setItem('xopc:side-chat-close-confirm-disabled:v1', 'true');
    deleteSideChat.mockRejectedValueOnce(new Error('offline'));
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded /></MemoryRouter>));
    await act(async () => window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: 'side-1' })));
    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry closing');
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(deleteSideChat).toHaveBeenCalledTimes(2);
    expect(useSideChatStore.getState().tabs).toHaveLength(0);
    expect(container.textContent).not.toContain('offline');
  });


  it.each([
    [404, { ok: false, code: 'NOT_FOUND', error: 'Side chat not found' }],
    [410, { ok: false, code: 'EXPIRED', error: 'Side chat expired' }],
  ])('clears the close error when retry finds the side chat already gone (%s)', async (status, body) => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' });
    localStorage.setItem('xopc:side-chat-close-confirm-disabled:v1', 'true');
    deleteSideChat.mockRejectedValueOnce(new Error('offline'));
    deleteSideChat.mockRejectedValueOnce(Object.assign(new Error('gone'), { status, body }));
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded /></MemoryRouter>));
    await act(async () => window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: 'side-1' })));
    const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry closing');
    await act(async () => retry?.click());
    expect(useSideChatStore.getState().tabs).toHaveLength(0);
    expect(container.textContent).not.toContain('offline');
    expect(useRightWorkspaceStore.getState().notices.parent).toBeFalsy();
  });

  it('keeps the local tab when closing fails with a bare proxy 404', async () => {
    useSideChatStore.getState().addTab({ id: 'side-1', parentConversationId: 'parent', title: 'Side chat' });
    localStorage.setItem('xopc:side-chat-close-confirm-disabled:v1', 'true');
    deleteSideChat.mockRejectedValueOnce(Object.assign(new Error('HTTP 404: Not Found'), { status: 404, body: {} }));
    await act(async () => root.render(<MemoryRouter><SideChatColumn parentConversationId="parent" embedded /></MemoryRouter>));
    await act(async () => window.dispatchEvent(new CustomEvent('workspace-close-sidechat', { detail: 'side-1' })));
    expect(useSideChatStore.getState().tabs).toHaveLength(1);
    expect(container.textContent).toContain('Retry closing');
  });

  it('renders an actionable provider setup banner when a side chat run fails due to missing provider credentials', async () => {
    useLocaleStore.setState({ language: 'zh' });
    await renderConversation();
    const textarea = await typeDraft('hello');
    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      realtime.onEvent?.({
        event: 'error',
        data: {
          payload: {
            message: JSON.stringify({
              kind: 'provider_setup_required',
              code: 'provider_setup_required',
              provider: 'github-copilot',
              deepLink: '/settings/capabilities/models',
              message: 'No API key found for github-copilot. Use /login See: /Applications/xopc.app/docs/providers.md',
            }),
          },
        },
      });
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('github-copilot');
    expect(alert?.textContent).not.toContain('provider_setup_required');
  });

  it('renders an executing agent selector in the composer and switches to an external agent', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/parent']}>
          <SideChatConversation
            sideChatId="side-1"
            token="tok-1"
            onRunIdChange={() => {}}
            parentConversationId="parent"
          />
        </MemoryRouter>,
      );
    });
    await act(async () => { await Promise.resolve(); });

    const trigger = container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]');
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain('Assistant');
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Side chat model"]')?.dataset.externalAgentId).toBe('');

    await act(async () => { trigger?.click(); });
    const agyOption = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"] button')]
      .find((button) => button.textContent?.includes('Antigravity'));
    expect(agyOption).toBeDefined();

    await act(async () => { agyOption?.click(); });

    expect(updateSideChatConfig).toHaveBeenCalledWith('side-1', { agentId: 'agy-1' });
    expect(container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]')?.textContent).toContain('Antigravity');
    const modelButton = container.querySelector<HTMLButtonElement>('button[aria-label="Side chat model"]');
    expect(modelButton?.textContent).toBe('gemini-4-neon');
    expect(modelButton?.dataset.externalAgentId).toBe('agy-1');

    const input = await typeDraft('ask antigravity');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]')?.disabled).toBe(true);
  });

  it('steers directly on Enter while running and keeps pre-steer deltas before the steered user bubble', async () => {
    sendSideChatInput
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next' })
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'steer' });
    await renderConversation();

    const input = await typeDraft('first question');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      realtime.onEvent?.({ event: 'assistant_delta', data: { payload: { messageId: 'm1', delta: 'part 1 ' } } });
    });

    await typeDraft('steer to B');
    const steerButton = container.querySelector<HTMLButtonElement>('button[aria-label="Steer current reply"]');
    expect(steerButton).not.toBeNull();

    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    expect(sendSideChatInput).toHaveBeenNthCalledWith(2, 'side-1', 'steer to B', [], {
      delivery: 'steer',
      clientMessageId: expect.any(String),
    });
    const steerClientId = (sendSideChatInput.mock.calls[1] as unknown[])[3] as { clientMessageId: string };
    expect(input?.textContent).toBe('');

    // Trailing delta from the first step still updates the bubble above the pending steer.
    await act(async () => {
      realtime.onEvent?.({ event: 'assistant_delta', data: { payload: { messageId: 'm1', delta: 'tail' } } });
    });
    expect(container.querySelector('[data-testid="message-thread"]')?.textContent).toBe(
      'first question\npart 1 tail\nsteer to B',
    );

    // Once the server confirms the steered user_message, subsequent deltas start a new assistant bubble.
    await act(async () => {
      realtime.onEvent?.({
        event: 'user_message',
        data: {
          payload: {
            message: {
              role: 'user',
              content: 'steer to B',
              metadata: { steered: true, clientMessageId: steerClientId.clientMessageId },
              timestamp: Date.now(),
            },
          },
        },
      });
      realtime.onEvent?.({ event: 'assistant_delta', data: { payload: { messageId: 'm2', delta: 'answer B' } } });
    });
    expect(container.querySelector('[data-testid="message-thread"]')?.textContent).toBe(
      'first question\npart 1 tail\nsteer to B\nanswer B',
    );
  });

  it('restores the draft without ending the active run when a steer request fails', async () => {
    sendSideChatInput
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next' })
      .mockRejectedValueOnce(Object.assign(new Error('text only'), { status: 400, body: { code: 'INVALID_REQUEST', error: 'text only' } }));
    await renderConversation();

    const input = await typeDraft('first question');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await typeDraft('failed steer');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Steer current reply"]')?.click();
      await Promise.resolve();
    });

    expect(input?.textContent).toBe('failed steer');
    expect(container.querySelector('button[aria-label="Abort"]')).not.toBeNull();
    expect(container.textContent).toContain('text only');
  });

  it('cycles previously sent user messages with ArrowUp/ArrowDown like main chat and restores the stashed draft', async () => {
    getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: 'first prompt' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'first reply' }] },
      { role: 'user', content: [{ type: 'text', text: 'second prompt' }] },
      { role: 'user', content: [{ type: 'text', text: 'second prompt' }] },
    ]);
    await renderConversation();

    const input = await typeDraft('unsent draft');
    expect(input).not.toBeNull();

    const pressKey = async (key: string, init: KeyboardEventInit = {}) => {
      let event!: KeyboardEvent;
      await act(async () => {
        event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        input?.dispatchEvent(event);
      });
      return event;
    };

    const setCaret = (offset: number) => {
      const textNode = input?.firstChild;
      const range = document.createRange();
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        range.setStart(textNode, offset);
        range.collapse(true);
      } else if (input) {
        range.setStart(input, 0);
        range.collapse(true);
      }
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    };

    // Caret not at offset 0 -> ArrowUp must not hijack cursor navigation.
    setCaret('unsent draft'.length);
    const ignored = await pressKey('ArrowUp');
    expect(ignored.defaultPrevented).toBe(false);
    expect(input?.textContent).toBe('unsent draft');

    // Caret at offset 0 -> ArrowUp enters history walk (consecutive duplicates collapsed).
    setCaret(0);
    const up1 = await pressKey('ArrowUp');
    expect(up1.defaultPrevented).toBe(true);
    expect(input?.textContent).toBe('second prompt');

    const up2 = await pressKey('ArrowUp');
    expect(up2.defaultPrevented).toBe(true);
    expect(input?.textContent).toBe('first prompt');

    // Past oldest stays pinned at oldest and still prevents default.
    const up3 = await pressKey('ArrowUp');
    expect(up3.defaultPrevented).toBe(true);
    expect(input?.textContent).toBe('first prompt');

    const down1 = await pressKey('ArrowDown');
    expect(down1.defaultPrevented).toBe(true);
    expect(input?.textContent).toBe('second prompt');

    // Stepping down past newest restores the stashed draft.
    const down2 = await pressKey('ArrowDown');
    expect(down2.defaultPrevented).toBe(true);
    expect(input?.textContent).toBe('unsent draft');

    // Walking is now cleared; further ArrowDown does nothing.
    const down3 = await pressKey('ArrowDown');
    expect(down3.defaultPrevented).toBe(false);

    // IME composition must not trigger history walk.
    setCaret(0);
    const imeUp = await pressKey('ArrowUp', { isComposing: true });
    expect(imeUp.defaultPrevented).toBe(false);
    expect(input?.textContent).toBe('unsent draft');
  });

  it('keeps active history walk across streaming deltas, clears walk on typing, and excludes failed sends', async () => {
    sendSideChatInput
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next' })
      .mockRejectedValueOnce(new Error('network down'));
    await renderConversation();

    const input = await typeDraft('sent once');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(input?.textContent).toBe('');

    // Start walking while assistant is streaming.
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(input?.textContent).toBe('sent once');

    // Assistant deltas must not reset the active walk.
    await act(async () => {
      realtime.onEvent?.({ event: 'assistant_delta', data: { payload: { messageId: 'm1', delta: 'streaming...' } } });
    });
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(input?.textContent).toBe('');

    // Recall again, then edit manually: typing clears the walk so ArrowDown does not wipe edits.
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(input?.textContent).toBe('sent once');
    await typeDraft('sent once edited');
    let downAfterEdit!: KeyboardEvent;
    await act(async () => {
      downAfterEdit = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      input?.dispatchEvent(downAfterEdit);
    });
    expect(downAfterEdit.defaultPrevented).toBe(false);
    expect(input?.textContent).toBe('sent once edited');

    // A failed steer restores the draft and does not pollute history with the failed prompt.
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(input?.textContent).toBe('sent once edited');
    await typeDraft('');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    });
    expect(input?.textContent).toBe('sent once');
  });

  it('centers messages and composer within the shared chat max-width frame for wide/fullscreen panes', async () => {
    await renderConversation();

    const viewport = container.querySelector('[data-side-chat-scroll-viewport]');
    const messageFrame = container.querySelector('[data-side-chat-message-frame]');
    const composerFrame = container.querySelector('[data-side-chat-composer-frame]');

    expect(viewport?.classList.contains('chat-messages--wide-viewport')).toBe(true);
    expect(messageFrame?.className).toContain('mx-auto');
    expect(messageFrame?.className).toContain('max-w-[var(--max-width-chat-frame)]');
    expect(composerFrame?.className).toContain('mx-auto');
    expect(composerFrame?.className).toContain('max-w-[calc(var(--max-width-chat-frame)+14px)]');
  });

  it('shows a floating top-right save pill only when messages exist and keeps top/bottom edge fades', async () => {
    await renderConversation();

    const shell = container.querySelector('[data-side-chat-shell]');
    const viewport = container.querySelector<HTMLDivElement>('[data-side-chat-scroll-viewport]');
    const bottomFade = container.querySelector('.chat-composer-bottom-fade');
    const dock = container.querySelector<HTMLDivElement>('[data-side-chat-composer-dock]');
    const scrollToBottomDock = dock?.querySelector('[data-scroll-to-bottom-dock]');

    expect(shell).not.toBeNull();
    expect(container.querySelector('[data-side-chat-toolbar]')).toBeNull();
    expect(container.querySelector('.side-chat-top-fade')).not.toBeNull();
    expect(viewport?.hasAttribute('data-app-chat-scroll')).toBe(false);
    expect(viewport?.style.paddingBottom).toBe('16px');
    expect(viewport?.style.scrollPaddingBottom).toBe('16px');
    expect(bottomFade).not.toBeNull();
    expect(dock?.classList.contains('absolute')).toBe(true);
    expect(scrollToBottomDock?.className).toContain('-translate-y-full');

    getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] },
    ]);
    await renderConversation();

    const toolbar = container.querySelector('[data-side-chat-toolbar]');
    expect(toolbar?.classList.contains('absolute')).toBe(true);
    expect(toolbar?.classList.contains('border-b')).toBe(false);
    expect(toolbar?.classList.contains('inset-x-0')).toBe(false);
    expect(container.querySelector('.side-chat-top-fade')).not.toBeNull();

    await act(async () => realtime.onExpiry?.({ event: 'expired', data: { reason: 'idle' } }));
    expect(container.querySelector('[data-side-chat-toolbar]')).toBeNull();
    expect(container.querySelector('.side-chat-top-fade')).not.toBeNull();
  });

  it('queues follow-up messages while running via Queue button and Cmd+Enter, supports edit/remove/steer, and syncs realtime updates', async () => {
    const makeView = (overrides: Record<string, unknown> = {}) => ({
      id: 'side-1',
      parentConversationId: 'parent',
      clientInstanceId: 'tab-1',
      status: 'running',
      runId: 'run-1',
      createdAt: new Date(0).toISOString(),
      lastActiveAt: new Date(0).toISOString(),
      expiresAt: null,
      messageCount: 1,
      pendingFollowUps: [],
      queuePaused: false,
      context: {
        parentConversationId: 'parent',
        parentTranscriptId: 'parent-id',
        parentMessageCount: 0,
        createdAt: new Date(0).toISOString(),
        selections: [],
        contentHash: 'hash',
      },
      config: { agentId: 'main', modelRef: 'openai/test', thinkingLevel: 'medium' },
      ...overrides,
    });

    const fu1 = {
      id: 'fu-1',
      clientMessageId: 'cm-fu-1',
      content: 'queued follow up 1',
      version: 1,
      status: 'queued' as const,
      createdAt: new Date(0).toISOString(),
    };
    const fu2 = {
      id: 'fu-2',
      clientMessageId: 'cm-fu-2',
      content: 'queued follow up 2',
      version: 1,
      status: 'queued' as const,
      createdAt: new Date(0).toISOString(),
    };

    sendSideChatInput
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next' })
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next', queued: true, inputId: 'fu-1', sideChat: makeView({ pendingFollowUps: [fu1] }) })
      .mockResolvedValueOnce({ runId: 'run-1', delivery: 'next', queued: true, inputId: 'fu-2', sideChat: makeView({ pendingFollowUps: [fu1, fu2] }) });
    pauseSideChatQueue.mockResolvedValue(makeView({ pendingFollowUps: [fu1, fu2], queuePaused: true }));
    resumeSideChatQueue.mockResolvedValue(makeView({ pendingFollowUps: [{ ...fu1, content: 'queued follow up 1 edited', version: 2 }, fu2], queuePaused: false }));
    updateSideChatFollowUp.mockResolvedValue(makeView({ pendingFollowUps: [{ ...fu1, content: 'queued follow up 1 edited', version: 2 }, fu2], queuePaused: true }));
    steerSideChatFollowUp.mockResolvedValue({
      runId: 'run-1',
      delivery: 'steer',
      sideChat: makeView({ pendingFollowUps: [fu2] }),
    });
    removeSideChatFollowUp.mockResolvedValue(makeView({ pendingFollowUps: [] }));

    await renderConversation();
    const input = await typeDraft('first question');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    // Queue first follow-up via toolbar Queue button.
    await typeDraft('queued follow up 1');
    const queueBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add to follow-up queue"]');
    expect(queueBtn).not.toBeNull();
    await act(async () => {
      queueBtn?.click();
      await Promise.resolve();
    });
    expect(sendSideChatInput).toHaveBeenNthCalledWith(2, 'side-1', 'queued follow up 1', [], {
      delivery: 'next',
      clientMessageId: expect.any(String),
    });
    expect(input?.textContent).toBe('');
    expect(container.querySelector('[data-follow-up-id="fu-1"]')?.textContent).toContain('queued follow up 1');

    // Queue second follow-up via Cmd+Enter shortcut.
    await typeDraft('queued follow up 2');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(sendSideChatInput).toHaveBeenNthCalledWith(3, 'side-1', 'queued follow up 2', [], {
      delivery: 'next',
      clientMessageId: expect.any(String),
    });
    expect(container.querySelectorAll('[data-follow-up-id]').length).toBe(2);

    // Edit first follow-up: pauses queue, loads text into composer, saves edit, restores stashed draft, resumes queue.
    await typeDraft('unsent compose draft');
    const editBtn = container.querySelector<HTMLButtonElement>('[data-follow-up-id="fu-1"] button[aria-label="Edit message"]');
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn?.click();
      await Promise.resolve();
    });
    expect(pauseSideChatQueue).toHaveBeenCalledWith('side-1');
    expect(container.querySelector('[data-composer-edit-banner="followUp"]')).not.toBeNull();
    expect(input?.textContent).toBe('queued follow up 1');

    await typeDraft('queued follow up 1 edited');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(updateSideChatFollowUp).toHaveBeenCalledWith('side-1', 'fu-1', {
      version: 1,
      content: 'queued follow up 1 edited',
      attachments: [],
    });
    expect(resumeSideChatQueue).toHaveBeenCalledWith('side-1');
    expect(container.querySelector('[data-composer-edit-banner="followUp"]')).toBeNull();
    expect(input?.textContent).toBe('unsent compose draft');

    // Steer first follow-up now.
    const steerRowBtn = container.querySelector<HTMLButtonElement>('[data-follow-up-id="fu-1"] button[aria-label="Steer"]');
    await act(async () => {
      steerRowBtn?.click();
      await Promise.resolve();
    });
    expect(steerSideChatFollowUp).toHaveBeenCalledWith('side-1', 'fu-1', 2);

    // Remove remaining follow-up.
    const removeRowBtn = container.querySelector<HTMLButtonElement>('[data-follow-up-id="fu-2"] button[aria-label="Remove from queue"]');
    await act(async () => {
      removeRowBtn?.click();
      await Promise.resolve();
    });
    expect(removeSideChatFollowUp).toHaveBeenCalledWith('side-1', 'fu-2', 1);
    expect(container.querySelectorAll('[data-follow-up-id]').length).toBe(0);

    // Realtime 'updated' event while idle & paused shows paused queue banner and Resume button.
    await act(async () => {
      realtime.onExpiry?.({
        event: 'updated',
        data: {
          sideChat: makeView({
            status: 'idle',
            runId: undefined,
            pendingFollowUps: [fu2],
            queuePaused: true,
          }),
        },
      });
    });
    const resumeBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Resume'));
    expect(resumeBtn).toBeDefined();
    resumeSideChatQueue.mockResolvedValueOnce(makeView({ status: 'running', runId: 'run-2', pendingFollowUps: [], queuePaused: false }));
    await act(async () => {
      resumeBtn?.click();
      await Promise.resolve();
    });
    expect(resumeSideChatQueue).toHaveBeenCalledTimes(2);
    expect(container.querySelector('button[aria-label="Abort"]')).not.toBeNull();
  });

});

// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sideChatAgentId: 'main',
  getSideChatMessages: vi.fn(async () => [] as unknown[]),
  sendSideChatInput: vi.fn(async () => ({ runId: 'run-1', delivery: 'next' as const })),
  fetchChatAgents: vi.fn(async () => ({
    defaultId: 'main',
    items: [
      { id: 'main', name: 'Main' },
      { id: 'coder', name: 'Coder' },
      { id: 'agy-1', name: 'Antigravity', execution: 'agy' as const },
    ],
  })),
  externalRuntimeCommands: [
    { name: 'dingtalk-doc', description: 'DingTalk docs workflow', source: 'command' as const },
    { name: 'review-agent', description: 'Review diff skill', source: 'skill' as const },
  ],
  fetchAgentRuntimeModelsCached: vi.fn(async () => ({
    runtimeKind: 'agy' as const,
    runtimeLabel: 'Antigravity',
    status: 'ready' as const,
    defaultModel: 'gemini-4-neon',
    models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'agy' }],
    commands: [
      { name: 'dingtalk-doc', description: 'DingTalk docs workflow', source: 'command' as const },
      { name: 'review-agent', description: 'Review diff skill', source: 'skill' as const },
    ],
  })),
  fetchCommandsCached: vi.fn(async () => [
    { id: 'new', name: 'new', description: 'New session', category: 'session', acceptsArgs: false, acceptsContext: false },
  ]),
  getChatSkillsCached: vi.fn(async () => ({
    skills: [
      {
        name: 'code-review',
        description: 'Review code changes',
        source: 'workspace',
        availableForCurrentAgent: true,
      },
    ],
  })),
  listWorkspaceDir: vi.fn(async () => [
    { id: 'f1', name: 'app.ts', path: 'src/app.ts', isDirectory: false, revision: 'r1' },
    { id: 'f2', name: 'Meeting Notes.md', path: 'docs/Meeting Notes.md', isDirectory: false, revision: 'r2' },
  ]),
  searchWorkspaceFiles: vi.fn(async (query: string) => {
    const all = [
      { id: 'f1', name: 'app.ts', path: 'src/app.ts', isDirectory: false, revision: 'r1' },
      { id: 'f2', name: 'Meeting Notes.md', path: 'docs/Meeting Notes.md', isDirectory: false, revision: 'r2' },
    ];
    return all.filter((entry) => entry.path.toLowerCase().includes(query.toLowerCase()));
  }),
  listNotes: vi.fn(async () => []),
  listSessions: vi.fn(async () => ({ sessions: [] })),
  fetchManagedDevices: vi.fn(async () => []),
}));

vi.mock('@/features/side-chat/side-chat-api', () => ({
  abortSideChat: vi.fn(),
  answerSideChatClarification: vi.fn(),
  createSideChat: vi.fn(),
  deleteSideChat: vi.fn(),
  getSideChat: vi.fn(async () => ({
    id: 'side-1',
    parentConversationId: 'parent-conv',
    clientInstanceId: 'tab-1',
    status: 'idle',
    createdAt: new Date(0).toISOString(),
    lastActiveAt: new Date(0).toISOString(),
    expiresAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
    messageCount: 0,
    context: {
      parentConversationId: 'parent-conv',
      parentTranscriptId: 'parent-t1',
      parentMessageCount: 0,
      createdAt: new Date(0).toISOString(),
      selections: [],
      contentHash: 'hash',
    },
    config: { agentId: mocks.sideChatAgentId, modelRef: 'openai/test', thinkingLevel: 'medium' },
  })),
  getSideChatMessages: mocks.getSideChatMessages,
  heartbeatSideChat: vi.fn(),
  pauseSideChatQueue: vi.fn(),
  promoteSideChat: vi.fn(),
  removeSideChatFollowUp: vi.fn(),
  resumeSideChatQueue: vi.fn(),
  sendSideChatFollowUp: vi.fn(),
  steerSideChatFollowUp: vi.fn(),
  extendSideChat: vi.fn(),
  getSideChatClientInstanceId: () => 'tab-1',
  sendSideChatInput: mocks.sendSideChatInput,
  updateSideChatConfig: vi.fn(),
  updateSideChatFollowUp: vi.fn(),
}));

vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({
  fetchChatAgents: mocks.fetchChatAgents,
}));

vi.mock('@/features/chat/api/registry-api', () => ({
  fetchAgentRuntimeModelsCached: mocks.fetchAgentRuntimeModelsCached,
  getCachedExternalRuntimeCommandsSync: (agentId: string) => (agentId === 'agy-1' ? mocks.externalRuntimeCommands : undefined),
  subscribeExternalRuntimeModels: () => () => {},
}));

vi.mock('@/features/chat/palette/command-palette-api', () => ({
  addSkillToAgentAllowlist: vi.fn(),
  fetchCommandsCached: mocks.fetchCommandsCached,
  getChatSkillsCached: mocks.getChatSkillsCached,
}));

vi.mock('@/features/workspace/workspace-api', () => ({
  listWorkspaceDir: mocks.listWorkspaceDir,
  searchWorkspaceFiles: mocks.searchWorkspaceFiles,
  readWorkspaceFile: vi.fn(async () => ({ content: '' })),
}));

vi.mock('@/features/notes/notes-api', () => ({
  listNotes: mocks.listNotes,
  quickCapture: vi.fn(),
}));

vi.mock('@/features/sessions/session-api', () => ({
  listSessions: mocks.listSessions,
}));

vi.mock('@/features/endpoint-tools/management-api', () => ({
  fetchManagedDevices: mocks.fetchManagedDevices,
}));

vi.mock('@/features/chat/model/composer-model-config-control', () => ({
  ComposerModelConfigControl: () => null,
}));

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: vi.fn(() => () => {}),
}));

vi.mock('@/features/chat/messages/message-list', () => ({
  MessageList: ({ externalAgentId }: { externalAgentId?: string }) => (
    <div data-testid="message-thread" data-external-agent-id={externalAgentId ?? ''} />
  ),
}));

import { useSideChatStore } from '@/stores/side-chat-store';
import { SideChatConversation } from '../side-chat-column';

describe('SideChatConversation @file and skill pickers', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.sideChatAgentId = 'main';
    mocks.getSideChatMessages.mockResolvedValue([]);
    vi.stubGlobal('ResizeObserver', class {
      disconnect() {}
      observe() {}
      unobserve() {}
    });
    Element.prototype.scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    useSideChatStore.setState({ panes: {}, tabs: [], pendingCreate: null, creatingRequests: {}, drafts: {}, readings: {} });
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderConversation(token?: string) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/parent-conv']}>
          <SideChatConversation
            sideChatId="side-1"
            token={token}
            onRunIdChange={() => {}}
            parentConversationId="parent-conv"
          />
        </MemoryRouter>,
      );
    });
  }

  async function typeAndSetCaret(input: HTMLDivElement, text: string) {
    await act(async () => {
      input.textContent = text;
      const range = document.createRange();
      const node = input.firstChild;
      if (node && node.nodeType === Node.TEXT_NODE) {
        range.setStart(node, text.length);
      } else {
        range.setStart(input, 0);
      }
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('opens the slash palette for skills only, inserts /skill pill on Enter without submitting, and sends it', async () => {
    await renderConversation();
    const input = container.querySelector<HTMLDivElement>('[role="textbox"]')!;
    await typeAndSetCaret(input, '/code');

    await vi.waitFor(() => {
      expect(document.body.querySelector('[role="listbox"]')?.textContent).toContain('code-review');
    });

    // Slash commands and agent rows are disabled in SideChat.
    expect(mocks.fetchCommandsCached).not.toHaveBeenCalled();
    expect(mocks.getChatSkillsCached).toHaveBeenCalledWith('main', 'parent-conv');
    expect(document.body.querySelector('[role="listbox"]')?.textContent).not.toContain('New session');
    expect(document.body.querySelector('[role="listbox"]')?.textContent).not.toContain('Coder');

    // Pressing Enter selects the skill instead of submitting the draft.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).not.toHaveBeenCalled();
    expect(input.querySelector('[data-skill="code-review"]')).not.toBeNull();

    // Pressing Enter again submits the draft with the /skill: wire token.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).toHaveBeenCalledWith('side-1', '/skill:code-review', []);
  });

  it('opens the @ picker scoped to workspace files and skills, inserts @file wire tokens, and prioritizes picker arrows over history walk', async () => {
    mocks.getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: 'older prompt' }] },
    ]);
    await renderConversation();
    const input = container.querySelector<HTMLDivElement>('[role="textbox"]')!;
    await typeAndSetCaret(input, '@');

    await vi.waitFor(() => {
      const listbox = document.body.querySelector('[role="listbox"]');
      expect(listbox?.textContent).toContain('app.ts');
      expect(listbox?.textContent).toContain('Meeting Notes.md');
    });

    // Uses parentConversationId for workspace files and never queries notes/sessions/endpoints.
    expect(mocks.listWorkspaceDir).toHaveBeenCalledWith('', { conversationId: 'parent-conv', agentId: 'main' });
    expect(mocks.listNotes).not.toHaveBeenCalled();
    expect(mocks.listSessions).not.toHaveBeenCalled();
    expect(mocks.fetchManagedDevices).not.toHaveBeenCalled();

    // ArrowDown moves to the second file (path with spaces), without invoking history walk.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(input.textContent).toBe('@');

    // Enter inserts quoted @file:"docs/Meeting Notes.md" .
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).not.toHaveBeenCalled();
    expect(input.textContent).toBe('@file:"docs/Meeting Notes.md" ');

    // Submitting sends the @file token to the side-chat API.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).toHaveBeenCalledWith('side-1', '@file:"docs/Meeting Notes.md"', []);
  });

  it('supports external agent skill selection via / and @ consistently with main chat, rendering external skill pills', async () => {
    mocks.sideChatAgentId = 'agy-1';
    mocks.getSideChatMessages.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: '/dingtalk-doc existing' }] },
    ]);
    await renderConversation('tok-ext');

    // MessageList receives externalAgentId so sent messages render external pills.
    expect(container.querySelector('[data-testid="message-thread"]')?.getAttribute('data-external-agent-id')).toBe('agy-1');

    const input = container.querySelector<HTMLDivElement>('[role="textbox"]')!;
    // Typing `/` mid-sentence surfaces external runtime skills (including source="command" from Antigravity/Claude).
    await typeAndSetCaret(input, '帮我 /ding');

    await vi.waitFor(() => {
      expect(document.body.querySelector('[role="listbox"]')?.textContent).toContain('dingtalk-doc');
    });
    expect(document.body.querySelector('[role="listbox"]')?.textContent).not.toContain('code-review');
    expect(document.body.querySelector('[role="listbox"]')?.textContent).not.toContain('New session');

    // Selecting inserts leading `/<name> ` and renders it as an external skill pill.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).not.toHaveBeenCalled();
    expect(input.querySelector('[data-external-skill="dingtalk-doc"]')).not.toBeNull();

    // Pressing Enter submits the leading external skill prompt.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(mocks.sendSideChatInput).toHaveBeenCalledWith('side-1', '/dingtalk-doc 帮我', []);
  });
});

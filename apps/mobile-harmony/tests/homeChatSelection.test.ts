import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { isActiveMobileDestination, XopcMobileTabNavState } from '../entry/src/main/ets/common/mobileTabNavigation.ets';

const source = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
const methods = source.slice(
  source.indexOf('  private async restoreInitialChat('),
  source.indexOf('  private async openOrdinaryChat('),
);
const ensureOrdinaryRootMethod = source.slice(
  source.indexOf('  private async ensureOrdinaryRoot('),
  source.indexOf('  private closeSidebar('),
);
const placeDestination = source.slice(
  source.indexOf('  private placeDestination('),
  source.indexOf('  private updateTabStackMetrics('),
);
const visibleConversation = source.slice(
  source.indexOf('get visibleConversationId()'),
  source.indexOf('  @Computed get notesListVisible()'),
);
const compiled = ts.transpileModule(`class Home { ${visibleConversation} ${placeDestination} ${ensureOrdinaryRootMethod} ${methods} }`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const newSessionPreferencesStub = {
  read: vi.fn(async () => ({ version: 1, modelByAgent: {}, lastChatScope: { kind: 'none' } })),
  clearLastConversation: vi.fn(async () => ({ version: 1, modelByAgent: {}, lastChatScope: { kind: 'none' } })),
};
const gatewaySessionStub = {
  currentProfile: vi.fn(() => ({ gatewayId: 'gw-1', deviceId: 'dev-1' })),
  connectionRevision: vi.fn(() => 1),
};
const Home = new Function(
  'isActiveMobileDestination',
  'newSessionPreferences',
  'gatewaySession',
  `${compiled}; return Home;`,
)(isActiveMobileDestination, newSessionPreferencesStub, gatewaySessionStub);

const assistantRecord = { conversationId: 'assistant', displayName: 'Ada', state: 'ready' };

function setup() {
  const adaStack = {
    pushPath: vi.fn(),
    replacePath: vi.fn(),
    clear: vi.fn(),
    pop: vi.fn(),
    size: vi.fn(() => 0),
  };
  const conversationsStack = {
    pushPath: vi.fn(),
    replacePath: vi.fn(),
    clear: vi.fn(),
    pop: vi.fn(),
    size: vi.fn(() => 0),
  };
  const notesStack = {
    pushPath: vi.fn(),
    replacePath: vi.fn(),
    clear: vi.fn(),
    pop: vi.fn(),
    size: vi.fn(() => 0),
  };
  const home = Object.assign(new Home(), {
    tabNav: new XopcMobileTabNavState(),
    tabTopEntries: new Map<string, number>(),
    nextStackEntryId: 0,
    navigationRevision: 0,
    adaRequestRevision: 0,
    adaFocusRevision: 0,
    sessionChatRequestRevision: 0,
    sessionChatFocusRevision: 0,
    adaConversationId: '',
    adaRequestedDraft: '',
    adaChatReady: false,
    initialChatError: '',
    sessionChatId: '',
    ordinaryRootId: '',
    detailRoute: '',
    detailVisible: false,
    selectedTab: 'conversations',
    gatewayId: 'gw-1',
    ordinaryRootError: '',
    activeGatewayId: vi.fn(() => 'gw-1'),
    currentAssistantConversationId: vi.fn(() => home.assistant.record?.conversationId || home.adaConversationId || ''),
    rememberChatTab: vi.fn(),
    rememberOpenedOrdinarySession: vi.fn(async () => {}),
    chatRepository: {
      draft: vi.fn(async () => undefined),
      createRemembered: vi.fn(async () => 'draft-fallback-1'),
    },
    ensureOrdinaryRoot: vi.fn(async () => {}),
    disposed: false,
    layout: { reduceMotion: false },
    assistant: {
      record: null as typeof assistantRecord | null,
      refresh: vi.fn(async () => {}),
      openOrCreate: vi.fn(async () => {
        home.assistant.record = assistantRecord;
        return assistantRecord;
      }),
      error: '',
    },
    closeSidebar: vi.fn(),
    switchToAdaRoot: vi.fn(() => {
      home.selectedTab = 'ada';
      home.tabNav.selectedTab = 'ada';
      home.tabNav.clearTab('ada');
      adaStack.clear();
    }),
    adaStack,
    conversationsStack,
    notesStack,
    stackFor: (tab: string) => (tab === 'conversations' ? conversationsStack : tab === 'notes' ? notesStack : adaStack),
  });
  home.tabNav.selectedTab = 'conversations';
  return home;
}

describe('HarmonyOS home chat selection & state isolation', () => {
  it('loads the separate assistant conversation without leaving the conversation root', async () => {
    const home = setup();
    await home.restoreInitialChat();
    expect(home.assistant.refresh).toHaveBeenCalledBefore(home.assistant.openOrCreate);
    expect(home.adaConversationId).toBe('assistant');
    expect(home.adaChatReady).toBe(true);
    expect(home.selectedTab).toBe('conversations');
  });

  it('opens ordinary conversations at the root without pushing a detail or changing the assistant', async () => {
    const home = setup();
    await home.restoreInitialChat();

    home.openSessionChat('ordinary-a');
    expect(home.selectedTab).toBe('conversations');
    expect(home.adaConversationId).toBe('assistant');
    expect(home.ordinaryRootId).toBe('ordinary-a');
    expect(home.conversationsStack.clear).toHaveBeenCalledWith(false);
    expect(home.conversationsStack.pushPath).not.toHaveBeenCalled();
    expect(home.adaStack.pushPath).not.toHaveBeenCalled();

    home.openSessionChat('ordinary-b');
    expect(home.selectedTab).toBe('conversations');
    expect(home.adaConversationId).toBe('assistant');
    expect(home.ordinaryRootId).toBe('ordinary-b');
    expect(home.conversationsStack.replacePath).not.toHaveBeenCalled();
  });

  it('switches to AdaRoot instead of pushing session-chat when opening assistant conversation', async () => {
    const home = setup();
    await home.restoreInitialChat();
    home.openSessionChat('ordinary-a');
    home.openSessionChat('assistant');
    expect(home.switchToAdaRoot).toHaveBeenCalledOnce();
    expect(home.selectedTab).toBe('ada');
  });

  it('keeps only the selected stack’s top chat active even when the routes share a name and conversation', () => {
    const home = setup();
    home.selectedTab = 'notes';
    home.tabNav.selectedTab = 'notes';
    home.openConversationFromSearch('same-chat');
    const searchChat = home.tabNav.topRoute('notes');
    home.tabTopEntries.set('notes', searchChat.stackEntryId);
    expect(isActiveMobileDestination(home.selectedTab, home.tabTopEntries, searchChat.stackEntryId)).toBe(true);

    home.selectedTab = 'conversations';
    home.tabNav.selectedTab = 'conversations';
    home.openConversationFromSearch('same-chat');
    const otherChat = home.tabNav.topRoute('conversations');
    home.tabTopEntries.set('conversations', otherChat.stackEntryId);
    expect(isActiveMobileDestination(home.selectedTab, home.tabTopEntries, searchChat.stackEntryId)).toBe(false);
    expect(isActiveMobileDestination(home.selectedTab, home.tabTopEntries, otherChat.stackEntryId)).toBe(true);

    home.openConversationFromSearch('same-chat');
    const replacement = home.tabNav.topRoute('conversations');
    home.tabTopEntries.set('conversations', replacement.stackEntryId);
    expect(isActiveMobileDestination(home.selectedTab, home.tabTopEntries, otherChat.stackEntryId)).toBe(false);
    expect(isActiveMobileDestination(home.selectedTab, home.tabTopEntries, replacement.stackEntryId)).toBe(true);
  });

  it('promotes a pushed draft in place and restores the root when a conversation becomes unavailable', async () => {
    const home = setup();
    await home.restoreInitialChat();
    home.openSessionChat('previous-root');
    home.openConversationFromSearch('draft-1');
    home.detailRoute = 'session-chat';
    home.detailVisible = true;
    const route = home.tabNav.topRoute('conversations');
    home.tabTopEntries.set('conversations', route.stackEntryId);

    home.promoteSessionChatDraft('draft-1', 'persisted-1', route);
    expect(route.itemId).toBe('persisted-1');
    expect(home.sessionChatId).toBe('persisted-1');
    expect(home.conversationsStack.pop).not.toHaveBeenCalled();

    home.conversationsStack.size.mockReturnValue(1);
    home.onSessionChatUnavailable('persisted-1');
    expect(home.conversationsStack.pop).toHaveBeenCalledOnce();
    expect(home.sessionChatId).toBe('');
    expect(home.ordinaryRootId).toBe('');
    expect(home.ensureOrdinaryRoot).toHaveBeenCalledOnce();
    expect(home.selectedTab).toBe('conversations');

    home.detailRoute = '';
    home.detailVisible = false;
    home.ensureOrdinaryRoot.mockClear();
    home.openSessionChat('root-1');
    home.onSessionChatUnavailable('root-1');
    expect(home.ordinaryRootId).toBe('');
    expect(home.ensureOrdinaryRoot).toHaveBeenCalledOnce();
    expect(home.adaConversationId).toBe('assistant');
    expect(newSessionPreferencesStub.clearLastConversation).toHaveBeenCalledWith('gw-1', 'root-1');
  });

  it('restores lastConversation in ensureOrdinaryRoot without creating a draft, and falls back when empty', async () => {
    const home = setup();
    delete home.ensureOrdinaryRoot;
    newSessionPreferencesStub.read.mockResolvedValueOnce({
      version: 1,
      modelByAgent: {},
      lastChatScope: { kind: 'none' },
      lastConversation: { id: 'conv-last-1', title: 'Previous Chat', agentId: 'main' },
    });

    await home.ensureOrdinaryRoot();
    expect(home.ordinaryRootId).toBe('conv-last-1');
    expect(home.chatRepository.createRemembered).not.toHaveBeenCalled();

    // Without a remembered conversation, ensureOrdinaryRoot falls back to creating a draft.
    home.ordinaryRootId = '';
    newSessionPreferencesStub.read.mockResolvedValueOnce({
      version: 1,
      modelByAgent: {},
      lastChatScope: { kind: 'none' },
    });
    await home.ensureOrdinaryRoot();
    expect(home.ordinaryRootId).toBe('draft-fallback-1');
    expect(home.chatRepository.createRemembered).toHaveBeenCalledOnce();
  });
});

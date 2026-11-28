// @vitest-environment jsdom
import {
  assertRenderBudget,
  budgetCeiling,
  COMMIT_FLOOR,
  createReactRenderProbe,
  evaluateRenderBudget,
  RENDER_FLOOR,
} from '@/test-utils/react-render-probe';

import { act, memo, useCallback, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribeRealtimeTopicMock = vi.fn();
const apiFetchMock = vi.fn();

vi.mock('@/features/extensions/extension-provider', () => ({ useUiExtensions: () => [] }));
vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (...args: unknown[]) => subscribeRealtimeTopicMock(...args),
}));
vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import type { WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { ChatAgentSelector } from '@/features/chat/agent-selection/chat-agent-selector';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ComposerToolbar } from '@/features/chat/composer/composer-toolbar';
import { AssistantStepsBlock } from '@/features/chat/messages/assistant-steps-block';
import type { AssistantTurnWorkLogPresentation } from '@/features/chat/messages/assistant-turn-view-model';
import { MessageList } from '@/features/chat/messages/message-list';
import type { Message } from '@/features/chat/messages/messages.types';
import { ChatMarkdownRenderer } from '@/features/chat/rendering/markdown/chat-markdown-renderer';
import { useChatSessionShell } from '@/features/chat/rendering/use-chat-render-state';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { clearToolCallDetailCache } from '@/features/chat/session/session-manager';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

const noop = (): void => {};
const noopOpenFile = (_target: WorkspaceFileLinkTarget): void => {};

const AGENTS: ChatAgentOption[] = [
  { id: 'researcher', name: 'Researcher', description: 'Deep research and synthesis' },
  { id: 'claude-1', name: 'Claude Architect', description: 'System design and review', execution: 'claude' },
  { id: 'codex-1', name: 'Codex Builder', description: 'Fast implementation and tests', execution: 'codex' },
  { id: 'agy-1', name: 'Antigravity', description: 'Cross-tool assistant', execution: 'agy' },
  { id: 'coder', name: 'Coder Agent', description: 'Code writing and debugging' },
  { id: 'reviewer', name: 'Reviewer Agent', description: 'Diff inspection and gating' },
];

function makeCommittedHistory(count: number, prefix: string): Message[] {
  return Array.from({ length: count }, (_, idx): Message => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    renderKey: `${prefix}-msg-${idx}`,
    content: [{
      type: 'text',
      text: `${prefix} message ${idx}: deterministic stable history paragraph.`,
    }],
    timestamp: 1_700_000_000_000 + idx * 1_000,
  }));
}

function makeWorkLog(items: AssistantTurnWorkLogPresentation['items']): AssistantTurnWorkLogPresentation {
  const active = items.some((i) => i.type === 'tool_use' && i.status === 'running');
  const failed = items.some((i) => i.type === 'tool_use' && i.status === 'error');
  return {
    items,
    active,
    status: active ? 'running' : failed ? 'failed' : 'completed',
    compact: false,
    expandedByDefault: active,
    startedAt: 1_000,
    durationMs: active ? undefined : 1_000,
  };
}

function buildStepProps() {
  const chatLocale = messages('en').chat;
  return {
    toolLabels: {
      input: chatLocale.toolInput,
      output: chatLocale.toolOutput,
      noOutput: chatLocale.noOutput,
    },
    stepLabels: {
      thoughts: chatLocale.thoughts,
      thoughtsStreaming: chatLocale.thoughtsStreaming,
      workLogTitle: chatLocale.workLogTitle,
      workLogRunning: chatLocale.workLogRunning,
      workLogComplete: chatLocale.workLogComplete,
      workLogPartial: chatLocale.workLogPartial,
      workLogFailed: chatLocale.workLogFailed,
      searchedWeb: chatLocale.stepSearchedWeb,
      searchedMemory: chatLocale.stepSearchedMemory,
      searchedCode: chatLocale.stepSearchedCode,
      searched: chatLocale.stepSearched,
      readFile: chatLocale.stepReadFile,
      stepDetails: chatLocale.stepDetails,
      runCommand: chatLocale.stepRunCommand,
      listDirectory: chatLocale.stepListDirectory,
      writeFile: chatLocale.stepWriteFile,
      editFile: chatLocale.stepEditFile,
      openUrl: chatLocale.stepOpenUrl,
      fetchUrl: chatLocale.stepFetchUrl,
      unknownTool: chatLocale.stepUnknownTool,
      rawThinking: chatLocale.rawThinking,
      toolError: chatLocale.toolError,
      toolActivity: chatLocale.toolActivity,
      memoryActivity: chatLocale.memoryActivity,
    },
    clusterLabels: { ing: chatLocale.stepsClusterIng },
    cardLabels: chatLocale.toolCard,
  };
}

describe('Deterministic React render & commit count regression gate', () => {
  let container: HTMLDivElement;
  let root: Root;
  let visibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    useLocaleStore.setState({ language: 'en' });
    useChatSessionStore.setState({
      focusedConversationId: null,
      initLoading: false,
      loadingMore: false,
      shellError: null,
      sessions: {},
    });
    clearToolCallDetailCache();
    subscribeRealtimeTopicMock.mockReset();
    apiFetchMock.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    if (visibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
    } else {
      delete (document as unknown as { visibilityState?: string }).visibilityState;
    }
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    useChatSessionStore.setState({ sessions: {} });
  });

  it('Scenario 1A: streaming tail deltas on multi-block ChatMarkdownRenderer keep completed blocks isolated', () => {
    const probe = createReactRenderProbe();
    const head = Array.from({ length: 25 }, (_, i) => `Completed paragraph ${i}.\n\n`).join('');

    act(() => {
      root.render(
        <MemoryRouter>
          <ChatMarkdownRenderer
            content={`${head}Growing tail`}
            streaming
            onWorkspaceFileOpen={noopOpenFile}
          />
        </MemoryRouter>,
      );
    });

    const { reading } = probe.measure(() => {
      for (let delta = 1; delta <= 10; delta += 1) {
        act(() => {
          root.render(
            <MemoryRouter>
              <ChatMarkdownRenderer
                content={`${head}Growing tail${'x'.repeat(delta)}`}
                streaming
                onWorkspaceFileOpen={noopOpenFile}
              />
            </MemoryRouter>,
          );
        });
      }
    });

    // Baseline calibrated at 11 commits and 240 renders across 10 tail deltas
    // (only the tail ChatParagraph renders <= 10 times across 25 completed paragraphs, vs >250 if memoization breaks).
    assertRenderBudget('Scenario 1A: ChatMarkdownRenderer 10 tail deltas', reading, {
      maxCommits: budgetCeiling(11, COMMIT_FLOOR),
      maxRenders: budgetCeiling(240, RENDER_FLOOR),
      maxByComponent: {
        ChatMarkdownRenderer: 10,
        ChatParagraph: 10,
      },
    });
    expect(reading.countsByName.ChatParagraph ?? 0).toBeLessThanOrEqual(10);
  });

  it('Scenario 1B: streaming deltas in useChatSessionStore do not re-render MessageList or historical bubbles', () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    vi.useFakeTimers();

    const convId = 'conv-stream-budget-1';
    const history = makeCommittedHistory(6, 'hist');
    useChatSessionStore.getState().setCommittedSnapshot(convId, {
      messages: history,
      hasMore: false,
      name: 'Budget Test',
    });
    useChatSessionStore.getState().mutateSessionStreaming(convId, (draft) => {
      draft.content = [{ type: 'text', text: 'Initial live reply' }];
    });

    const StreamingShellHarness = memo(function StreamingShellHarness({ conversationId }: { conversationId: string }) {
      const slice = useChatSessionShell(conversationId);
      const list = slice
        ? slice.streamingMsg
          ? [...slice.messages, slice.streamingMsg]
          : slice.messages
        : [];
      return (
        <MessageList
          messages={list}
          conversationId={conversationId}
          streaming={slice?.streaming ?? false}
          progress={slice?.progress ?? null}
          reasoningLevel="on"
          registerListContentRef={noop}
          managesReadAloud={false}
        />
      );
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <StreamingShellHarness conversationId={convId} />
        </MemoryRouter>,
      );
    });

    const probe = createReactRenderProbe();
    const { reading } = probe.measure(() => {
      for (let delta = 1; delta <= 8; delta += 1) {
        act(() => {
          useChatSessionStore.getState().mutateSessionStreaming(convId, (draft) => {
            draft.content = [{ type: 'text', text: `Initial live reply delta ${delta}` }];
          });
          vi.advanceTimersByTime(60);
        });
      }
    });

    // Baseline calibrated at 17 commits, 176 renders: only the live ChatMarkdownView subtree updates;
    // StreamingShellHarness, MessageList, and all 6 historical MessageBubbles stay at 0 renders.
    assertRenderBudget('Scenario 1B: streaming deltas via useChatSessionStore', reading, {
      maxCommits: budgetCeiling(17, COMMIT_FLOOR),
      maxRenders: budgetCeiling(176, RENDER_FLOOR),
      maxByComponent: {
        StreamingShellHarness: 0,
        MessageList: 0,
        ConnectedMessageBubble: 0,
        MessageBubble: 0,
      },
    });
  });

  it('Scenario 2A: expanding running tool output, streaming frames, and collapsing touches only the target StepRow', async () => {
    const convId = 'conv-tool-live-1';
    const unsubscribeMock = vi.fn();
    let capturedListener: { onEvent?: (msg: { topic: string; seq: number; event: string; data: unknown }) => void } | undefined;
    subscribeRealtimeTopicMock.mockImplementation((_topic: string, listener: typeof capturedListener) => {
      capturedListener = listener;
      return unsubscribeMock;
    });

    useChatSessionStore.setState({
      sessions: {
        [convId]: {
          streamingMsg: { role: 'assistant', turnId: 'run-budget-1', content: [] },
        } as never,
      },
    });

    const { toolLabels, stepLabels, clusterLabels, cardLabels } = buildStepProps();
    const workLog = makeWorkLog([
      { type: 'tool_use', id: 'tc-1', toolCallId: 'tc-1', name: 'read_file', input: { path: 'a.ts' }, status: 'done' },
      { type: 'text', text: 'Checking implementation.' },
      { type: 'tool_use', id: 'tc-2', toolCallId: 'tc-2', name: 'grep', input: { pattern: 'foo' }, status: 'done' },
      { type: 'text', text: 'Running verification command.' },
      { type: 'tool_use', id: 'tc-live', toolCallId: 'tc-live', name: 'exec_command', input: { cmd: 'pnpm test' }, status: 'running' },
    ]);

    act(() => {
      root.render(
        <MemoryRouter>
          <AssistantStepsBlock
            conversationId={convId}
            workLog={workLog}
            simplified={false}
            toolLabels={toolLabels}
            stepLabels={stepLabels}
            clusterLabels={clusterLabels}
            cardLabels={cardLabels}
          />
        </MemoryRouter>,
      );
    });

    const allDetails = [...container.querySelectorAll('details')];
    const targetDetails = allDetails.at(-1)!;
    expect(targetDetails).toBeTruthy();

    const probe = createReactRenderProbe();
    const { reading } = await probe.measureAsync(async () => {
      await act(async () => {
        targetDetails.open = true;
        targetDetails.dispatchEvent(new Event('toggle'));
      });
      await act(async () => {
        capturedListener?.onEvent?.({
          topic: 'tool-output:run-budget-1:tc-live',
          seq: 1,
          event: 'tool_output_frame',
          data: {
            kind: 'replace',
            text: 'line 1\n',
            truncated: false,
            running: true,
            toolCallId: 'tc-live',
            runId: 'run-budget-1',
          },
        });
      });
      await act(async () => {
        capturedListener?.onEvent?.({
          topic: 'tool-output:run-budget-1:tc-live',
          seq: 2,
          event: 'tool_output_frame',
          data: {
            kind: 'append',
            text: 'line 2\n',
            truncated: false,
            running: true,
            toolCallId: 'tc-live',
            runId: 'run-budget-1',
          },
        });
      });
      await act(async () => {
        targetDetails.open = false;
        targetDetails.dispatchEvent(new Event('toggle'));
      });
    });

    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    // Calibrated baseline: 5 commits, 20 renders, only target StepRow (4) updates.
    assertRenderBudget('Scenario 2A: live tool output expand + frames + collapse', reading, {
      maxCommits: budgetCeiling(5, COMMIT_FLOOR),
      maxRenders: budgetCeiling(20, RENDER_FLOOR),
      maxByComponent: {
        AssistantStepsBlock: 0,
        AssistantStepsTimeline: 0,
        StepRow: 4,
      },
    });
  });

  it('Scenario 2B: expanding a stripped completed tool lazy-loads once and re-expanding reuses cache', async () => {
    const convId = 'conv-tool-lazy-budget-1';
    apiFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          toolCallId: 'tc-done-target',
          name: 'exec_command',
          result: 'lazy-budget-output',
          details: { command: 'pnpm test', exitCode: 0, aggregatedOutput: 'lazy-budget-output' },
          isError: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const { toolLabels, stepLabels, clusterLabels, cardLabels } = buildStepProps();
    const workLog = makeWorkLog([
      { type: 'tool_use', id: 'tc-done-1', toolCallId: 'tc-done-1', name: 'read_file', input: { path: 'x.ts' }, status: 'done' },
      { type: 'text', text: 'Next step' },
      { type: 'tool_use', id: 'tc-done-target', toolCallId: 'tc-done-target', name: 'exec_command', input: { cmd: 'pnpm test' }, status: 'done' },
    ]);

    act(() => {
      root.render(
        <MemoryRouter>
          <AssistantStepsBlock
            conversationId={convId}
            workLog={workLog}
            simplified={false}
            toolLabels={toolLabels}
            stepLabels={stepLabels}
            clusterLabels={clusterLabels}
            cardLabels={cardLabels}
          />
        </MemoryRouter>,
      );
    });

    const drawerBtn = container.querySelector('button[aria-expanded]') as HTMLButtonElement;
    await act(async () => {
      drawerBtn.click();
    });

    const targetDetails = [...container.querySelectorAll('details')].at(-1)!;
    const probe = createReactRenderProbe();
    const { reading } = await probe.measureAsync(async () => {
      await act(async () => {
        targetDetails.open = true;
        targetDetails.dispatchEvent(new Event('toggle'));
      });
      await act(async () => {
        targetDetails.open = false;
        targetDetails.dispatchEvent(new Event('toggle'));
      });
      await act(async () => {
        targetDetails.open = true;
        targetDetails.dispatchEvent(new Event('toggle'));
      });
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('lazy-budget-output');
    // Calibrated baseline: 6 commits, 24 renders, StepRow=5 (open + loading + resolved + collapse + cached re-open).
    assertRenderBudget('Scenario 2B: stripped tool lazy-load + cache reuse', reading, {
      maxCommits: budgetCeiling(6, COMMIT_FLOOR),
      maxRenders: budgetCeiling(24, RENDER_FLOOR),
      maxByComponent: {
        AssistantStepsBlock: 0,
        AssistantStepsTimeline: 0,
        StepRow: 5,
      },
    });
  });

  it('Scenario 3A: opening ChatAgentSelector, searching, and selecting isolates MessageList and ComposerToolbar', async () => {
    const chat = messages('en').chat;
    const history = makeCommittedHistory(6, 'selector');

    function ChatShellWithSelector() {
      const [agentId, setAgentId] = useState('researcher');
      const handleModelChange = useCallback((_model: string) => {}, []);
      const handleThinkingChange = useCallback((_level: string) => {}, []);

      return (
        <MemoryRouter>
          <MessageList
            messages={history}
            conversationId="conv-selector-1"
            streaming={false}
            progress={null}
            reasoningLevel="on"
            registerListContentRef={noop}
            managesReadAloud={false}
          />
          <ComposerToolbar
            disabled={false}
            sending={false}
            streaming={false}
            runBusy={false}
            chat={chat}
            hasDraft={false}
            showSteeringInterrupt={false}
            attachmentCount={0}
            maxAttachments={10}
            onPickFiles={noop}
            thinkingLevel="medium"
            onThinkingChange={handleThinkingChange}
            voiceActive={false}
            onStartVoiceInput={noop}
            voiceConversationEnabled={false}
            onStartVoiceConversation={noop}
            onSend={noop}
            onAbort={noop}
            sessionModel="openai/gpt-5"
            showModelSelector
            onModelChange={handleModelChange}
            modelDisabled={false}
            agentSelector={
              <ChatAgentSelector
                items={AGENTS}
                value={agentId}
                placeholder={chat.agentPlaceholder}
                newChatLabel={chat.handoffSelectorHint}
                searchPlaceholder={chat.agentSearchPlaceholder}
                noMatches={chat.agentNoMatches}
                variant="composer"
                contentSide="top"
                contentAlign="start"
                onChange={setAgentId}
              />
            }
          />
        </MemoryRouter>
      );
    }

    await act(async () => {
      root.render(<ChatShellWithSelector />);
    });
    // Drain initial async model registry check before starting probe.
    await act(async () => {});

    const trigger = container.querySelector<HTMLButtonElement>('[data-chat-agent-selector-trigger]')!;
    expect(trigger).toBeTruthy();

    // Open + search stays completely local to ChatAgentSelector.
    const probeOpenSearch = createReactRenderProbe();
    const openSearchResult = await probeOpenSearch.measureAsync(async () => {
      await act(async () => {
        trigger.click();
      });
      const searchInput = document.querySelector<HTMLInputElement>('[role="dialog"] input');
      expect(searchInput).toBeTruthy();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(searchInput, 'codex');
        searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });

    // Calibrated baseline: 9 commits, 130 renders (Radix Popover + 6 AgentAvatarDisplay items + filter).
    assertRenderBudget('Scenario 3A-open-search: ChatAgentSelector open + filter', openSearchResult.reading, {
      maxCommits: budgetCeiling(9, COMMIT_FLOOR),
      maxRenders: budgetCeiling(130, RENDER_FLOOR),
      maxByComponent: {
        MessageList: 0,
        ConnectedMessageBubble: 0,
        MessageBubble: 0,
        ComposerToolbar: 0,
        ComposerModelConfigControl: 0,
      },
    });

    // Selecting Codex updates ChatShellWithSelector -> ComposerToolbar receives new agentSelector element,
    // while MessageList (memo) & ComposerModelConfigControl (memo) still bail out.
    const codexOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"] button')].find((b) =>
      b.textContent?.includes('Codex Builder'),
    );
    expect(codexOption).toBeTruthy();

    const probeSelect = createReactRenderProbe();
    const selectResult = await probeSelect.measureAsync(async () => {
      await act(async () => {
        codexOption!.click();
      });
    });

    // Calibrated baseline: 5 commits, 101 renders (Popover close + ComposerToolbar re-render for new agentSelector),
    // while MessageList and all MessageBubbles stay completely isolated (0 renders).
    assertRenderBudget('Scenario 3A-select: ChatAgentSelector select agent', selectResult.reading, {
      maxCommits: budgetCeiling(5, COMMIT_FLOOR),
      maxRenders: budgetCeiling(101, RENDER_FLOOR),
      maxByComponent: {
        MessageList: 0,
        ConnectedMessageBubble: 0,
        MessageBubble: 0,
        ComposerToolbar: 1,
        ComposerModelConfigControl: 1,
      },
    });
  });

  it('Scenario 3B: switching sessions in useChatSessionShell renders in a single bounded commit', () => {
    const conv1 = 'conv-switch-1';
    const conv2 = 'conv-switch-2';
    useChatSessionStore.getState().setCommittedSnapshot(conv1, {
      messages: makeCommittedHistory(4, 'c1'),
      hasMore: false,
      name: 'Session One',
    });
    useChatSessionStore.getState().setCommittedSnapshot(conv2, {
      messages: makeCommittedHistory(4, 'c2'),
      hasMore: false,
      name: 'Session Two',
    });

    function SessionSwitchHarness({ conversationId }: { conversationId: string }) {
      const slice = useChatSessionShell(conversationId);
      return (
        <MemoryRouter>
          <MessageList
            key={conversationId}
            messages={slice?.messages ?? []}
            conversationId={conversationId}
            streaming={false}
            progress={null}
            reasoningLevel="on"
            registerListContentRef={noop}
            managesReadAloud={false}
          />
        </MemoryRouter>
      );
    }

    act(() => {
      root.render(<SessionSwitchHarness conversationId={conv1} />);
    });

    const probe = createReactRenderProbe();
    const { reading } = probe.measure(() => {
      act(() => {
        root.render(<SessionSwitchHarness conversationId={conv2} />);
      });
    });

    expect(container.textContent).toContain('c2 message 0');
    // Calibrated baseline: 2 commits, 387 renders (mounting 4 historical MessageBubbles on session switch).
    assertRenderBudget('Scenario 3B: switch session', reading, {
      maxCommits: budgetCeiling(2, COMMIT_FLOOR),
      maxRenders: budgetCeiling(387, RENDER_FLOOR),
      maxByComponent: {
        SessionSwitchHarness: 1,
        MessageList: 1,
      },
    });
  });

  it('Counterfactual CF1: unstable callback prop defeats Streamdown Block memo and fails budget gate', () => {
    const head = Array.from({ length: 25 }, (_, i) => `Completed paragraph ${i}.\n\n`).join('');

    const runWithPropStability = (unstable: boolean) => {
      const probe = createReactRenderProbe();
      act(() => {
        root.render(
          <MemoryRouter>
            <ChatMarkdownRenderer
              content={`${head}Growing tail`}
              streaming
              onWorkspaceFileOpen={unstable ? () => {} : noopOpenFile}
            />
          </MemoryRouter>,
        );
      });

      return probe.measure(() => {
        for (let delta = 1; delta <= 10; delta += 1) {
          act(() => {
            root.render(
              <MemoryRouter>
                <ChatMarkdownRenderer
                  content={`${head}Growing tail${'x'.repeat(delta)}`}
                  streaming
                  onWorkspaceFileOpen={unstable ? () => {} : noopOpenFile}
                />
              </MemoryRouter>,
            );
          });
        }
      }).reading;
    };

    const goodReading = runWithPropStability(false);
    const badReading = runWithPropStability(true);

    const tightBudget = {
      maxCommits: goodReading.commits + COMMIT_FLOOR,
      maxRenders: budgetCeiling(goodReading.renders, RENDER_FLOOR),
      maxByComponent: {
        ChatParagraph: 10,
      },
    };

    expect(evaluateRenderBudget('CF1 baseline', goodReading, tightBudget).ok).toBe(true);
    const badEval = evaluateRenderBudget('CF1 unstable callback', badReading, tightBudget);
    expect(badEval.ok).toBe(false);
    expect(badReading.countsByName.ChatParagraph ?? 0).toBeGreaterThan(200);
    expect(() => assertRenderBudget('CF1 unstable callback', badReading, tightBudget)).toThrow(/ChatParagraph|renders/);
  });

  it('Counterfactual CF2: unstable onModelChange defeats ComposerToolbar memo and trips cause gate', async () => {
    const chat = messages('en').chat;
    const probe = createReactRenderProbe();

    const renderToolbar = async (onModelChange: (model: string) => void, draftFlag: boolean) => {
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ComposerToolbar
              disabled={false}
              sending={false}
              streaming={false}
              runBusy={false}
              chat={chat}
              hasDraft={draftFlag}
              showSteeringInterrupt={false}
              attachmentCount={0}
              maxAttachments={10}
              onPickFiles={noop}
              thinkingLevel="medium"
              onThinkingChange={noop}
              voiceActive={false}
              onStartVoiceInput={noop}
              voiceConversationEnabled={false}
              onStartVoiceConversation={noop}
              onSend={noop}
              onAbort={noop}
              sessionModel="openai/gpt-5"
              showModelSelector
              onModelChange={onModelChange}
              modelDisabled={false}
              agentSelector={null}
            />
          </MemoryRouter>,
        );
      });
    };

    await renderToolbar(noop, false);
    const { reading } = await probe.measureAsync(async () => {
      await renderToolbar(() => {}, false);
    });

    const evalResult = evaluateRenderBudget('CF2 unstable ComposerToolbar prop', reading, {
      maxCommits: 1,
      maxRenders: 10,
      maxByComponent: {
        ComposerToolbar: 0,
      },
      forbiddenCauses: ['ComposerToolbar props:onModelChange'],
    });
    expect(evalResult.ok).toBe(false);
    expect(evalResult.violations.some((v) => v.includes('ComposerToolbar'))).toBe(true);
    expect(reading.causesByKey['ComposerToolbar props:onModelChange']).toBe(1);
  });

  it('Counterfactual CF3: extra state commit exceeds COMMIT_FLOOR budget', () => {
    function CounterProbeBox() {
      const [count, setCount] = useState(0);
      return (
        <button type="button" onClick={() => setCount((c) => c + 1)}>
          {count}
        </button>
      );
    }

    act(() => {
      root.render(<CounterProbeBox />);
    });

    const btn = container.querySelector('button')!;
    const probe = createReactRenderProbe();
    const { reading } = probe.measure(() => {
      // Expected 1 commit, artificially trigger 2 commits.
      act(() => btn.click());
      act(() => btn.click());
    });

    const evalResult = evaluateRenderBudget('CF3 extra commit', reading, {
      maxCommits: COMMIT_FLOOR,
      maxRenders: RENDER_FLOOR,
    });
    expect(evalResult.ok).toBe(false);
    expect(evalResult.violations[0]).toContain('commits 2 > maxCommits 1');
  });
});

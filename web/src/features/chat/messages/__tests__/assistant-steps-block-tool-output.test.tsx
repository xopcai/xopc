// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribeRealtimeTopicMock = vi.fn();
const apiFetchMock = vi.fn();

let widgetsEnabled = false;
vi.mock('@/features/extensions/extension-provider', () => ({
  useUiExtensions: () => widgetsEnabled ? [{ id: 'sample' }] : [],
}));
vi.mock('@/features/extensions/use-chat-widget-match', () => ({
  useChatWidgetMatch: () => widgetsEnabled ? { extensionId: 'sample', id: 'test' } : undefined,
}));
vi.mock('@/features/extensions/extension-chat-widget', () => ({
  ExtensionChatWidget: ({ toolResult }: { toolResult: string }) => <div>{toolResult}</div>,
}));
vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (...args: unknown[]) => subscribeRealtimeTopicMock(...args),
}));
vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { AssistantStepsBlock, AssistantStepsTimeline } from '../assistant-steps-block';
import type { AssistantTurnWorkLogPresentation, AssistantWorkLogItem } from '../assistant-turn-view-model';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { clearToolCallDetailCache, getCachedToolCallDetail } from '@/features/chat/session/session-manager';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';
import { useLocaleStore } from '@/stores/locale-store';
import { messages } from '@/i18n/messages';

function makeWorkLog(items: AssistantTurnWorkLogPresentation['items']): AssistantTurnWorkLogPresentation {
  const active = items.some((i) => i.type === 'tool_use' && i.status === 'running');
  const failed = items.some((i) => i.type === 'tool_use' && i.status === 'error');
  return {
    items,
    active,
    status: active ? 'running' : failed ? 'failed' : 'completed',
    compact: false,
    expandedByDefault: active,
    startedAt: 1000,
    durationMs: active ? undefined : 1000,
  };
}

describe('AssistantStepsBlock on-demand tool-output subscription & lazy tool detail loading', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const chatLocale = messages('en').chat;
  const toolLabels = {
    input: chatLocale.toolInput,
    output: chatLocale.toolOutput,
    noOutput: chatLocale.noOutput,
  };
  const stepLabels = {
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
  };
  const clusterLabels = { ing: chatLocale.stepsClusterIng };
  const cardLabels = chatLocale.toolCard;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useLocaleStore.setState({ language: 'en' });
    useUiPreferencesStore.setState({ showRawToolData: false });
    widgetsEnabled = false;
    clearToolCallDetailCache();
    subscribeRealtimeTopicMock.mockReset();
    apiFetchMock.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useChatSessionStore.setState({ sessions: {} });
  });

  function renderBlock(conversationId: string, workLog: AssistantTurnWorkLogPresentation) {
    act(() => {
      root.render(
        <MemoryRouter>
          <AssistantStepsBlock
            conversationId={conversationId}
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
  }

  it('keeps surface-only tools live and caches their results without starting a disclosure', () => {
    const render = (status: 'running' | 'done' | 'error', result?: string) => {
      const workLog = makeWorkLog([{ type: 'tool_use', id: 'step', name: 'sample', input: {}, status, result }]);
      act(() => root.render(<AssistantStepsBlock surfacesOnly conversationId="chat" workLog={workLog}
        toolLabels={toolLabels} stepLabels={stepLabels} clusterLabels={clusterLabels} cardLabels={cardLabels} />));
    };
    render('running', 'partial');
    expect(getCachedToolCallDetail('chat', 'step')).toBeUndefined();
    render('done', 'finished');
    expect(getCachedToolCallDetail('chat', 'step')?.result).toBe('finished');
    expect(container.childElementCount).toBe(0);
    widgetsEnabled = true;
    render('done');
    expect(container.textContent).toBe('finished');
    render('running');
    expect(container.childElementCount).toBe(0);
    render('done', 'updated');
    expect(container.textContent).toBe('updated');
    render('error', 'failed');
    expect(container.childElementCount).toBe(0);
    expect(subscribeRealtimeTopicMock).not.toHaveBeenCalled();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('renders the first timeline activity after an empty render and clears it again', () => {
    function renderTimeline(blocks: AssistantWorkLogItem[]) {
      act(() => {
        root.render(
          <MemoryRouter>
            <AssistantStepsTimeline
              blocks={blocks}
              toolLabels={toolLabels}
              stepLabels={{ ...stepLabels, runningActions: clusterLabels.ing }}
              cardLabels={cardLabels}
            />
          </MemoryRouter>,
        );
      });
    }

    renderTimeline([]);
    expect(container.textContent).toBe('');
    renderTimeline([{ type: 'text', text: 'Reading the report', segmentId: 'first-activity' }]);
    expect(container.textContent).toContain('Reading the report');
    renderTimeline([]);
    expect(container.textContent).toBe('');
  });

  it('subscribes to tool-output:<runId>:<toolCallId> only when expanded while streaming and unsubscribes on collapse', async () => {
    const convId = 'conv-stream-1';
    const unsubscribeMock = vi.fn();
    let capturedListener: { onEvent?: (msg: { topic: string; seq: number; event: string; data: unknown }) => void } | undefined;
    subscribeRealtimeTopicMock.mockImplementation((_topic: string, listener: typeof capturedListener) => {
      capturedListener = listener;
      return unsubscribeMock;
    });

    useChatSessionStore.setState({
      sessions: {
        [convId]: {
          streamingMsg: { role: 'assistant', turnId: 'run-live-1', content: [] },
        } as never,
      },
    });

    renderBlock(
      convId,
      makeWorkLog([
        {
          type: 'tool_use',
          id: 'tc-stream-1',
          toolCallId: 'tc-stream-1',
          name: 'exec_command',
          input: { cmd: 'echo hello' },
          status: 'running',
        },
      ]),
    );

    // Collapsed by default -> no realtime subscription.
    expect(subscribeRealtimeTopicMock).not.toHaveBeenCalled();

    const details = container.querySelector('details')!;
    expect(details).toBeTruthy();

    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });

    expect(subscribeRealtimeTopicMock).toHaveBeenCalledTimes(1);
    expect(subscribeRealtimeTopicMock).toHaveBeenCalledWith(
      'tool-output:run-live-1:tc-stream-1',
      expect.objectContaining({ onEvent: expect.any(Function) }),
    );

    // Emit replace + append frames -> updates CommandCard output inside the expanded details.
    await act(async () => {
      capturedListener?.onEvent?.({
        topic: 'tool-output:run-live-1:tc-stream-1',
        seq: 1,
        event: 'tool_output_frame',
        data: {
          kind: 'replace',
          text: 'first-chunk\n',
          truncated: false,
          running: true,
          toolCallId: 'tc-stream-1',
          runId: 'run-live-1',
        },
      });
      capturedListener?.onEvent?.({
        topic: 'tool-output:run-live-1:tc-stream-1',
        seq: 2,
        event: 'tool_output_frame',
        data: {
          kind: 'append',
          text: 'second-chunk\n',
          truncated: false,
          running: true,
          toolCallId: 'tc-stream-1',
          runId: 'run-live-1',
        },
      });
    });

    expect(container.textContent).toContain('first-chunk');
    expect(container.textContent).toContain('second-chunk');

    // Collapse -> unsubscribes immediately.
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event('toggle'));
    });
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  it('lazy-loads stripped completed tool details on expand with skeleton loading, error retry, and cache reuse', async () => {
    const convId = 'conv-lazy-1';

    let rejectFirst!: (err: Error) => void;
    apiFetchMock.mockImplementationOnce(
      () => new Promise((_, reject) => { rejectFirst = reject; }),
    );
    apiFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          toolCallId: 'tc-done-1',
          name: 'exec_command',
          result: 'lazy-loaded-output',
          details: { command: 'pnpm test', exitCode: 0, aggregatedOutput: 'lazy-loaded-output' },
          isError: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    renderBlock(
      convId,
      makeWorkLog([
        {
          type: 'tool_use',
          id: 'tc-done-1',
          toolCallId: 'tc-done-1',
          name: 'exec_command',
          input: { cmd: 'pnpm test' },
          status: 'done',
        },
      ]),
    );

    expect(apiFetchMock).not.toHaveBeenCalled();

    // Expand outer steps drawer first (completed turns start collapsed).
    const drawerBtn = container.querySelector('button[aria-expanded]') as HTMLButtonElement;
    expect(drawerBtn).toBeTruthy();
    await act(async () => {
      drawerBtn.click();
    });
    expect(apiFetchMock).not.toHaveBeenCalled();

    const details = container.querySelector('details')!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock.mock.calls[0][0]).toContain(`/api/sessions/${convId}/tool-calls/tc-done-1`);
    // Skeleton placeholder shown while loading.
    expect(container.querySelector('.animate-pulse')).toBeTruthy();

    // Fail first fetch -> shows inline error + Retry button.
    await act(async () => {
      rejectFirst(new Error('Network down'));
    });
    expect(container.textContent).toContain('Network down');
    const retryBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
    expect(retryBtn).toBeTruthy();

    // Retry succeeds -> renders loaded output and caches it.
    await act(async () => {
      retryBtn!.click();
    });
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('lazy-loaded-output');

    // Collapse & re-expand -> hits cache without another fetch.
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event('toggle'));
    });
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it('catches SearchDetailsCard toggle via capture-phase listener to lazy-load web_search details', async () => {
    const convId = 'conv-search-1';
    apiFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          toolCallId: 'tc-search-1',
          name: 'web_search',
          result: JSON.stringify({ provider: 'xopc-cloud', cached: true }),
          details: { provider: 'xopc-cloud', cached: true },
          isError: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    renderBlock(
      convId,
      makeWorkLog([
        {
          type: 'tool_use',
          id: 'tc-search-1',
          toolCallId: 'tc-search-1',
          name: 'web_search',
          input: { query: 'xopc' },
          status: 'done',
        },
      ]),
    );

    expect(apiFetchMock).not.toHaveBeenCalled();
    const drawerBtn = container.querySelector('button[aria-expanded]') as HTMLButtonElement;
    expect(drawerBtn).toBeTruthy();
    await act(async () => {
      drawerBtn.click();
    });
    expect(apiFetchMock).not.toHaveBeenCalled();

    const details = container.querySelector('details')!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock.mock.calls[0][0]).toContain(`/api/sessions/${convId}/tool-calls/tc-search-1`);
  });

  it('keeps lazy-load alive when closing Raw details while Card details stays open with showRawToolData=true, and recovers cleanly after abort', async () => {
    const convId = 'conv-raw-dual-details';
    useUiPreferencesStore.setState({ showRawToolData: true });

    let resolveFirst!: (res: Response) => void;
    apiFetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => {
        resolveFirst = resolve;
      }),
    );

    renderBlock(
      convId,
      makeWorkLog([
        {
          type: 'tool_use',
          id: 'tc-dual-1',
          toolCallId: 'tc-dual-1',
          name: 'exec_command',
          input: { cmd: 'echo ok' },
          status: 'done',
        },
      ]),
    );

    const drawerBtn = container.querySelector('button[aria-expanded]') as HTMLButtonElement;
    await act(async () => {
      drawerBtn.click();
    });

    const detailsList = [...container.querySelectorAll('details')];
    expect(detailsList).toHaveLength(2);
    const [cardDetails, rawDetails] = detailsList as [HTMLDetailsElement, HTMLDetailsElement];

    // Open Card <details> -> starts lazy fetch and shows skeleton.
    await act(async () => {
      cardDetails.open = true;
      cardDetails.dispatchEvent(new Event('toggle'));
    });
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(cardDetails.querySelector('.animate-pulse')).toBeTruthy();

    // Open Raw <details>, then close Raw <details> while Card <details> remains open -> MUST NOT abort!
    await act(async () => {
      rawDetails.open = true;
      rawDetails.dispatchEvent(new Event('toggle'));
    });
    await act(async () => {
      rawDetails.open = false;
      rawDetails.dispatchEvent(new Event('toggle'));
    });
    expect(cardDetails.querySelector('.animate-pulse')).toBeTruthy();

    // Resolve fetch -> Card <details> displays loaded output (never stuck on Skeleton).
    await act(async () => {
      resolveFirst(
        new Response(
          JSON.stringify({
            toolCallId: 'tc-dual-1',
            name: 'exec_command',
            result: 'LOADED-OK',
            details: { command: 'echo ok', exitCode: 0, aggregatedOutput: 'LOADED-OK' },
            isError: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });
    expect(cardDetails.querySelector('.animate-pulse')).toBeNull();
    expect(cardDetails.textContent).toContain('LOADED-OK');

    // Also verify closing ALL details mid-flight resets detailLoading so re-opening recovers cleanly.
    widgetsEnabled = false;
    clearToolCallDetailCache();
    apiFetchMock.mockReset();
    let resolveSecond!: (res: Response) => void;
    apiFetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      }),
    );

    renderBlock(
      convId,
      makeWorkLog([
        {
          type: 'tool_use',
          id: 'tc-dual-2',
          toolCallId: 'tc-dual-2',
          name: 'exec_command',
          input: { cmd: 'echo retry' },
          status: 'done',
        },
      ]),
    );
    const detailsList2 = [...container.querySelectorAll('details')];
    const cardDetails2 = detailsList2[0];
    expect(cardDetails2).toBeTruthy();
    await act(async () => {
      cardDetails2.open = true;
      cardDetails2.dispatchEvent(new Event('toggle'));
    });
    expect(cardDetails2.querySelector('.animate-pulse')).toBeTruthy();

    await act(async () => {
      cardDetails2.open = false;
      cardDetails2.dispatchEvent(new Event('toggle'));
    });
    // Even if the in-flight promise is still unresolved when re-opening, detailLoading resets and re-attaches cleanly.
    await act(async () => {
      cardDetails2.open = true;
      cardDetails2.dispatchEvent(new Event('toggle'));
    });
    expect(cardDetails2.querySelector('.animate-pulse')).toBeTruthy();

    await act(async () => {
      resolveSecond(
        new Response(
          JSON.stringify({
            toolCallId: 'tc-dual-2',
            name: 'exec_command',
            result: 'RECOVERED-AFTER-ABORT',
            details: { command: 'echo retry', exitCode: 0, aggregatedOutput: 'RECOVERED-AFTER-ABORT' },
            isError: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });
    expect(cardDetails2.querySelector('.animate-pulse')).toBeNull();
    expect(cardDetails2.textContent).toContain('RECOVERED-AFTER-ABORT');
  });
});

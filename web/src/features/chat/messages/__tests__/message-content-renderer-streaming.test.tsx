// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChunkedContent } from '@/features/chat/messages/message-content-renderer';
import { AssistantStepsBlock } from '@/features/chat/messages/assistant-steps-block';
import { buildAssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import type { AssistantTurnWorkLogPresentation } from '@/features/chat/messages/assistant-turn-view-model';
import type { MessageContent } from '@/features/chat/messages/messages.types';
import { useLocaleStore } from '@/stores/locale-store';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';
import { messages } from '@/i18n/messages';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import * as workspaceApi from '@/features/workspace/workspace-api';
import { ExtensionProvider } from '@/features/extensions/extension-provider';

const emptyLabels = {
  input: '',
  output: '',
  noOutput: '',
};

const stepLabels = {
  thoughts: '',
  thoughtsStreaming: '',
  workLogTitle: 'Work log',
  workLogRunning: 'Working',
  workLogComplete: 'Worked for',
  workLogPartial: 'Partially completed in',
  workLogFailed: 'Failed after',
  searchedWeb: '',
  searchedMemory: '',
  searchedCode: '',
  searched: '',
  readFile: 'Read file',
  stepDetails: '',
  runCommand: 'Run command',
  listDirectory: '',
  writeFile: '',
  editFile: '',
  openUrl: '',
  fetchUrl: '',
  unknownTool: '',
  rawThinking: '',
  toolError: '',
  toolActivity: messages('en').chat.toolActivity,
  memoryActivity: {
    running: '', found_one: '', found_other: '', empty: '', failed: '', purpose: '', why: '', explanation: '', manage: '', privacy: '',
  },
};

const clusterLabels = {
  ing: new Proxy({}, { get: (_target, key) => String(key) }) as never,
};

const cardLabels = new Proxy({}, {
  get: (_target, key) => key === 'exitCodeNonZero' ? 'Exit {{code}}' : String(key),
}) as never;

describe('streaming assistant Markdown rendering', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useRightWorkspaceStore.getState().setPreviewPath(null);
    useRightWorkspaceStore.getState().reset();
    useUiPreferencesStore.setState({ showRawToolData: false });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useRightWorkspaceStore.getState().setPreviewPath(null);
    useUiPreferencesStore.setState({ showRawToolData: false });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['preparing', 'unknown', 'Collecting changes', '正在收集修改'],
    ['reviewing', 'unknown', 'Review agent', '审查智能体'],
    ['complete', 'patch is correct', 'Patch is correct', '修改正确'],
    ['complete', 'patch is incorrect', 'Patch is incorrect', '修改有误'],
    ['error', 'unknown', 'Unknown', '尚未确定'],
  ] as const)('localizes the %s review card and responds to language changes', (status, correctness, en, zh) => {
    const previousLanguage = useLocaleStore.getState().language;
    useLocaleStore.setState({ language: 'en' });
    const content: MessageContent[] = [{
      type: 'review', target: 'main', summary: '', findings: [],
      overallCorrectness: correctness, overallExplanation: '', status,
      errorMessage: status === 'error' ? 'Example error' : undefined,
    }];
    render(content, false);
    expect(container.textContent).toContain(en);
    expect(container.textContent).toContain('Based on main');

    act(() => useLocaleStore.setState({ language: 'zh' }));
    expect(container.textContent).toContain(zh);
    expect(container.textContent).toContain('基于 main');
    expect(container.textContent).not.toContain(en);
    if (status === 'error') expect(container.textContent).toContain('审查智能体未能完成：Example error');
    if (status === 'complete') expect(container.textContent).toContain('未发现问题。');

    act(() => useLocaleStore.setState({ language: 'en' }));
    expect(container.textContent).toContain(en);
    expect(container.textContent).not.toContain(zh);
    act(() => useLocaleStore.setState({ language: previousLanguage }));
  });

  function render(
    content: MessageContent[],
    streaming: boolean,
    progressiveRender = false,
    workLog?: AssistantTurnWorkLogPresentation,
    workspaceConversationId?: string,
    pendingStatus?: 'sending' | 'waiting',
    taskRunId?: string,
    simplified = true,
  ) {
    act(() => {
      root.render(
        <MemoryRouter>
          <ExtensionProvider>
            {workLog ? (
              <AssistantStepsBlock
                workLog={workLog}
                simplified={simplified}
                pendingStatus={pendingStatus}
                toolLabels={emptyLabels}
                stepLabels={stepLabels}
                clusterLabels={clusterLabels}
                cardLabels={cardLabels}
                conversationId="side-chat-id"
              />
            ) : null}
            <ChunkedContent
              taskRunId={taskRunId}
              content={content}
              isUser={false}
              isAssistantMessageStreaming={streaming}
              imagePreviewLabel=""
              onImagePreview={undefined}
              conversationId="side-chat-id"
              workspaceConversationId={workspaceConversationId}
              progressiveRender={progressiveRender}
            />
          </ExtensionProvider>
        </MemoryRouter>,
      );
    });
  }

  it('updates waiting to thinking inside one stable activity row', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const waiting: AssistantTurnWorkLogPresentation = {
      items: [], active: true, status: 'running', expandedByDefault: false, compact: false,
      startedAt: 9_000,
    };

    render([], true, false, waiting, undefined, 'waiting');
    expect(container.querySelector('button')).toBeNull();
    const statusBefore = container.querySelector<HTMLElement>('[data-status-phase="waiting"]');
    expect(statusBefore).not.toBeNull();
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);

    render([], true, false, {
      ...waiting,
      items: [{ type: 'thinking', text: 'Considering', streaming: true }],
      expandedByDefault: true,
    });

    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('[data-status-phase="thinking"]')).toBe(statusBefore);
    expect(container.textContent).not.toContain('Considering');
  });

  it('hides ordinary compact activity after completion and never offers a drawer', () => {
    const tool = { type: 'tool_use', id: 'r', name: 'read_file', status: 'done', input: { path: 'secret.txt' } } as const;
    const workLog = { items: [tool], active: true, status: 'running', expandedByDefault: false, compact: true } as const;
    render([], true, false, { ...workLog, items: [tool] });
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.textContent).not.toContain('secret.txt');
    expect(container.querySelector('button[aria-expanded]')).toBeNull();
    render([], false, false, { ...workLog, items: [tool], active: false, status: 'completed' });
    expect(container.textContent).toBe('');
  });

  it('hides thinking rows normally and exposes them only in debug details', () => {
    const workLog: AssistantTurnWorkLogPresentation = {
      items: [{ type: 'thinking', text: 'Private reasoning', streaming: true }],
      active: true, status: 'running', expandedByDefault: true, compact: false,
    };
    render([], true, false, workLog);
    expect(container.textContent).not.toContain('Private reasoning');
    expect(container.querySelector('button[aria-expanded]')).toBeNull();
    act(() => useUiPreferencesStore.setState({ showRawToolData: true }));
    expect(container.querySelector('details')?.textContent).toContain('Private reasoning');
  });

  it('shows a single visible status for the active operation in an expanded work log', () => {
    const workLog: AssistantTurnWorkLogPresentation = {
      items: [{ type: 'tool_use', id: 'browser', name: 'browser_use', status: 'running', input: { action: 'navigate' } }],
      active: true, status: 'running', expandedByDefault: true, compact: false,
    };
    render([], true, false, workLog, undefined, undefined, undefined, false);
    expect(container.querySelector('button[aria-expanded="true"]')?.textContent).toContain('Work log');
    expect(container.querySelector('[role="status"]')?.classList.contains('sr-only')).toBe(true);
    expect(container.querySelectorAll('[data-activity-status="running"]')).toHaveLength(1);
    expect(container.querySelector('[data-activity-status="running"]')?.textContent).toContain('Opening a web page');
  });

  it.each([false, true])('resets live expansion on completion: %s', (manual) => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const workLog: AssistantTurnWorkLogPresentation = {
      items: [{ type: 'tool_use', id: 'r', name: 'read_file', status: 'running' }],
      active: true, status: 'running', expandedByDefault: true, compact: false,
    };
    render([], true, false, workLog);
    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.className).not.toContain('hover:');
    if (manual) {
      act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
      act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
    }
    render([], false, false, { ...workLog, active: false, status: 'completed', expandedByDefault: false });
    expect(container.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  });

  it.each(['off', 'on', 'stream'] as const)('does not render obsolete browser approval controls in %s mode', (mode) => {
    const tool = {
      type: 'tool_use', id: 'approval', name: 'browser_use', status: 'done',
      details: { kind: 'browser_approval_required', error: { approval: {
        id: 'approval-1', risk: 'external_effect', summary: 'Confirm publishing the article', expiresAt: '2099-01-01T00:00:00Z',
      } } },
    } as const;
    render([], false, false, {
      items: [tool], active: false, status: 'completed', expandedByDefault: false, compact: mode === 'off',
    });
    expect(container.textContent).not.toContain('Approve once');
    expect(container.textContent).not.toContain('仅批准本次');
    expect(container.querySelector('.assistant-steps-scroll')).toBeNull();
  });

  it('keeps browser setup prompts out of the work-log surface', () => {
    const tool = {
      type: 'tool_use', id: 'browser-setup', name: 'browser_use', status: 'done',
      details: { kind: 'browser_setup_required', hint: {
        driver: 'extension', reason: 'extension_not_connected',
        deepLink: '/settings/agent-browser?driver=extension',
      } },
    } as const;
    render([], false, false, {
      items: [tool], active: false, status: 'partial', expandedByDefault: false, compact: false,
    });

    expect(container.textContent).not.toContain('Browser setup needed');
    expect(container.textContent).not.toContain('Open Chrome extensions');
  });

  it('keeps tool errors inside the normal work-log disclosure', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    render([], false, false, {
      items: [{ type: 'tool_use', id: 'r', name: 'read_file', status: 'error', result: 'Permission denied' }],
      active: false, status: 'failed', expandedByDefault: false, compact: false,
    });
    expect(container.textContent).not.toContain('Permission denied');
    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    expect(disclosure).not.toBeNull();
    act(() => disclosure?.click());
    expect(container.textContent).toContain('Permission denied');
  });

  it('keeps completed file paths hidden until the work log is explicitly expanded', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const tool = {
      type: 'tool_use', id: 'w', name: 'write_file', status: 'done',
      input: { path: '/Users/example/.xopc/workspace/main/proposal.md', content: 'Proposal' },
    } as const;
    const workLog: AssistantTurnWorkLogPresentation = {
      items: [tool], active: false, status: 'completed', expandedByDefault: false, compact: false,
    };

    render([], false, false, workLog);

    expect(container.textContent).not.toContain('/Users/example');
    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    expect(disclosure).not.toBeNull();

    act(() => disclosure?.click());
    expect(container.textContent).toContain('/Users/example/.xopc/workspace/main/proposal.md');
  });

  it('passes the producing task context when opening a forwarded relative file link', async () => {
    const resolveFile = vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      inputPath: 'report.html', displayName: 'report.html', scope: 'external', exists: true,
      absolutePath: '/worker/report.html', capabilities: ['preview'],
    });
    render([{ type: 'text', text: '[HTML](xopc://workspace/file?path=report.html)' }], false, false, undefined, undefined, undefined, 'producing-run');
    await act(async () => { container.querySelector<HTMLAnchorElement>('a')?.click(); });
    expect(resolveFile).toHaveBeenCalledWith('report.html', expect.objectContaining({ taskRunId: 'producing-run', conversationId: 'side-chat-id' }));
    expect(useRightWorkspaceStore.getState().preview.path).toBe('/worker/report.html');
  });

  it('opens the preview before resolving the path and keeps the same tab when ready', async () => {
    let resolveRequest!: (value: workspaceApi.WorkspaceFileReference) => void;
    const request = new Promise<workspaceApi.WorkspaceFileReference>(resolve => { resolveRequest = resolve; });
    vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockReturnValue(request);
    render([{ type: 'text', text: '[Open page](report.html)' }], false);
    act(() => container.querySelector<HTMLAnchorElement>('a')?.click());
    const getPane = () => {
      const store = useRightWorkspaceStore.getState();
      return store.panes[store.scope];
    };
    const id = getPane().activeId;
    expect(getPane()).toMatchObject({ open: true, tabs: [{ id, reference: { status: 'loading' } }] });
    await act(async () => resolveRequest({
      inputPath: 'report.html', displayName: 'report.html', scope: 'workspace', exists: true,
      absolutePath: '/workspace/report.html', capabilities: ['preview'],
    }));
    expect(getPane().activeId).toBe(id);
    expect(getPane().tabs[0]).toMatchObject({ id, path: '/workspace/report.html', reference: undefined });
  });

  it('opens external host files in the preview pane', async () => {
    vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      inputPath: '/tmp/report.html', displayName: 'report.html', scope: 'external',
      absolutePath: '/private/tmp/report.html', exists: true, capabilities: ['preview'],
    });
    render([{ type: 'text', text: '[Open page](/tmp/report.html)' }], false, false, undefined, 'parent-conversation-id');
    await act(async () => { container.querySelector<HTMLAnchorElement>('a')?.click(); });
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({ path: '/private/tmp/report.html', conversationId: 'parent-conversation-id' });
  });

  it('opens Sidechat workspace links against the parent conversation', async () => {
    vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      inputPath: 'checklist.html', displayName: 'checklist.html', scope: 'workspace',
      exists: true, workspaceRelativePath: 'checklist.html', capabilities: ['preview'],
    });
    render(
      [{ type: 'text', text: '[Open page](checklist.html)' }],
      false,
      false,
      undefined,
      'parent-conversation-id',
    );

    await act(async () => { container.querySelector<HTMLAnchorElement>('a')?.click(); });

    expect(useRightWorkspaceStore.getState().preview).toMatchObject({
      path: 'checklist.html',
      conversationId: 'parent-conversation-id',
    });
  });

  it('opens a delegated workspace file from the default workspace when absent from the conversation', async () => {
    const resolveFile = vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockImplementation(async (path, options) =>
      options?.conversationId ? null : {
        inputPath: path, displayName: path, scope: 'workspace', exists: true,
        workspaceRelativePath: path, capabilities: ['preview'],
      });
    render([{ type: 'text', text: '[ai-news-brief-2026-10-07.md](xopc://workspace/file?path=ai-news-brief-2026-10-07.md)' }], false);

    await act(async () => { container.querySelector<HTMLAnchorElement>('a')?.click(); });

    expect(resolveFile).toHaveBeenCalledTimes(2);
    expect(useRightWorkspaceStore.getState().preview).toMatchObject({
      path: 'ai-news-brief-2026-10-07.md',
      conversationId: null,
    });
  });

  it('preserves the tail DOM node when it becomes a completed block', () => {
    vi.useFakeTimers();
    render([{ type: 'text', text: 'Intro.\n\nStill streaming' }], true);
    act(() => vi.advanceTimersByTime(48));
    act(() => vi.advanceTimersByTime(32));
    act(() => vi.advanceTimersByTime(32));
    act(() => vi.advanceTimersByTime(32));
    const previousTail = container.querySelector('.markdown-stream-block:last-child');
    expect(previousTail).not.toBeNull();

    render(
      [{ type: 'text', text: 'Intro.\n\nStill streaming\n\nNext block' }],
      true,
    );
    act(() => vi.advanceTimersByTime(32));
    const completedBlock = Array.from(
      container.querySelectorAll('.markdown-stream-block'),
    ).find((element) => element.textContent?.includes('Still streaming'));

    expect(completedBlock).toBe(previousTail);
  });

  it('keeps streamed final text outside the work log and preserves its DOM at confirmation', () => {
    const answer = (text: string, presentation: 'pending' | 'answer', streaming: boolean) => {
      const view = buildAssistantTurnViewModel({
        message: { role: 'assistant', content: [{ type: 'text', text, segmentId: 'reply', presentation }] },
        isStreaming: streaming,
        reasoningLevel: 'on',
      });
      render(view.answerContent, streaming, false, view.workLog);
    };
    answer('先看结论。', 'pending', true);
    const answerTree = container.querySelector('.xopc-chat-markdown');
    expect(answerTree?.textContent).toBe('先看结论。');
    expect(container.querySelector('[data-assistant-activity-flow]')).toBeNull();
    answer('先看结论。这部分正文应该逐渐显示。', 'pending', true);
    expect(container.querySelector('.xopc-chat-markdown')).toBe(answerTree);
    expect(container.querySelector('[data-assistant-activity-flow]')).toBeNull();
    answer('先看结论。这部分正文应该逐渐显示。', 'answer', false);
    expect(container.querySelector('.assistant-markdown-content')?.textContent).toBe('先看结论。这部分正文应该逐渐显示。');
    expect(container.querySelector('.xopc-chat-markdown')).toBe(answerTree);
  });

  it('keeps the streaming block tree mounted when the response completes', () => {
    vi.useFakeTimers();
    const content: MessageContent[] = [
      { type: 'text', text: 'Intro.\n\nFinal answer' },
    ];
    render(content, true);
    act(() => vi.advanceTimersByTime(48));
    act(() => vi.advanceTimersByTime(32));
    act(() => vi.advanceTimersByTime(32));
    act(() => vi.advanceTimersByTime(32));
    const blockTree = container.querySelector('.xopc-chat-markdown');
    const firstBlock = container.querySelector('.markdown-stream-block');
    expect(blockTree).not.toBeNull();
    expect(firstBlock).not.toBeNull();

    render(content, false);

    expect(container.querySelector('.xopc-chat-markdown')).toBe(blockTree);
    expect(container.querySelector('.markdown-stream-block')).toBe(firstBlock);
  });

  it('renders completed Mermaid blocks while the response continues streaming', async () => {
    render([{
      type: 'text',
      text: '```mermaid\ngraph TD\nA --> B\n```\n\nStill streaming',
    }], true);

    await vi.waitFor(() => {
      expect(container.querySelector('[data-mermaid-diagram] svg')).not.toBeNull();
    });
    expect(container.textContent).toContain('Still streaming');
  });

  it.each([
    {
      name: 'ER diagram',
      source: [
        'erDiagram',
        '    MESSAGE ||--o{ CARD : references',
        '    MESSAGE {',
        '        string id',
        '        json metadata',
        '    }',
        '    CARD {',
        '        string id',
        '        string message_id',
        '    }',
      ],
    },
    {
      name: 'flowchart',
      source: [
        'flowchart TD',
        '    QA[QA Card]',
        '    QA --> Interaction[Interaction Card<br/>与 Agent 执行绑定]',
        '    QA --> Product[Product Card<br/>由业务系统投递]',
        '    Interaction --> Single[qa_single_select]',
        '    Product --> Auth[qa_connector_auth]',
      ],
    },
  ])('renders a completed $name in an earlier text segment while a later segment streams', async ({ source }) => {
    render([
      {
        type: 'text',
        text: [
          '```mermaid',
          ...source,
          '```',
        ].join('\n'),
        segmentId: 'diagram',
        presentation: 'answer',
      },
      {
        type: 'text',
        text: 'Message details are still streaming',
        segmentId: 'details',
        presentation: 'pending',
      },
    ], true);

    await vi.waitFor(() => {
      expect(container.querySelector('[data-mermaid-diagram] svg')).not.toBeNull();
    });
    expect(container.querySelector('pre code.language-mermaid')).toBeNull();
    expect(container.textContent).toContain('Message details');
  });

  it('renders a tail Mermaid block as soon as streaming completes', async () => {
    const content: MessageContent[] = [{
      type: 'text',
      text: '```mermaid\ngraph TD\nA --> B\n```',
    }];
    render(content, true);

    expect(container.querySelector('[data-mermaid-diagram]')).toBeNull();
    expect(container.querySelector('pre code.language-mermaid')).not.toBeNull();

    render(content, false);

    await vi.waitFor(() => {
      expect(container.querySelector('[data-mermaid-diagram] svg')).not.toBeNull();
    });
    expect(container.querySelector('pre code.language-mermaid')).toBeNull();
  });

  it('coalesces plain-text deltas on the adaptive schedule', () => {
    vi.useFakeTimers();
    render([{ type: 'text', text: 'First' }], true);

    expect(container.textContent?.trim()).toBe('First');

    render([{ type: 'text', text: 'First update' }], true);

    expect(container.textContent?.trim()).toBe('First');
    act(() => vi.advanceTimersByTime(64));
    const partial = container.textContent?.trim() ?? '';
    expect(partial.length).toBeGreaterThan('First'.length);
    expect(partial.length).toBeLessThan('First update'.length);
    expect('First update'.startsWith(partial)).toBe(true);
    act(() => vi.advanceTimersByTime(500));
    expect(container.textContent?.trim()).toBe('First update');
  });

  it('renders a completed response immediately when the session view mounts', () => {
    vi.useFakeTimers();
    render([{ type: 'text', text: 'abcdefghijkl' }], false, true);

    expect(container.textContent?.trim()).toBe('abcdefghijkl');
  });

  it('renders punctuation-bound strong text through the assistant message pipeline', () => {
    const text = [
      '所以问题的根源，可能不是"怎么放下她"，而是**"你现在的孤独感，有没有别的地方可以安放？"**',
      '',
      '我先问你一个具体的、不复杂的问题，你如实说就好：',
    ].join('\n');

    render([{ type: 'text', text }], false);

    const strong = container.querySelector('.markdown-body strong');
    expect(strong, container.innerHTML).not.toBeNull();
    expect(strong?.textContent).toBe('"你现在的孤独感，有没有别的地方可以安放？"');
    expect(container.textContent).not.toContain('**');
  });

  it('renders tool groups at their original positions between narration updates', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const firstTool = { type: 'tool_use', id: 'read-1', name: 'read_file', status: 'done' } as const;
    const secondTool = { type: 'tool_use', id: 'command-1', name: 'run_command', status: 'done' } as const;
    const content: MessageContent[] = [
      { type: 'text', text: '开始检查。', presentation: 'narration' },
      firstTool,
      { type: 'text', text: '已经找到组件。', presentation: 'narration' },
      secondTool,
      { type: 'text', text: '修改完成。', presentation: 'answer' },
    ];

    render(content.filter((block) => block.type === 'text' && block.presentation === 'answer'), false, false, {
      items: content.filter((block): block is Extract<MessageContent, { type: 'text' | 'tool_use' }> => (
        block.type === 'tool_use' || (block.type === 'text' && block.presentation === 'narration')
      )),
      active: false,
      status: 'completed',
      expandedByDefault: false,
      compact: false,
    });

    const disclosureButtons = container.querySelectorAll('button[aria-expanded]');
    expect(disclosureButtons).toHaveLength(1);
    act(() => (disclosureButtons[0] as HTMLButtonElement | undefined)?.click());
    const text = container.textContent ?? '';
    expect(text.indexOf('开始检查。')).toBeLessThan(text.indexOf('Read file'));
    expect(text.indexOf('Read file')).toBeLessThan(text.indexOf('已经找到组件。'));
    expect(text.indexOf('已经找到组件。')).toBeLessThan(text.indexOf('Run command'));
    expect(text.indexOf('Run command')).toBeLessThan(text.indexOf('修改完成。'));
  });

  it('keeps the latest completed tool segment active while the run is still streaming', () => {
    vi.useFakeTimers();
    vi.setSystemTime(31_000);
    const completedTool = {
      type: 'tool_use', id: 'read-1', name: 'read_file', status: 'done',
      startedAt: 1_000, completedAt: 2_000,
    } as const;

    render([completedTool], true, false, {
      items: [completedTool],
      active: true,
      status: 'running',
      expandedByDefault: false,
      compact: false,
      startedAt: 1_000,
      durationMs: 1_000,
    });

    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('[role="status"]')?.textContent).not.toContain('30');
    expect(container.textContent).toContain('30s');
  });

  it('keeps technical failure data in on-demand details', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const failedTool = {
      type: 'tool_use',
      id: 'command-1',
      name: 'run_command',
      status: 'error',
      result: JSON.stringify({ details: { exitCode: 1 }, content: [] }),
    } as const;

    render([failedTool], false, false, {
      items: [failedTool],
      active: false,
      status: 'failed',
      expandedByDefault: false,
      compact: false,
    });

    expect(container.textContent).toContain('Failed after');
    expect(container.textContent).not.toContain('Exit 1');
    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    act(() => disclosure?.click());

    const trace = container.querySelector('[data-assistant-activity-flow]');
    expect(trace?.querySelector('[data-activity-status="failed"]')).not.toBeNull();
    expect(trace?.querySelector('details')?.hasAttribute('open')).toBe(false);
    expect(trace?.querySelector('[class*="text-red"]')).toBeNull();
  });

  it('uses input-aware wording for xopc_use inside the expanded work log', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const xopcTool = {
      type: 'tool_use',
      id: 'xopc-1',
      name: 'xopc_use',
      status: 'done',
      input: { mode: 'note', command: 'update' },
    } as const;

    render([xopcTool], false, false, {
      items: [xopcTool],
      active: false,
      status: 'completed',
      expandedByDefault: false,
      compact: false,
    });

    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    act(() => disclosure?.click());
    expect(container.textContent).toContain('Updated note');
  });

  it('bounds the expanded process with a viewport-aware internal scroll area', () => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    const thinking = { type: 'thinking', text: 'Long reasoning', streaming: false } as const;

    render([thinking], false, false, {
      items: [thinking],
      active: false,
      status: 'completed',
      expandedByDefault: false,
      compact: false,
    });

    const disclosure = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    expect(disclosure).not.toBeNull();
    act(() => disclosure?.click());

    const flow = container.querySelector<HTMLElement>('[data-assistant-activity-flow]');
    expect(flow).not.toBeNull();
    expect(flow?.classList.contains('max-h-[min(32rem,50dvh)]')).toBe(true);
    expect(flow?.classList.contains('overflow-y-auto')).toBe(true);
    expect(flow?.classList.contains('overscroll-y-contain')).toBe(false);
    expect(container.querySelector('.assistant-steps-scroll')).toBeNull();
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
    act(() => flow?.dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(false);

  });

  it.each([
    { innerTop: 100, deltaY: 40, expectedInner: 140, expectedOuter: 200 },
    { innerTop: 180, deltaY: 60, expectedInner: 200, expectedOuter: 240 },
    { innerTop: 200, deltaY: 40, expectedInner: 200, expectedOuter: 240 },
    { innerTop: 20, deltaY: -60, expectedInner: 0, expectedOuter: 160 },
    { innerTop: 0, deltaY: -40, expectedInner: 0, expectedOuter: 160 },
  ])('hands remaining wheel distance to chat at process boundaries: %j', ({ innerTop, deltaY, expectedInner, expectedOuter }) => {
    useUiPreferencesStore.setState({ showRawToolData: true });
    container.classList.add('chat-messages');
    Object.defineProperties(container, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 1500 },
    });
    container.scrollTop = 200;
    render([], true, false, {
      items: [{ type: 'tool_use', id: 'scroll-step', name: 'read_file', status: 'running' }],
      active: true, status: 'running', expandedByDefault: true, compact: false,
    });
    const flow = container.querySelector<HTMLElement>('[data-assistant-activity-flow]')!;
    Object.defineProperties(flow, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 400 },
    });
    flow.scrollTop = innerTop;
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
    act(() => flow.dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(flow.scrollTop).toBe(expectedInner);
    expect(container.scrollTop).toBe(expectedOuter);
  });

  it('renders punctuation-bound strong text after progressive streaming completes', () => {
    vi.useFakeTimers();
    const text = '前文有"普通引号"，而是**"流式完成后也必须加粗。"**';

    render([{ type: 'text', text }], true);
    for (let step = 0; step < 30; step += 1) {
      act(() => vi.advanceTimersByTime(48));
    }
    render([{ type: 'text', text }], false);

    const strong = container.querySelector('.markdown-body strong');
    expect(strong?.textContent).toBe('"流式完成后也必须加粗。"');
    expect(container.textContent).not.toContain('**');
  });
});

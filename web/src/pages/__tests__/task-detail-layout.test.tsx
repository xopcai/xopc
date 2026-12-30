// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskDetailPage } from '../task-detail-page';
import { TaskDetailModal } from '@/features/tasks/task-detail-modal';
import { cancelTask, commandTask, ensureTaskConversation, fetchTask, followUpTask, resumeTask, type TaskDetail } from '@/features/tasks/home-api';
import { automationApi, type Automation } from '@/features/automations/automation-api';
import { taskCopy } from '@/features/tasks/task-copy';
import { fetchJson } from '@/lib/fetch';

const state = { detail: {} as TaskDetail, automations: [] as Automation[], schedulesLoading: false };
vi.mock('@/components/ui/date-time-picker', () => ({
  DateTimePicker: ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) =>
    <input aria-label={label} data-test-date-time-picker value={value} onChange={event => onChange(event.target.value)} />,
}));
vi.mock('@/features/automations/automation-api', () => ({ automationApi: { list: vi.fn(), create: vi.fn(), update: vi.fn() } }));
vi.mock('@/features/chat/chat-page', () => ({ ChatPage: ({ conversationId, taskId, embedded }: { conversationId: string; taskId: string; embedded: boolean }) => <div data-conversation={conversationId} data-task={taskId} data-embedded={embedded}>Execution chat</div> }));
vi.mock('@/features/chat/context/page-context-capture-button', () => ({ PageContextCaptureButton: () => <button>Capture context</button> }));
vi.mock('@/features/tasks/task-expandable-content', () => ({ TaskExpandableContent: ({ content, children }: { content: string; children?: ReactNode }) => <div>{children ?? content}</div> }));
vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({ fetchChatAgents: async () => ({ items: [{ id: 'main', name: 'Main' }] }) }));
vi.mock('@/features/tasks/home-api', () => ({
  commandTask: vi.fn(),
  resumeTask: vi.fn(),
  cancelTask: vi.fn(),
  followUpTask: vi.fn(),
  ensureTaskConversation: vi.fn(),
  fetchTask: vi.fn(),
  deleteTask: vi.fn(),
  handoffTask: vi.fn(),
  updateTask: vi.fn(),
  cancelTaskRun: vi.fn(),
  retryTask: vi.fn(),
}));
vi.mock('@/lib/fetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/fetch')>(),
  fetchJson: vi.fn(),
}));
vi.mock('@/stores/activity-store', () => ({ showActivity: vi.fn() }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (selector: (value: { language: string }) => unknown) => selector({ language: 'zh' }) }));

function detail(): TaskDetail {
  return {
    ok: true,
    task: {
      id: 'task-1',
      title: 'Prepare report',
      body: 'Report description',
      status: 'queued',
      priority: 'normal',
      source: 'web',
      version: 3,
      latestContractVersion: 1,
      createdAt: 1,
      updatedAt: 1,
      contract: {
        objective: 'Research objective',
        expectedOutputs: ['Expected report'],
        constraints: [],
        outputDestinations: [],
      },
    },
    status: 'queued',
    allowedCommands: ['start', 'cancel'],
    presentation: { status: 'queued', primaryAction: { type: 'start' } },
    waits: [],
    attention: [],
    runs: [],
    receipts: [],
    sessions: [],
    context: [],
    conversation: { taskId: 'task-1', activeConversationId: 'conversation-1', currentExecutorAgentId: 'main', assignmentEpoch: 1, status: 'active', updatedAt: 1 },
  } as unknown as TaskDetail;
}

describe('task detail 6-state layout', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const copy = taskCopy('zh');
  const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
  const swrOptions = { provider: () => new Map(), shouldRetryOnError: false };
  const renderView = async (view: ReactNode, path = '/tasks/task-1') => {
    await act(async () => root.render(<SWRConfig value={swrOptions}><MemoryRouter initialEntries={[path]}>{view}</MemoryRouter></SWRConfig>));
  };
  const render = () => renderView(<Routes><Route path="/tasks/:taskId" element={<TaskDetailPage />} /></Routes>);

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    vi.mocked(ensureTaskConversation).mockReset();
    state.detail = detail();
    state.automations = [];
    state.schedulesLoading = false;
    vi.mocked(fetchJson).mockImplementation(async (url) => {
      if (String(url).endsWith('/api/tasks/task-1/external-actions')) return { ok: true, items: [] };
      if (String(url).endsWith('/api/tasks/task-1/live-activity')) return { ok: true, taskId: 'task-1', status: 'queued', runId: null, runStatus: null, worktreeBranchRef: null, activity: null };
      throw new Error(`Unexpected request: ${String(url)}`);
    });
    vi.mocked(fetchTask).mockImplementation(async () => state.detail);
    vi.mocked(automationApi.list).mockImplementation(async () => state.schedulesLoading
      ? new Promise(() => {})
      : { automations: state.automations });
    vi.mocked(commandTask).mockResolvedValue(state.detail);
    vi.mocked(resumeTask).mockResolvedValue(state.detail);
    vi.mocked(cancelTask).mockResolvedValue(state.detail);
    vi.mocked(followUpTask).mockResolvedValue(state.detail);
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

  it('marks a queued task complete without starting execution when allowed', async () => {
    state.detail.allowedCommands = ['start', 'complete'];
    await render();
    await act(async () => button('标记完成').click());
    expect(commandTask).toHaveBeenCalledWith('task-1', { type: 'complete' }, 3);
  });

  it('shows focused goal before execution without empty deliverables and moves management to Task Info', async () => {
    await render();
    expect(container.querySelector('nav[aria-label="任务详情分区"]')).toBeNull();
    expect(container.querySelector('[aria-label="交付结果"]')).toBeNull();
    expect(container.querySelector('[aria-label="当前需要处理"]')).toBeNull();
    expect(button('标记完成')).toBeUndefined();
    expect(container.textContent).toContain('Research objective');
    expect(container.textContent).toContain('Expected report');
    expect(container.querySelector('[aria-label="任务管理"]')).toBeNull();
    expect(container.querySelector('[aria-label="任务操作"]')?.className).toContain('sticky');

    await act(async () => button(copy.runTask).click());
    expect(commandTask).toHaveBeenCalledWith('task-1', { type: 'start', executor: { kind: 'agent', agentId: 'main' } }, 3);

    act(() => button('任务信息').click());
    const infoPanel = container.querySelector('[aria-label="任务管理"]');
    expect(infoPanel).not.toBeNull();
    expect(infoPanel?.textContent).toContain(copy.taskProperties);
    act(() => button('返回任务').click());
    expect(container.querySelector('[aria-label="任务管理"]')).toBeNull();
  });

  it('renders Markdown in current progress when the latest run failed and keeps the action bar focused on resume/retry', async () => {
    const summary = '[查看报告](https://example.com/report)\n\n**建议：**优先选择宁海。\n\n| 方案 | 交通 |\n| --- | --- |\n| 宁海 | 高铁 |';
    state.detail.status = 'failed';
    state.detail.task.status = 'failed';
    state.detail.presentation = { status: 'failed', reason: summary, primaryAction: { type: 'resume' } };
    state.detail.allowedCommands = ['resume', 'cancel'];
    state.detail.attention = [{ kind: 'run_failed', summary }];
    await render();

    const progress = container.querySelector('[aria-label="当前需要处理"]')!;
    expect(progress.querySelector('h2')?.textContent).toBe('当前进展');
    expect(progress.querySelector('a')?.getAttribute('href')).toBe('https://example.com/report');
    expect(progress.querySelector('strong')?.textContent).toBe('建议：');
    expect(progress.querySelector('table tbody td')?.textContent).toBe('宁海');

    await act(async () => button('从断点继续').click());
    expect(resumeTask).toHaveBeenCalledWith('task-1');
  });

  it('surfaces pause directly in the toolbar while a run is actively executing', async () => {
    state.detail.status = 'running';
    state.detail.task.status = 'running';
    state.detail.presentation = { status: 'running' };
    state.detail.allowedCommands = ['add_wait', 'cancel'];
    state.detail.runs = [{ id: 'run-1', status: 'running', version: 1, contractVersion: 1 }] as TaskDetail['runs'];
    await render();

    const toolbar = container.querySelector('[aria-label="任务操作"]')!;
    expect(toolbar.textContent).toContain(copy.pauseTask);
    expect(toolbar.textContent).not.toContain('设置执行时间');

    const followUpChip = container.querySelector<HTMLButtonElement>('[aria-label="快捷追问"] button');
    expect(followUpChip).not.toBeNull();
    await act(async () => followUpChip?.click());
    expect(followUpTask).toHaveBeenCalledWith('task-1', '补充关键对比细节');
  });

  it('moves the task name into the dialog header after the large title scrolls away', async () => {
    let update: ((isIntersecting: boolean, bottom: number) => void) | undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (target.matches('.task-detail-scroll > header')) {
          update = (isIntersecting, bottom) => this.callback([
            { isIntersecting, boundingClientRect: { bottom } } as IntersectionObserverEntry,
          ], this as unknown as IntersectionObserver);
        }
      }
      unobserve() {}
      disconnect() {}
    });
    try {
      await renderView(<TaskDetailModal taskId="task-1" backgroundPath="/tasks" onClose={vi.fn()} />, '/tasks?task=task-1');
      const header = document.querySelector('[data-task-header-compact]')!;
      expect(header.getAttribute('data-task-header-compact')).toBe('false');
      act(() => update!(false, 80));
      expect(header.getAttribute('data-task-header-compact')).toBe('false');
      act(() => update!(false, -1));
      expect(header.getAttribute('data-task-header-compact')).toBe('true');
      expect(header.querySelector('[aria-hidden="false"]')?.textContent).toBe('Prepare report');
      act(() => update!(true, 80));
      expect(header.getAttribute('data-task-header-compact')).toBe('false');
      expect(header.querySelector('[aria-hidden="false"]')?.textContent).toBe('任务详情');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens with the selected title and waits until the entrance finishes to mount details', async () => {
    let finishEntrance!: () => void;
    const finished = new Promise<void>((resolve) => { finishEntrance = resolve; });
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
      configurable: true,
      value: () => [{ animationName: 'task-detail-enter', finished }],
    });
    try {
      await renderView(<TaskDetailModal taskId="task-1" initialTitle="Prepare report" backgroundPath="/assistant" onClose={vi.fn()} />, '/assistant?task=task-1');
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.querySelector('[data-task-header-compact]')?.textContent).toBe('Prepare report');
      expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
      expect(dialog.querySelector('.task-detail-scroll')).toBeNull();

      await act(async () => finishEntrance());
      expect(dialog.querySelector('.task-detail-scroll')).not.toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
    }
  });

  it('creates the task conversation on demand and opens it inside the project task dialog', async () => {
    const conversation = state.detail.conversation;
    state.detail.conversation = { taskId: 'task-1', assignmentEpoch: 0, status: 'idle', updatedAt: 1 };
    let completeCreation!: () => void;
    vi.mocked(ensureTaskConversation).mockImplementationOnce(() => new Promise((resolve) => {
      completeCreation = () => {
        state.detail = { ...state.detail, conversation };
        resolve({ ok: true, conversationId: 'conversation-1', agentId: 'main', created: true, conversation });
      };
    }));

    await renderView(<TaskDetailModal taskId="task-1" backgroundPath="/projects/project-1/tasks" onClose={vi.fn()} />, '/projects/project-1/tasks?task=task-1');
    const dialog = document.querySelector('[role="dialog"]')!;
    const chatPane = dialog.querySelector<HTMLElement>('aside[aria-label="任务会话"]')!;
    expect(chatPane.previousElementSibling?.getAttribute('role')).toBe('separator');
    expect(chatPane.previousElementSibling?.previousElementSibling?.classList.contains('task-detail-scroll')).toBe(true);
    expect(ensureTaskConversation).not.toHaveBeenCalled();

    const create = chatPane.querySelector('button')!;
    expect(create.textContent).toBe('创建会话');
    await act(async () => create.click());
    expect(create.disabled).toBe(true);
    expect(ensureTaskConversation).toHaveBeenCalledExactlyOnceWith('task-1');
    await act(async () => completeCreation());
    expect(chatPane.querySelector('[data-conversation="conversation-1"][data-task="task-1"][data-embedded="true"]')).not.toBeNull();
    expect(commandTask).not.toHaveBeenCalled();
  });

  it('lets the user retry creation in the detail page after an error', async () => {
    const conversation = state.detail.conversation;
    state.detail.conversation = { taskId: 'task-1', assignmentEpoch: 0, status: 'idle', updatedAt: 1 };
    vi.mocked(ensureTaskConversation)
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockImplementationOnce(async () => {
        state.detail = { ...state.detail, conversation };
        return { ok: true, conversationId: 'conversation-1', agentId: 'main', created: true, conversation };
      });
    await render();
    expect(ensureTaskConversation).not.toHaveBeenCalled();
    await act(async () => button('创建会话').click());
    expect(container.querySelector('aside[aria-label="任务会话"] [role="alert"]')?.textContent).toBe('任务会话创建失败');
    await act(async () => button('重试创建').click());
    expect(container.querySelector('[data-conversation="conversation-1"]')).not.toBeNull();
  });

  it('focuses on inline user input without a duplicate toolbar CTA or empty deliverables card', async () => {
    state.detail.status = 'waiting_user';
    state.detail.task.status = 'waiting_user';
    state.detail.presentation = { status: 'waiting_user', primaryAction: { type: 'resolve_wait', waitId: 'wait-1' } };
    state.detail.waits = [{ id: 'wait-1', taskId: 'task-1', status: 'active', createdAt: 1, kind: 'user_input', reason: 'Choose audience', condition: { choices: ['Designers'] } }] as TaskDetail['waits'];
    state.detail.attention = [{ kind: 'input_required', summary: 'Choose audience' }] as TaskDetail['attention'];
    state.detail.allowedCommands = ['resolve_wait'];
    await render();

    expect(button('处理待办')).toBeUndefined();
    expect(button('和智能体讨论')).toBeUndefined();
    expect(container.querySelector('[aria-label="交付结果"]')).toBeNull();

    const current = container.querySelector('[aria-label="当前需要处理"]')!;
    expect(current.textContent).toContain('需要你处理');
    expect(current.querySelector('textarea')).not.toBeNull();
    act(() => button('Designers').click());
    await act(async () => current.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(commandTask).toHaveBeenCalledWith('task-1', expect.objectContaining({ type: 'resolve_wait', resolution: { kind: 'user_answer', answer: 'Designers' } }), 3, expect.any(String));
  });

  it('keeps approval and denial in the first action section', async () => {
    state.detail.status = 'waiting_user';
    state.detail.task.status = 'waiting_user';
    state.detail.presentation = { status: 'waiting_user', primaryAction: { type: 'resolve_wait', waitId: 'wait-1' } };
    state.detail.waits = [{ id: 'wait-1', taskId: 'task-1', status: 'active', createdAt: 1, kind: 'approval', reason: 'Publish report?', condition: { capability: 'publish' } }] as TaskDetail['waits'];
    state.detail.allowedCommands = ['resolve_wait'];
    await render();
    expect(button('处理待办')).toBeUndefined();
    expect(button('批准').closest('[aria-label="当前需要处理"]')).not.toBeNull();
    await act(async () => button('拒绝并暂停').click());
    expect(commandTask).toHaveBeenCalledWith('task-1', expect.objectContaining({ resolution: { kind: 'task_approval', decision: 'deny' } }), 3, expect.any(String));
  });

  it('shows a terminal summary while retaining reopen and hides view-results when there are no results', async () => {
    state.detail.status = 'cancelled';
    state.detail.task.status = 'cancelled';
    state.detail.presentation = { status: 'cancelled', primaryAction: { type: 'view_results' } };
    state.detail.allowedCommands = ['reopen'];
    await render();
    expect(container.querySelector('[aria-label="当前需要处理"]')?.textContent).toContain('任务已取消');
    expect(button('查看结果')).toBeUndefined();
    await act(async () => button(copy.reopenTask).click());
    expect(commandTask).toHaveBeenCalledWith('task-1', { type: 'reopen' }, 3);
  });

  it('resumes a paused task while keeping its blocking reason visible', async () => {
    state.detail.status = 'waiting_user';
    state.detail.task.status = 'waiting_user';
    state.detail.presentation = { status: 'waiting_user', primaryAction: { type: 'resume', waitId: 'pause-1' } };
    state.detail.waits = [{ id: 'pause-1', taskId: 'task-1', status: 'active', createdAt: 1, kind: 'paused', reason: 'Waiting for revised scope', condition: {} }] as TaskDetail['waits'];
    state.detail.allowedCommands = ['resolve_wait'];
    await render();
    expect(container.querySelector('[aria-label="当前需要处理"]')?.textContent).toContain('Waiting for revised scope');
    await act(async () => button(copy.resumeTask).click());
    expect(commandTask).toHaveBeenCalledWith('task-1', { type: 'resolve_wait', waitId: 'pause-1' }, 3);
  });

  it('retains the chat fallback when the wait cannot be resolved inline', async () => {
    state.detail.status = 'waiting_user';
    state.detail.task.status = 'waiting_user';
    state.detail.presentation = { status: 'waiting_user', primaryAction: { type: 'resolve_wait', waitId: 'connection-1' } };
    state.detail.waits = [{ id: 'connection-1', taskId: 'task-1', status: 'active', createdAt: 1, kind: 'approval', reason: 'Connect account', condition: { type: 'connection' } }] as TaskDetail['waits'];
    state.detail.attention = [{ kind: 'approval_required', summary: 'Connect your publishing account' }] as TaskDetail['attention'];
    state.detail.allowedCommands = ['resolve_wait'];
    await render();
    const current = container.querySelector('[aria-label="当前需要处理"]')!;
    expect(current.querySelector('form')).toBeNull();
    expect(current.querySelector('a')?.getAttribute('href')).toBe('/chat/task/task-1');
    expect(current.textContent).toContain('Connect your publishing account');
  });

  it('keeps action failures visible in the sticky toolbar', async () => {
    vi.mocked(commandTask).mockRejectedValueOnce(new Error('Conflict'));
    await render();
    await act(async () => button(copy.runTask).click());
    expect(container.querySelector('[aria-label="任务操作"] [role="alert"]')?.textContent).toBe(copy.actionFailed);
  });

  it('switches between overview and chat tabs cleanly on compact layouts', async () => {
    await render();
    const chatTab = [...container.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(item => item.textContent?.trim() === '对话')!;
    expect(chatTab.getAttribute('aria-selected')).toBe('false');
    act(() => chatTab.click());
    expect(chatTab.getAttribute('aria-selected')).toBe('true');
  });

  it('opens scheduling in the task page instead of linking to the automation page', async () => {
    await render();
    const schedule = button('设置执行时间');
    expect(schedule.tagName).toBe('BUTTON');
    act(() => schedule.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('input[data-test-date-time-picker]')).not.toBeNull();
    expect(container.textContent).toContain('Prepare report');
  });

  function savedSchedule(): Automation {
    return {
      id: 'existing-schedule', name: 'Report schedule', enabled: true, updatedAtMs: 42,
      trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2099-10-28T06:30:00.000Z' } },
      action: { kind: 'task_command', taskId: 'task-1', command: { type: 'start', executor: { kind: 'agent', agentId: 'main' } } },
      state: { nextRunAtMs: Date.parse('2099-10-28T06:30:00.000Z') }, delivery: { notificationPolicy: 'attention', destinations: [] }, conversationMode: 'new_session', createdAtMs: 1,
    };
  }

  it('reopens a newly created schedule for editing instead of creating another automation', async () => {
    const saved = savedSchedule();
    vi.mocked(automationApi.create).mockResolvedValue({ automation: saved });
    vi.mocked(automationApi.update).mockResolvedValue({ automation: saved });
    await render(); act(() => button('设置执行时间').click());
    const time = document.querySelector<HTMLInputElement>('input[data-test-date-time-picker]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time, '2099-10-28T14:30');
      time.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    const done = [...document.querySelectorAll('button')].find((item) => item.textContent === '完成')!;
    act(() => done.click());
    expect(container.querySelector('[aria-label="执行时间"]')?.textContent).toContain('下次执行：2099');
    expect(button('设置执行时间')).toBeUndefined();
    act(() => button('管理执行时间').click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('修改执行时间');
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(automationApi.create).toHaveBeenCalledOnce();
    expect(automationApi.update).toHaveBeenCalledWith(saved.id, expect.objectContaining({ expectedRevision: 42 }));
  });

  it('loads saved schedules on revisit and cancellation updates the card without navigation', async () => {
    const saved = savedSchedule(); state.automations = [saved];
    vi.mocked(automationApi.update).mockResolvedValue({ automation: { ...saved, enabled: false } });
    await render();
    expect(button('设置执行时间')).toBeUndefined();
    expect(button('管理执行时间')).toBeDefined();
    await act(async () => button('取消定时执行').click());
    expect(container.textContent).toContain('已取消，不再自动执行');
    expect(button('设置执行时间')).toBeUndefined();
    expect(automationApi.create).not.toHaveBeenCalled();
  });

  it('blocks creation before existing schedules have loaded', async () => {
    state.schedulesLoading = true; await render();
    expect(button('设置执行时间').disabled).toBe(true);
    act(() => button('设置执行时间').click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

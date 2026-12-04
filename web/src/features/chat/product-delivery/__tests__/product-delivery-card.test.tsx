// @vitest-environment jsdom

import type { ProductDeliveryEnvelope } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/automations/automation-api', () => ({
  automationApi: { get: vi.fn(async () => ({ automation: {
    id: 'automation-1', name: 'Memory daily reconciliation', enabled: true,
    action: { kind: 'agent', instruction: 'Review.' }, trigger: { kind: 'manual' },
    state: {}, conversationMode: 'new_session', delivery: { notificationPolicy: 'attention', destinations: [] },
    createdAtMs: 1, updatedAtMs: 1,
  } })) },
}));

vi.mock('@/features/tasks/home-api', () => ({
  fetchTask: vi.fn(async () => ({ task: {} })),
  retryTask: vi.fn(),
}));

import { fetchTask, retryTask, type TaskDetail } from '@/features/tasks/home-api';
import { AssistantResultTail } from '@/features/chat/messages/assistant-result-tail';
import type { AssistantTurnViewModel } from '@/features/chat/messages/assistant-turn-view-model';
import { productDeliveryReferences } from '@/features/chat/product-delivery/product-delivery-model';
import { useLocaleStore } from '@/stores/locale-store';
import { useWorkspacePreviewStore } from '@/stores/workspace-preview-store';
import { AutomationConfigurationContext } from '@/features/automations/automation-configuration-context';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location" data-agent-id={location.state?.agentId}>{`${location.pathname}${location.search}`}</output>;
}

function renderDelivery(delivery: ProductDeliveryEnvelope, conversationId?: string) {
  const view: AssistantTurnViewModel = {
    answerContent: [],
    workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
    answer: { started: true, showStreamingCursor: false },
    lifecycle: { state: 'completed' },
    outcome: undefined,
    deliveries: [{ key: 'delivery-1', delivery }],
    sources: [],
  };
  return <AssistantResultTail view={view} conversationId={conversationId} />;
}

describe('AssistantResultTail product deliveries', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  it('keeps the execution card visible inside configuration chat and opens that execution', async () => {
    const delivery: ProductDeliveryEnvelope = { version: 2, operation: 'started', primary: { kind: 'automation', id: 'automation-1', runId: 'original-run', title: 'Progress', capabilities: ['open'] } };
    await act(async () => root.render(<MemoryRouter initialEntries={['/chat/config']}><AutomationConfigurationContext.Provider value={true}>{renderDelivery(delivery)}</AutomationConfigurationContext.Provider><LocationProbe /></MemoryRouter>));
    const link = Array.from(container.querySelectorAll('a')).find(anchor => anchor.textContent?.includes('查看运行情况'));
    expect(link).toBeDefined();
    await act(async () => link!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toContain('run%3Doriginal-run');
  });

  it('shows only the latest task when one turn created duplicate tasks with the same title', () => {
    const deliveries = [
      { key: 'first', delivery: { version: 2, operation: 'started', primary: {
        kind: 'task', id: 'old-task', title: 'Personal AI 最新产品方向调研', capabilities: ['open'],
      } } },
      { key: 'second', delivery: { version: 2, operation: 'started', primary: {
        kind: 'task', id: 'new-task', title: 'Personal AI 最新产品方向调研', capabilities: ['open'],
      } } },
    ] satisfies AssistantTurnViewModel['deliveries'];
    expect(productDeliveryReferences(deliveries).map(({ reference }) => reference.id)).toEqual(['new-task']);
  });

  it('shows same-title search results and separates task details from task chat', async () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'opened',
      presentation: { kind: 'table', query: 'Launch', truncated: false, items: [
        { kind: 'task', id: 'one', title: 'Launch', projectTitle: 'North', capabilities: ['open', 'continue_in_chat'] },
        { kind: 'task', id: 'two', title: 'Launch', projectTitle: 'South', capabilities: ['open', 'continue_in_chat'] },
      ] },
    };
    await act(async () => root.render(<MemoryRouter initialEntries={['/chat/source']}>
      {renderDelivery(delivery)}<LocationProbe />
    </MemoryRouter>));
    const rows = container.querySelectorAll('[data-product-delivery="task"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('North');
    expect(rows[1].textContent).toContain('South');
    const [view, follow] = rows[1].querySelectorAll('button');
    await act(async () => view.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/source?task=two');
    await act(async () => follow.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/task/two');
  });

  it('retries the failed run from the task card and shows the queue receipt', async () => {
    vi.mocked(fetchTask).mockResolvedValueOnce({ task: { phase: 'active' }, operationalState: 'failed', waits: [],
      presentation: { status: 'failed', primaryAction: { type: 'retry_run', runId: 'failed-news-run' } } } as unknown as TaskDetail);
    vi.mocked(retryTask).mockResolvedValueOnce({ status: 'queued', taskId: 'news-task', runId: 'retried-news-run' });
    const delivery: ProductDeliveryEnvelope = { version: 2, operation: 'started', primary: {
      kind: 'task', id: 'news-task', title: 'AI 新闻', capabilities: ['open'],
    } };
    await act(async () => root.render(<MemoryRouter>{renderDelivery(delivery)}</MemoryRouter>));
    const button = [...container.querySelectorAll('button')].find(item => item.textContent === '重试任务');
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(retryTask).toHaveBeenCalledWith('news-task', 'failed-news-run');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('任务已排队');
  });

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'zh' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useWorkspacePreviewStore.getState().setPath(null);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('opens the newly created expert or starts a chat with that expert', async () => {
    const delivery: ProductDeliveryEnvelope = { version: 2, operation: 'created', primary: {
      kind: 'agent', id: 'weekly-report', title: '周报智能体', capabilities: ['open', 'edit'],
    } };
    const render = () => <MemoryRouter initialEntries={['/chat/setup']}>{renderDelivery(delivery)}<LocationProbe /></MemoryRouter>;
    await act(async () => root.render(render()));
    const settings = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('编辑设置'));
    expect(settings?.textContent).toContain('周报智能体');
    await act(async () => settings!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toContain('/capabilities/agents/weekly-report');

    const startChat = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.trim() === '开始对话');
    await act(async () => startChat!.click());
    const location = container.querySelector('[data-testid="location"]');
    expect(location?.textContent).toBe('/chat/new?projectScope=none');
    expect(location?.getAttribute('data-agent-id')).toBe('weekly-report');
  });

  it('does not render read-only query results in the delivery tail', () => {
    act(() => root.render(<MemoryRouter>{renderDelivery({ version: 2, operation: 'opened', presentation: {
      kind: 'table', truncated: true, items: [{ kind: 'task', id: 'task/one', title: '<img src=x>', status: 'ready', capabilities: ['open', 'run'] }],
    } })}</MemoryRouter>));
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-turn-tail]')).toBeNull();
    expect(container.textContent).not.toContain('<img src=x>');
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it('does not render an empty query as a turn result', () => {
    act(() => root.render(<MemoryRouter>{renderDelivery({ version: 2, operation: 'opened', presentation: {
      kind: 'table', truncated: false, items: [],
    } })}</MemoryRouter>));

    expect(container.querySelector('[data-turn-tail]')).toBeNull();
    expect(container.textContent).not.toContain('没有匹配结果');
    expect(container.querySelector('table')).toBeNull();
  });

  it('does not mix read-only query results into a turn result', () => {
    const view: AssistantTurnViewModel = {
      answerContent: [],
      workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
      answer: { started: true, showStreamingCursor: false },
      lifecycle: { state: 'completed' },
      outcome: undefined,
      deliveries: [
        { key: 'empty', delivery: { version: 2, operation: 'opened', presentation: { kind: 'table', truncated: false, items: [] } } },
        { key: 'result', delivery: { version: 2, operation: 'opened', presentation: { kind: 'table', truncated: false,
          items: [{ kind: 'note', id: 'note-1', title: 'Research note', capabilities: ['open'] }] } } },
      ],
      sources: [],
    };

    act(() => root.render(<MemoryRouter><AssistantResultTail view={view} /></MemoryRouter>));

    expect(container.textContent).not.toContain('Research note');
    expect(container.textContent).not.toContain('没有匹配结果');
    expect(container.querySelector('[data-turn-tail]')).toBeNull();
  });

  it('renders proposed replacements without applying them or rendering HTML', () => {
    act(() => root.render(<MemoryRouter>{renderDelivery({ version: 2, operation: 'opened', presentation: {
      kind: 'diff', title: 'Preview', truncated: false, edits: [{ from: 0, to: 5, text: '<script>unsafe()</script>' }],
    } })}</MemoryRouter>));
    expect(container.textContent).toContain('尚未应用');
    expect(container.querySelector('script')).toBeNull();
    act(() => container.querySelector('summary')!.click());
    expect(container.querySelector('details')?.open).toBe(true);
    expect(container.querySelector('pre')?.textContent).toBe('<script>unsafe()</script>');
    expect(container.querySelector('button')).toBeNull();
  });

  it('uses the borderless Note result row itself as the only action', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'updated',
      primary: {
        kind: 'note',
        id: 'note-1',
        title: '财经新闻整理',
        capabilities: ['open', 'continue_in_chat'],
      },
    };

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-1']}>
          <Routes>
            <Route
              path="*"
              element={(
                <>
                  {renderDelivery(delivery)}
                  <LocationProbe />
                </>
              )}
            />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('财经新闻整理');
    expect(container.textContent).not.toContain('打开笔记');
    expect(container.textContent).not.toContain('在对话中继续');
    expect(container.querySelectorAll('button')).toHaveLength(1);
    expect(container.querySelector('[data-turn-tail]')).not.toBeNull();
    expect(container.querySelector('[data-turn-tail-tip]')).toBeNull();

    act(() => container.querySelector('button')?.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/chat/session-1?note=note-1',
    );
  });

  it('opens the saved automation directly in the preview modal without expanding inline', async () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'started',
      primary: {
        kind: 'automation',
        id: 'automation-1',
        title: 'Memory daily reconciliation',
        status: 'enabled',
        summary: 'Run deterministic daily_reconciliation without model inference.',
        capabilities: ['open', 'continue_in_chat'],
      },
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-1']}>
          <LocationProbe />
          {renderDelivery(delivery)}
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('details')).toBeNull();
    const link = container.querySelector<HTMLAnchorElement>('a[data-product-delivery="automation"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('Memory daily reconciliation');
    expect(container.textContent).not.toContain('继续在对话中处理');
    expect(container.textContent).not.toContain('已就绪');
    expect(container.textContent).not.toContain('enabled');
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.querySelector('[data-turn-tail]')).not.toBeNull();

    await act(async () => link!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/chat/session-1?preview=%2Fautomations%3Fautomation%3Dautomation-1',
    );
  });

  it('opens a scheduled task in the modal over the Personal AI conversation', async () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'created',
      primary: { kind: 'automation', id: 'automation-1', title: 'AI 新闻早报', capabilities: ['open'] },
    };
    await act(async () => root.render(<MemoryRouter initialEntries={['/assistant']}>
      <LocationProbe />
      {renderDelivery(delivery)}
    </MemoryRouter>));

    expect(container.querySelector('details')).toBeNull();
    const link = container.querySelector<HTMLAnchorElement>('a[data-product-delivery="automation"]');
    expect(link).not.toBeNull();
    await act(async () => link!.click());

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/assistant?preview=%2Fautomations%3Fautomation%3Dautomation-1',
    );
  });

  it('presents a delegated task as one clear entry without raw runtime state or a second action', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'started',
      primary: {
        kind: 'task', id: 'task-1', title: 'Research products', status: 'idle',
        capabilities: ['open', 'continue_in_chat'],
      },
    };
    act(() => root.render(<MemoryRouter>{renderDelivery(delivery)}</MemoryRouter>));
    expect(container.textContent).toContain('Research products');
    expect(container.textContent).toContain('已交办');
    expect(container.textContent).not.toContain('idle');
    expect(container.textContent).not.toContain('继续');
    expect(container.querySelectorAll('[data-product-delivery="task"] button')).toHaveLength(1);
  });

  it.each([
    ['queued', 'Starting soon', '即将开始'],
    ['running', 'In progress', '正在进行'],
    ['verifying', 'Checking the result', '正在核对结果'],
    ['waiting', 'Waiting', '暂时等待'],
    ['blocked', 'Needs attention', '需要处理'],
    ['completed', 'Completed', '已完成'],
  ])('updates the %s task status when the interface language changes', (status, en, zh) => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'started',
      primary: {
        kind: 'task', id: `localized-${status}`, title: 'English Weekly Plan — One Page',
        status, capabilities: ['open'],
      },
    };
    useLocaleStore.setState({ language: 'en' });
    act(() => root.render(<MemoryRouter>{renderDelivery(delivery)}</MemoryRouter>));
    const row = container.querySelector('[data-product-delivery="task"]');
    expect(row?.textContent).toContain(en);
    expect(row?.textContent).not.toContain(zh);

    act(() => useLocaleStore.setState({ language: 'zh' }));
    expect(row?.textContent).toContain(zh);
    expect(row?.textContent).not.toContain(en);
    expect(row?.textContent).toContain('English Weekly Plan — One Page');

    act(() => useLocaleStore.setState({ language: 'en' }));
    expect(row?.textContent).toContain(en);
    expect(row?.textContent).not.toContain(zh);
  });

  it('opens a delegated task in the modal over the Personal AI conversation', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'started',
      primary: { kind: 'task', id: 'task-1', title: 'Create an illustration', capabilities: ['open'] },
    };
    act(() => root.render(<MemoryRouter initialEntries={['/assistant']}>
      <LocationProbe />
      {renderDelivery(delivery)}
    </MemoryRouter>));

    act(() => container.querySelector<HTMLButtonElement>('[data-product-delivery="task"] button')?.click());

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/assistant?task=task-1');
  });

  it('opens a generated Markdown file in the workspace preview', () => {
    const fileId = `space.${btoa('reports/personal-ai-2026-report.md').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    act(() => root.render(<MemoryRouter>{renderDelivery({
      version: 2,
      operation: 'updated',
      primary: { kind: 'file', id: fileId, title: 'personal-ai-2026-report.md', capabilities: ['preview'] },
    }, 'worker-session')}</MemoryRouter>));

    const button = container.querySelector<HTMLButtonElement>('[data-product-delivery="file"] button');
    expect(button?.disabled).toBe(false);
    act(() => button?.click());
    expect(useWorkspacePreviewStore.getState()).toMatchObject({
      path: 'reports/personal-ai-2026-report.md',
      conversationId: 'worker-session',
    });
  });

  it('does not render a read-only object below the assistant message', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'opened',
      primary: {
        kind: 'project',
        id: 'project-1',
        title: 'today-cloud',
        status: 'active',
        capabilities: ['open', 'continue_in_chat'],
      },
    };

    act(() => {
      root.render(
        <MemoryRouter>
          {renderDelivery(delivery)}
        </MemoryRouter>,
      );
    });

    expect(container.textContent).not.toContain('today-cloud');
    expect(container.querySelector('[data-turn-tail]')).toBeNull();
  });

  it('keeps a visible boundary for failed deliveries', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'failed',
      primary: {
        kind: 'automation',
        id: 'automation-1',
        title: 'Memory daily reconciliation',
        status: 'failed',
        capabilities: [],
      },
    };

    act(() => {
      root.render(
        <MemoryRouter>
          {renderDelivery(delivery)}
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('失败');
    expect(container.querySelector('[data-turn-tail]')).not.toBeNull();
  });

  it('groups multiple resources under one tail with separated rows', () => {
    const first: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'created',
      primary: { kind: 'task', id: 'task-1', title: '准备发布', capabilities: ['open'] },
    };
    const second: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'created',
      primary: { kind: 'note', id: 'note-1', title: '发布说明', capabilities: ['open'] },
    };

    act(() => root.render(
      <MemoryRouter>
        <AssistantResultTail view={{
          answerContent: [],
          workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
          answer: { started: true, showStreamingCursor: false },
          lifecycle: { state: 'completed' },
          outcome: undefined,
          deliveries: [
            { key: 'first', delivery: first },
            { key: 'second', delivery: second },
          ],
          sources: [],
        }} />
      </MemoryRouter>,
    ));

    expect(container.querySelectorAll('[data-turn-tail]')).toHaveLength(1);
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelectorAll('[data-turn-tail-tip]')).toHaveLength(0);
  });

  it('collapses multiple operated files behind a clickable file count', () => {
    const files: ProductDeliveryEnvelope[] = [
      { version: 2, operation: 'updated', primary: { kind: 'file', id: 'one', title: '.scrub_tmp.py', summary: '3512 bytes written', capabilities: [] } },
      { version: 2, operation: 'updated', primary: { kind: 'file', id: 'two', title: '.scan2_tmp.py', summary: '1392 bytes written', capabilities: [] } },
      { version: 2, operation: 'updated', primary: { kind: 'file', id: 'three', title: '.fts_tmp.py', summary: '2415 bytes written', capabilities: [] } },
    ];

    act(() => root.render(
      <MemoryRouter>
        <AssistantResultTail view={{
          answerContent: [],
          workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
          answer: { started: true, showStreamingCursor: false },
          lifecycle: { state: 'completed' },
          outcome: undefined,
          deliveries: files.map((delivery, index) => ({ key: `file-${index}`, delivery })),
          sources: [],
        }} />
      </MemoryRouter>,
    ));

    const fileGroup = container.querySelector<HTMLDetailsElement>('[data-product-file-group] details');
    expect(fileGroup?.open).toBe(false);
    expect(fileGroup?.querySelector('summary')?.textContent).toContain('3 个文件');
    expect(fileGroup?.querySelectorAll('[data-product-delivery="file"]')).toHaveLength(3);

    act(() => fileGroup?.querySelector('summary')?.click());
    expect(fileGroup?.open).toBe(true);
  });

  it('shows outcome attachments once when they supersede matching file deliveries', () => {
    const files: ProductDeliveryEnvelope[] = [
      { version: 2, operation: 'updated', primary: { kind: 'file', id: 'file-one', title: 'index.html', capabilities: ['preview'] } },
      { version: 2, operation: 'updated', primary: { kind: 'file', id: 'file-two', title: 'app.js', capabilities: ['preview'] } },
    ];
    const view: AssistantTurnViewModel = {
      answerContent: [],
      workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
      answer: { started: true, showStreamingCursor: false },
      lifecycle: { state: 'completed' },
      deliveries: files.map((delivery, index) => ({ key: `file-${index}`, delivery })),
      outcome: {
        version: 1,
        outcomeId: 'outcome-1',
        runId: 'run-1',
        turnId: 'turn-1',
        status: 'succeeded',
        deliverables: [
          { artifactId: 'snapshot-one', sourceFileId: 'file-one', title: 'index.html', kind: 'site', availability: 'available', location: 'workspace', capabilities: ['preview'], uri: 'xopc-file:file-one' },
          { artifactId: 'file-two', title: 'app.js', kind: 'file', availability: 'available', location: 'workspace', capabilities: ['preview'], uri: 'xopc-file:file-two' },
        ],
        evidence: [],
        createdAt: '2026-09-23T00:00:00Z',
      },
      sources: [],
    };

    act(() => root.render(<MemoryRouter><AssistantResultTail view={view} /></MemoryRouter>));

    expect(container.querySelectorAll('[data-product-file-group]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-result-attachment-group]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-result-attachment]')).toHaveLength(2);
    expect(container.querySelectorAll('summary')).toHaveLength(1);
    expect(container.querySelector('summary')?.textContent).toContain('2 个文件');
  });

  it('shows product objects and outcome files in the tail with generated images above it', () => {
    const delivery: ProductDeliveryEnvelope = {
      version: 2,
      operation: 'created',
      primary: { kind: 'task', id: 'task-1', title: '发布任务', capabilities: ['open'] },
    };
    const view: AssistantTurnViewModel = {
      answerContent: [],
      workLog: { items: [], active: false, status: 'completed', expandedByDefault: false, compact: false },
      answer: { started: true, showStreamingCursor: false },
      lifecycle: { state: 'completed' },
      deliveries: [{ key: 'delivery', delivery }],
      outcome: {
        version: 1,
        outcomeId: 'outcome-1',
        runId: 'run-1',
        turnId: 'turn-1',
        status: 'succeeded',
        createdAt: '2026-09-22T00:00:00Z',
        evidence: [],
        deliverables: [{
          artifactId: 'report',
          title: 'report.pdf',
          kind: 'pdf',
          availability: 'available',
          location: 'workspace',
          capabilities: ['preview'],
          uri: 'media://report.pdf',
        }],
      },
      attachments: [{ id: 'image', name: 'cover.png', type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }],
      sources: [],
    };

    act(() => root.render(<MemoryRouter><AssistantResultTail view={view} /></MemoryRouter>));

    expect(container.querySelectorAll('[data-turn-tail]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-result-attachment]')).toHaveLength(1);
    expect(container.querySelector('[data-result-attachment-group]')).toBeNull();
    expect(container.querySelector('img[alt="cover.png"]')).not.toBeNull();
    expect(container.textContent).toContain('发布任务');
    expect(container.textContent).toContain('report.pdf');
  });
});

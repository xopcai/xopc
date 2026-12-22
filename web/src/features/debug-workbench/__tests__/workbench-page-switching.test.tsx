// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import type { WorkbenchRunPayload, WorkbenchRunsResponse, WorkbenchSpanRecord } from '../workbench-api';
import { WorkbenchPage } from '../workbench-page';

const apiMocks = vi.hoisted(() => ({
  fetchWorkbenchRuns: vi.fn(),
  fetchWorkbenchRun: vi.fn(),
  fetchWorkbenchRunByRunId: vi.fn(),
  fetchWorkbenchBlobs: vi.fn(),
  fetchConversationDispatchedAgents: vi.fn(),
  stopWorkbenchSubagent: vi.fn(),
}));

vi.mock('../workbench-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workbench-api')>();
  return {
    ...actual,
    fetchWorkbenchRuns: (...args: unknown[]) => apiMocks.fetchWorkbenchRuns(...args),
    fetchWorkbenchRun: (...args: unknown[]) => apiMocks.fetchWorkbenchRun(...args),
    fetchWorkbenchRunByRunId: (...args: unknown[]) => apiMocks.fetchWorkbenchRunByRunId(...args),
    fetchWorkbenchBlobs: (...args: unknown[]) => apiMocks.fetchWorkbenchBlobs(...args),
    fetchConversationDispatchedAgents: (...args: unknown[]) => apiMocks.fetchConversationDispatchedAgents(...args),
    stopWorkbenchSubagent: (...args: unknown[]) => apiMocks.stopWorkbenchSubagent(...args),
  };
});

function makeSpan(traceId: string, model: string, convId: string, startedAt: number): WorkbenchSpanRecord {
  return {
    traceId,
    spanId: `${traceId}-root`,
    name: 'agent.run',
    type: 'agent',
    startedAt,
    endedAt: startedAt + 1200,
    status: 'success',
    stats: {
      generations: 1,
      toolCalls: 0,
      toolErrors: 0,
      tokens: 1200,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCostUsd: 0,
      unknownCostCalls: 0,
      hasIntervention: false,
      model,
    },
    attributes: {
      'xopc.conversationId': convId,
      'xopc.agentId': 'coder',
    },
  };
}

function makePayload(trace: WorkbenchSpanRecord, assistantText: string): WorkbenchRunPayload {
  const genSpan: WorkbenchSpanRecord = {
    traceId: trace.traceId,
    spanId: `${trace.traceId}-gen-1`,
    parentSpanId: trace.spanId,
    name: 'llm.generation',
    type: 'generation',
    startedAt: trace.startedAt + 100,
    endedAt: trace.startedAt + 1100,
    status: 'success',
    attributes: {
      'gen_ai.request.model': trace.stats?.model ?? 'gpt-test',
      'gen_ai.usage.input_tokens': 1000,
      'gen_ai.usage.output_tokens': 200,
      'xopc.assistantText': assistantText,
    },
  };

  return {
    trace,
    spans: [trace, genSpan],
    blobs: {},
    executionContextAudits: [],
    usageEvents: [],
    relatedTraces: [],
    childRuns: [],
    delegatedTasks: [],
    workbenchCaptureEnabled: true,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('WorkbenchPage switching stability', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useLocaleStore.setState({ language: 'zh' });
    usePageHeaderStore.getState().clearPageHeader();
    window.localStorage.removeItem('xopc-workbench-sidebar-collapsed');
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    usePageHeaderStore.getState().clearPageHeader();
  });

  it('keeps runs list and previous detail mounted without skeleton flash when switching traces', async () => {
    const traceA = makeSpan('trace-aaa', 'model-alpha', 'conv-1', 1_700_000_000_000);
    const traceB = makeSpan('trace-bbb', 'model-beta', 'conv-2', 1_700_000_060_000);
    const payloadA = makePayload(traceA, 'Alpha response content');
    const payloadB = makePayload(traceB, 'Beta response content');
    const deferredB = createDeferred<WorkbenchRunPayload>();

    const listResponse: WorkbenchRunsResponse = {
      traces: [traceA, traceB],
      nextCursor: null,
      workbenchCaptureEnabled: true,
    };

    apiMocks.fetchWorkbenchRuns.mockImplementation(async (params: URLSearchParams) => {
      if (params.get('conversationId') === 'conv-1') {
        return { traces: [traceA], nextCursor: null, workbenchCaptureEnabled: true };
      }
      if (params.get('conversationId') === 'conv-2') {
        return { traces: [traceB], nextCursor: null, workbenchCaptureEnabled: true };
      }
      return listResponse;
    });

    apiMocks.fetchWorkbenchRun.mockImplementation(async (traceId: string) => {
      if (traceId === 'trace-aaa') return payloadA;
      if (traceId === 'trace-bbb') return deferredB.promise;
      throw new Error(`Unexpected traceId: ${traceId}`);
    });

    apiMocks.fetchConversationDispatchedAgents.mockResolvedValue({
      childRuns: [],
      delegatedTasks: [],
    });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
          <MemoryRouter initialEntries={['/debug']}>
            <WorkbenchPage />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial trace A is loaded and rendered in the main pane.
    const main = container.querySelector('main');
    expect(main?.textContent).toContain('model-alpha');
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();

    const listCallsBeforeClick = apiMocks.fetchWorkbenchRuns.mock.calls.filter(
      ([params]) => !(params as URLSearchParams).has('conversationId'),
    ).length;
    expect(listCallsBeforeClick).toBe(1);

    // Click second trace in the sidebar while its detail request is still pending.
    const buttons = Array.from(container.querySelectorAll('aside button'));
    const traceBButton = buttons.find((btn) => btn.textContent?.includes('model-beta'));
    expect(traceBButton).toBeTruthy();

    await act(async () => {
      traceBButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Clicking another trace must NOT refetch the sidebar list or flash WorkbenchSkeleton.
    const listCallsAfterClick = apiMocks.fetchWorkbenchRuns.mock.calls.filter(
      ([params]) => !(params as URLSearchParams).has('conversationId'),
    ).length;
    expect(listCallsAfterClick).toBe(1);
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    // Previous content remains mounted while the new trace loads, and clicked row highlights immediately.
    expect(main?.textContent).toContain('model-alpha');
    expect(traceBButton!.className).toContain('bg-surface-active');

    // Resolve trace B detail and verify smooth transition to the new trace.
    await act(async () => {
      deferredB.resolve(payloadB);
      await deferredB.promise;
      await Promise.resolve();
    });

    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(main?.textContent).toContain('model-beta');
  });

  it('collapses and expands the left runs list smoothly like notes and persists state', async () => {
    const traceA = makeSpan('trace-aaa', 'model-alpha', 'conv-1', 1_700_000_000_000);
    apiMocks.fetchWorkbenchRuns.mockResolvedValue({
      traces: [traceA],
      nextCursor: null,
      workbenchCaptureEnabled: true,
    });
    apiMocks.fetchWorkbenchRun.mockResolvedValue(makePayload(traceA, 'Alpha'));
    apiMocks.fetchConversationDispatchedAgents.mockResolvedValue({ childRuns: [], delegatedTasks: [] });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
          <MemoryRouter initialEntries={['/debug']}>
            <WorkbenchPage />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const collapseBtn = container.querySelector<HTMLButtonElement>('button[aria-label="收起运行列表"]');
    expect(collapseBtn).not.toBeNull();
    expect(usePageHeaderStore.getState().startExtra).toBeNull();

    await act(async () => {
      collapseBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const collapsedWrapper = container.querySelector<HTMLDivElement>('[data-sidebar-collapsed="true"]');
    expect(collapsedWrapper).not.toBeNull();
    expect(collapsedWrapper?.style.width).toBe('0px');
    expect(window.localStorage.getItem('xopc-workbench-sidebar-collapsed')).toBe('true');
    expect(usePageHeaderStore.getState().startExtra).not.toBeNull();
  });

  it('opens request inspector from Request #1 divider and closes drawer cleanly', async () => {
    const traceA = makeSpan('trace-aaa', 'model-alpha', 'conv-1', 1_700_000_000_000);
    apiMocks.fetchWorkbenchRuns.mockResolvedValue({
      traces: [traceA],
      nextCursor: null,
      workbenchCaptureEnabled: true,
    });
    apiMocks.fetchWorkbenchRun.mockResolvedValue(makePayload(traceA, 'Alpha'));
    apiMocks.fetchConversationDispatchedAgents.mockResolvedValue({ childRuns: [], delegatedTasks: [] });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
          <MemoryRouter initialEntries={['/debug']}>
            <WorkbenchPage />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const reqBtn = container.querySelector<HTMLButtonElement>('button[data-request-boundary="1"]');
    expect(reqBtn).not.toBeNull();

    await act(async () => {
      reqBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const drawer = container.querySelector('aside[aria-label="事件详情"]');
    expect(drawer?.textContent).toContain('请求 #1');
    expect(drawer?.textContent).toContain('用量与缓存');

    const closeBtn = drawer?.querySelector<HTMLButtonElement>('button[aria-label="关闭详情"]');
    expect(closeBtn).not.toBeNull();

    await act(async () => {
      closeBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.querySelector('aside[aria-label="事件详情"]')).toBeNull();
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AsyncHandlesBar } from '../async-handles-bar';
import type { AsyncHandleView } from '../use-async-handles';

const mocked = vi.hoisted(() => ({
  state: {
    running: [] as AsyncHandleView[],
    interrupted: [] as AsyncHandleView[],
    activeCount: 0,
    nowMs: 10_000,
    busyIds: new Set<string>(),
    error: undefined as string | undefined,
    dismissError: vi.fn(),
    cancelHandle: vi.fn().mockResolvedValue(true),
    dismissHandle: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('../use-async-handles', () => ({
  useAsyncHandles: () => mocked.state,
}));
vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (select: (state: { language: string }) => unknown) => select({ language: 'en' }),
}));

describe('AsyncHandlesBar', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    mocked.state.running = [];
    mocked.state.interrupted = [];
    mocked.state.activeCount = 0;
    mocked.state.nowMs = 15_000;
    mocked.state.busyIds = new Set();
    mocked.state.error = undefined;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders nothing when no handles are running or interrupted', async () => {
    await act(async () => root.render(<AsyncHandlesBar conversationId="conv-1" />));
    expect(container.querySelector('[data-testid="async-handles-bar"]')).toBeNull();
  });

  it('renders running handles and invokes cancelHandle on Stop click', async () => {
    mocked.state.running = [
      {
        id: 'cmd-1',
        kind: 'command',
        label: 'pnpm test',
        status: 'running',
        createdAtMs: 5_000,
        updatedAtMs: 5_000,
        durationMs: 10_000,
      },
      {
        id: 'sub-1',
        kind: 'subagent',
        label: 'research: pricing',
        status: 'running',
        createdAtMs: 10_000,
        updatedAtMs: 10_000,
        durationMs: 5_000,
      },
    ];
    mocked.state.activeCount = 2;

    await act(async () => root.render(<AsyncHandlesBar conversationId="conv-1" />));
    const bar = container.querySelector('[data-testid="async-handles-bar"]');
    expect(bar?.className).toContain('bg-surface-overlay');
    expect(bar?.className).not.toMatch(/bg-surface-\d|bg-surface-overlay\//);
    expect(container.textContent).toContain('2 background tasks running');
    expect(container.textContent).toContain('pnpm test');
    expect(container.textContent).toContain('research: pricing');
    expect(container.textContent).toContain('10s');

    const stopButtons = [...container.querySelectorAll('button')].filter((btn) => btn.textContent?.includes('Stop'));
    expect(stopButtons).toHaveLength(2);
    await act(async () => stopButtons[0].click());
    expect(mocked.state.cancelHandle).toHaveBeenCalledWith('cmd-1');
  });

  it('renders interrupted resumable subagent handles with Resume and Dismiss actions', async () => {
    const onResumePrompt = vi.fn();
    mocked.state.interrupted = [
      {
        id: 'sub-int-1',
        kind: 'subagent',
        label: 'research: inspect billing',
        status: 'interrupted',
        createdAtMs: 1_000,
        updatedAtMs: 4_000,
        durationMs: 3_000,
        summary: 'Sub-agent interrupted after restart. Research checkpoint ckpt-42 is saved.',
        mode: 'research',
        goal: 'inspect billing',
        resumeId: 'ckpt-42',
        resumable: true,
      },
    ];

    await act(async () => root.render(<AsyncHandlesBar conversationId="conv-1" onResumePrompt={onResumePrompt} />));
    expect(container.textContent).toContain('1 background task interrupted after restart');
    expect(container.textContent).toContain('ckpt-42');

    const resumeBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Resume'));
    expect(resumeBtn).toBeTruthy();
    await act(async () => resumeBtn!.click());

    expect(mocked.state.dismissHandle).toHaveBeenCalledWith('sub-int-1');
    expect(onResumePrompt).toHaveBeenCalledWith(expect.stringContaining('resumeId="ckpt-42"'));
  });
});

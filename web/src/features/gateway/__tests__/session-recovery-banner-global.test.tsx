// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useSessionRecoveryStore,
  type PendingSessionRecoverySummary,
} from '@/features/chat/session/session-recovery-store';
import { GlobalSessionRecoveryBanner } from '@/features/gateway/session-recovery-banner-global';
import { useLocaleStore } from '@/stores/locale-store';

const apiFetchMock = vi.fn();
vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

const sampleRecoveries: PendingSessionRecoverySummary[] = [
  {
    conversationId: 'conv-1',
    title: 'Deploy production build',
    pausedForReview: true,
    hasUnconfirmedSideEffects: true,
    unresolvedTools: [{ toolCallId: 'tc-1', toolName: 'exec_command', sideEffectLevel: 'irreversible' }],
    reason: 'update',
    updatedAtMs: 2_000,
  },
  {
    conversationId: 'conv-2',
    title: 'PR #14499 Review',
    pausedForReview: false,
    hasUnconfirmedSideEffects: false,
    unresolvedTools: [],
    reason: 'interrupted',
    updatedAtMs: 1_000,
  },
];

describe('GlobalSessionRecoveryBanner', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useLocaleStore.setState({ language: 'zh' });
    useSessionRecoveryStore.getState().reset();
    apiFetchMock.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useSessionRecoveryStore.getState().reset();
  });

  it('renders nothing when there are no pending recoveries', () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <GlobalSessionRecoveryBanner />
        </MemoryRouter>,
      );
    });
    expect(container.querySelector('[data-global-session-recovery-banner]')).toBeNull();
  });

  it('shows count, expands all pending sessions, and batch-resumes them in one click', async () => {
    const [first, second] = sampleRecoveries;
    useSessionRecoveryStore.setState({
      recoveries: sampleRecoveries,
      byConversationId: {
        'conv-1': first,
        'conv-2': second,
      },
    });
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, payload: { resolved: ['conv-1', 'conv-2'], drained: ['conv-1', 'conv-2'], recoveries: [] } }),
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <GlobalSessionRecoveryBanner />
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('有 2 个中断的会话待恢复');
    expect(container.textContent).toContain('含 1 个未确认操作');

    // Expand list to see which sessions need recovery
    const expandBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看 (2)'))!;
    await act(async () => {
      expandBtn.click();
    });
    expect(container.textContent).toContain('Deploy production build');
    expect(container.textContent).toContain('exec_command');
    expect(container.textContent).toContain('PR #14499 Review');

    // Click batch resume
    const resumeAllBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('全部跳过并继续'))!;
    await act(async () => {
      resumeAllBtn.click();
    });

    expect(apiFetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/session-recoveries/resolve'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ action: 'mark_completed_and_resume' }),
      }),
    );
    expect(useSessionRecoveryStore.getState().recoveries).toEqual([]);
  });

  it('offers single-click Resume all when no session has unconfirmed side effects', async () => {
    const plain = sampleRecoveries[1];
    useSessionRecoveryStore.setState({
      recoveries: [plain],
      byConversationId: { 'conv-2': plain },
    });
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, payload: { resolved: ['conv-2'], drained: ['conv-2'], recoveries: [] } }),
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <GlobalSessionRecoveryBanner />
        </MemoryRouter>,
      );
    });

    const resumeAllBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('全部继续'))!;
    expect(resumeAllBtn).toBeTruthy();
    await act(async () => {
      resumeAllBtn.click();
    });

    expect(apiFetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/session-recoveries/resolve'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ action: 'retry_and_resume' }),
      }),
    );
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerApprovalTierControl } from '../composer-approval-tier-control';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fetchMock = vi.fn();
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', fetchMock);
  window.localStorage.clear();
  fetchMock.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('ComposerApprovalTierControl', () => {
  it('loads session tier, switches to Full access, and revokes remembered grants', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            payload: {
              approvalTier: 'auto',
              grants: [
                {
                  id: 'grant-1',
                  signature: 'exec:pnpm:install',
                  label: 'Allow `pnpm install *` this session',
                  grantedAt: Date.now(),
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            payload: {
              approvalTier: 'full',
              grants: [
                {
                  id: 'grant-1',
                  signature: 'exec:pnpm:install',
                  label: 'Allow `pnpm install *` this session',
                  grantedAt: Date.now(),
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            payload: {
              revoked: true,
              grants: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-1" />);
    });
    await flush();

    expect(container.textContent).toContain('1');

    const trigger = container.querySelector('button')!;
    await act(async () => {
      trigger.click();
    });
    await flush();

    const radios = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const fullOption = radios.find((el) => /Full access|完全放行/i.test(el.textContent ?? ''));
    expect(fullOption).toBeTruthy();

    await act(async () => {
      fullOption!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/sessions/conv-1/interaction-policy'),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ approvalTier: 'full' }),
      }),
    );

    // Reopen and revoke remembered grant
    await act(async () => {
      trigger.click();
    });
    await flush();

    const revokeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => /Revoke|撤销/i.test(btn.getAttribute('aria-label') ?? ''),
    );
    expect(revokeBtn).toBeTruthy();

    await act(async () => {
      revokeBtn!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/sessions/conv-1/approvals/grant-1'),
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('prevents tier changes while a run is busy', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, payload: { approvalTier: 'auto', grants: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-busy" runBusy />);
    });
    await flush();

    const trigger = container.querySelector('button')!;
    await act(async () => {
      trigger.click();
    });
    await flush();

    const fullOption = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
      (el) => /Full access|完全放行/i.test(el.textContent ?? ''),
    );
    await act(async () => {
      fullOption!.click();
    });
    await flush();

    expect(document.body.querySelector('[role="alert"]')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows Approve & run button in Plan mode and switches back to default on click', async () => {
    const onApprovePlan = vi.fn();
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            payload: { policy: { mode: 'plan' }, approvalTier: 'auto', grants: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            payload: { policy: { mode: 'default' }, approvalTier: 'auto', grants: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-plan" onApprovePlan={onApprovePlan} />);
    });
    await flush();

    const approveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((btn) =>
      /Approve & run|批准并执行/i.test(btn.textContent ?? ''),
    );
    expect(approveBtn).toBeTruthy();

    await act(async () => {
      approveBtn!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/sessions/conv-plan/interaction-policy'),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ mode: 'default' }),
      }),
    );
    expect(onApprovePlan).toHaveBeenCalledOnce();
  });

  it('reacts to hyphenated session-interaction-policy-updated events and resets Plan mode on session switch', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, payload: { policy: { mode: 'plan' }, approvalTier: 'auto', grants: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, payload: { policy: { mode: 'default' }, approvalTier: 'full', grants: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockReturnValueOnce(new Promise<Response>(() => {}));

    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-sync" onApprovePlan={vi.fn()} />);
    });
    await flush();
    expect(container.textContent).toMatch(/Approve & run|批准并执行/i);

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('session-interaction-policy-updated', {
          detail: { conversationId: 'conv-sync', approvalTier: 'full' },
        }),
      );
    });
    await flush();
    expect(container.textContent).toMatch(/Full access|完全放行/i);

    // Switch conversation while in Plan mode: ensure stale mode clears immediately even before fetch finishes.
    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-next" onApprovePlan={vi.fn()} />);
    });
    expect(container.textContent).not.toMatch(/Approve & run|批准并执行/i);
  });

  it('loads default approval tier and allows pre-selecting tier and plan mode before a conversation exists', async () => {
    const onChange = vi.fn();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, payload: { defaultApprovalTier: 'ask' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(
        <ComposerApprovalTierControl
          preparedPolicy={{ mode: 'default', onChange }}
          onApprovePlan={vi.fn()}
        />,
      );
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/settings/trust-policy'),
      expect.any(Object),
    );
    expect(container.textContent).toMatch(/Ask for approval|谨慎确认/i);

    const trigger = container.querySelector('button')!;
    await act(async () => {
      trigger.click();
    });
    await flush();

    const radios = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const fullOption = radios.find((el) => /Full access|完全放行/i.test(el.textContent ?? ''));
    expect(fullOption).toBeTruthy();

    await act(async () => {
      fullOption!.click();
    });
    await flush();

    expect(onChange).toHaveBeenCalledWith({ approvalTier: 'full' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        <ComposerApprovalTierControl
          preparedPolicy={{ approvalTier: 'full', mode: 'plan', onChange }}
          onApprovePlan={vi.fn()}
        />,
      );
    });
    await flush();

    expect(container.textContent).toMatch(/Plan|只读规划/i);
    expect(container.textContent).not.toMatch(/Approve & run|批准并执行/i);
  });

  it('shows the external agent default approval tier before any explicit override on a new conversation', async () => {
    const onChange = vi.fn();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, payload: { defaultApprovalTier: 'auto' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(
        <ComposerApprovalTierControl
          preparedPolicy={{ defaultApprovalTier: 'full', mode: 'default', onChange }}
          onApprovePlan={vi.fn()}
        />,
      );
    });
    await flush();

    expect(container.textContent).toMatch(/Full access|完全放行/i);

    // Clicking the already-active agent default tier is a no-op (does not mark an explicit override)
    const trigger = container.querySelector('button')!;
    await act(async () => { trigger.click(); });
    await flush();
    const fullOption = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
      .find((el) => /Full access|完全放行/i.test(el.textContent ?? ''));
    await act(async () => { fullOption!.click(); });
    await flush();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not overwrite sticky local approval tier when viewing an external agent session using its default', async () => {
    window.localStorage.setItem('xopc:last-approval-tier', 'auto');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, payload: { approvalTier: 'full', usesAgentDefault: true, grants: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await act(async () => {
      root.render(<ComposerApprovalTierControl conversationId="conv-ext-default" />);
    });
    await flush();

    expect(container.textContent).toMatch(/Full access|完全放行/i);
    expect(window.localStorage.getItem('xopc:last-approval-tier')).toBe('auto');
  });
});

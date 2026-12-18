// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { TaskExternalActions } from '../task-external-actions';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));

it('requires confirmation before approving a staged action and refreshes its status', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let status = 'pending';
  const decisionPath = '/api/tasks/task-1/external-actions/action-1/decision';
  const requests = vi.mocked(fetchJson).mockImplementation(async (url) => {
    if (String(url).endsWith(decisionPath)) {
      status = 'executed';
      return { ok: true };
    }
    return { ok: true, items: [{ id: 'action-1', targetSummary: 'Send to project room', draftPreview: 'Morning report', status }] };
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter><TaskExternalActions taskId="task-1" language="en" /></MemoryRouter>
    </SWRConfig>));
    const approve = [...container.querySelectorAll('button')].find(button => button.textContent === 'Approve and run');
    act(() => approve!.click());
    expect(requests).not.toHaveBeenCalledWith(expect.stringContaining(decisionPath), expect.anything());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Morning report');
    const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Approve and run');
    await act(async () => confirm!.click());
    expect(requests).toHaveBeenCalledWith(expect.stringContaining(decisionPath), { method: 'POST', body: '{"decision":"approve"}' });
    expect(container.textContent).toContain('Executed');
    expect(container.textContent).not.toContain('Approve and run');
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

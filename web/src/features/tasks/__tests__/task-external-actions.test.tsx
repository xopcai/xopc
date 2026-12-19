// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { describe, expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { TaskExternalActions } from '../task-external-actions';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));

describe('TaskExternalActions', () => {
  it('requires confirmation before sending a staged action and refreshes its status', async () => {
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
      const approve = [...container.querySelectorAll('button')].find(button => button.textContent === 'Confirm & send');
      act(() => approve!.click());
      expect(requests).not.toHaveBeenCalledWith(expect.stringContaining(decisionPath), expect.anything());
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain('Morning report');
      const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Confirm & send');
      await act(async () => confirm!.click());
      expect(requests).toHaveBeenCalledWith(expect.stringContaining(decisionPath), { method: 'POST', body: '{"decision":"approve"}' });
      expect(container.textContent).toContain('Sent');
      expect(container.textContent).not.toContain('Confirm & send');
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  });

  it('supports batch approving all pending staged drafts in one confirmation', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const statuses: Record<string, string> = { 'a-1': 'pending', 'a-2': 'pending' };
    const requests = vi.mocked(fetchJson).mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith('/a-1/decision')) { statuses['a-1'] = 'executed'; return { ok: true }; }
      if (target.endsWith('/a-2/decision')) { statuses['a-2'] = 'executed'; return { ok: true }; }
      return {
        ok: true,
        items: [
          { id: 'a-1', targetSummary: 'Email marketing lead', draftPreview: 'Q4 pricing brief', status: statuses['a-1'] },
          { id: 'a-2', targetSummary: 'Notify product group', draftPreview: 'Slides ready', status: statuses['a-2'] },
        ],
      };
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter><TaskExternalActions taskId="task-2" language="zh" /></MemoryRouter>
      </SWRConfig>));
      expect(container.textContent).toContain('待你确认发送');
      const sendAll = [...container.querySelectorAll('button')].find(button => button.textContent === '全部发送 (2)');
      expect(sendAll).toBeTruthy();
      act(() => sendAll!.click());
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain('Email marketing lead');
      expect(dialog.textContent).toContain('Notify product group');
      const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent === '全部发送 (2)');
      await act(async () => confirm!.click());
      expect(requests).toHaveBeenCalledWith(expect.stringContaining('/a-1/decision'), { method: 'POST', body: '{"decision":"approve"}' });
      expect(requests).toHaveBeenCalledWith(expect.stringContaining('/a-2/decision'), { method: 'POST', body: '{"decision":"approve"}' });
      expect(container.textContent).toContain('待发草稿已全部处理');
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  });
});

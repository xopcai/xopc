// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LocalAppResourceScopesSchema } from '@xopcai/gateway-contract';
import { LocalAppResourceFields } from '../local-app-resource-fields';

vi.mock('swr', () => ({ default: () => ({ data: { items: [{ id: 'project-1', title: 'Design' }] } }) }));
vi.mock('@/components/ui/popover-select', () => ({
  Select: () => null, SelectOption: () => null,
  SelectOptionList: ({ onChange }: { onChange: (ids: string[]) => void }) =>
    <button onClick={() => onChange(['project-1'])}>Design</button>,
}));

it('prepares limited task scopes only after explicit project selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const change = vi.fn();
  try {
    const scopes = LocalAppResourceScopesSchema.parse({});
    await act(async () => root.render(<LocalAppResourceFields extensionId="meeting" zh
      permissions={['capability:xopc.tasks.create', 'capability:xopc.tasks.get', 'capability:xopc.projects.list']}
      value={scopes} onChange={change} />));
    const [pick, apply] = container.querySelectorAll('button');
    expect(apply.disabled).toBe(true);
    await act(async () => pick.click());
    expect(change).not.toHaveBeenCalled();
    await act(async () => apply.click());
    expect(LocalAppResourceScopesSchema.parse(change.mock.calls[0][0])).toEqual({
      ...scopes,
      projectsRead: { mode: 'selected', ids: ['project-1'], projectIds: [], includeCreated: false },
      tasksWrite: { mode: 'selected', ids: [], projectIds: ['project-1'], includeCreated: false },
      tasksRead: { mode: 'selected', ids: [], projectIds: [], includeCreated: true },
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

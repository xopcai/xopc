// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { RecommendedStoreConnections } from '../components/recommended-store-connections';

vi.mock('@/features/extensions/extension-provider', () => ({ useExtensions: () => [] }));
vi.mock('@/features/extensions/agent-plugin-dialog', () => ({
  AgentPluginDialog: ({ initialSource }: { initialSource: string }) => <output>{initialSource}</output>,
}));

it('preserves the Store order and opens the correct installation flow for each package type', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const connect = vi.fn();
  try {
    await act(async () => root.render(
      <MemoryRouter>
        <RecommendedStoreConnections
          items={[
            { name: 'feishu', type: 'plugin', displayName: 'Feishu', description: 'Workspace tools' },
            { name: 'amap', type: 'connector', displayName: 'Amap', description: 'Maps' },
          ]}
          instances={[]}
          busy={false}
          onConnect={connect}
          onPluginChanged={vi.fn()}
        />
      </MemoryRouter>,
    ));
    expect([...container.querySelectorAll('h3')].map(node => node.textContent)).toEqual(['Feishu', 'Amap']);
    const buttons = container.querySelectorAll<HTMLButtonElement>('article button');
    await act(async () => buttons[0]?.click());
    expect(container.querySelector('output')?.textContent).toBe('store:feishu');
    expect(connect).not.toHaveBeenCalled();
    await act(async () => buttons[1]?.click());
    expect(connect).toHaveBeenCalledWith('amap');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

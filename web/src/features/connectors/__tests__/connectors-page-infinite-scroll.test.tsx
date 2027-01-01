// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

import * as api from '../connectors-api';
import { ConnectorsPage } from '../connectors-page';

vi.mock('../connectors-api', async importOriginal => ({
  ...await importOriginal<typeof import('../connectors-api')>(),
  fetchConnectorCatalog: vi.fn(),
  fetchConnectorInstances: vi.fn(),
  fetchRecommendedStoreConnections: vi.fn(),
  fetchStoreConnectorCatalog: vi.fn(),
}));

vi.mock('../mcp/mcp-config-api', async importOriginal => ({
  ...await importOriginal<typeof import('../mcp/mcp-config-api')>(),
  fetchMcpConnectionChecks: vi.fn().mockResolvedValue({}),
}));

const CONFIG_SWR_RESULT = {
  data: { payload: { config: { mcp: { servers: {} } } } },
  mutate: vi.fn().mockResolvedValue(undefined),
};

vi.mock('@/features/gateway/gateway-config-swr', () => ({
  useGatewayConfigSwr: () => CONFIG_SWR_RESULT,
}));

function makeStoreItem(id: string, displayName: string): api.StoreConnectorCatalogItem {
  return {
    id,
    name: id,
    type: 'connector',
    category: 'docs',
    description: `${displayName} description`,
    downloads: 10,
    author: { username: 'xopc', avatarUrl: null },
    latestVersion: '1.0.0',
    updatedAt: 1_700_000_000_000,
    connectorManifest: {
      contractVersion: 1,
      id,
      displayName,
      description: `${displayName} description`,
      category: 'docs',
      capabilities: ['tools'],
      auth: { mode: 'none' },
      setup: {},
      runtime: { type: 'mcp', serverId: id },
      sourceMeta: { provider: 'official_mcp', official: true },
    },
  };
}

describe('ConnectorsPage infinite scroll', () => {
  let scrollContainer: HTMLDivElement;
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let observerCallbacks: IntersectionObserverCallback[];
  let observedOptions: Array<IntersectionObserverInit | undefined>;
  let observedElements: Element[];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useLocaleStore.setState({ language: 'zh' });
    useGatewayStore.setState({ conversationId: 'test-token' });

    observerCallbacks = [];
    observedOptions = [];
    observedElements = [];

    class MockIntersectionObserver {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        observerCallbacks.push(callback);
        observedOptions.push(options);
      }
      observe(element: Element) {
        observedElements.push(element);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    vi.mocked(api.fetchConnectorCatalog).mockResolvedValue([]);
    vi.mocked(api.fetchConnectorInstances).mockResolvedValue([]);
    vi.mocked(api.fetchRecommendedStoreConnections).mockResolvedValue([]);

    scrollContainer = document.createElement('div');
    scrollContainer.style.overflowY = 'auto';
    container = document.createElement('div');
    scrollContainer.append(container);
    document.body.append(scrollContainer);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    scrollContainer.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderDiscoverPage() {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MemoryRouter initialEntries={['/capabilities/connectors?tab=discover']}>
            <ConnectorsPage embedded />
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await act(async () => {
      await new Promise(resolve => window.setTimeout(resolve, 0));
    });
  }

  function triggerIntersection() {
    const callback = observerCallbacks.at(-1);
    const target = observedElements.at(-1);
    expect(callback).toBeDefined();
    expect(target).toBeDefined();
    callback!([{ isIntersecting: true, target } as IntersectionObserverEntry], {} as IntersectionObserver);
  }

  it('automatically loads the next page when scrolling to the bottom sentinel without duplicate requests', async () => {
    let resolvePage2!: (value: Awaited<ReturnType<typeof api.fetchStoreConnectorCatalog>>) => void;
    vi.mocked(api.fetchStoreConnectorCatalog)
      .mockResolvedValueOnce({
        items: [makeStoreItem('modao', '墨刀')],
        meta: { page: 1, pageSize: 24, total: 2, totalPages: 2 },
      })
      .mockReturnValueOnce(new Promise(resolve => { resolvePage2 = resolve; }));

    await renderDiscoverPage();

    expect(container.textContent).toContain('墨刀');
    expect(container.textContent).not.toContain('加载更多');
    expect(api.fetchStoreConnectorCatalog).toHaveBeenCalledTimes(1);
    expect(observedOptions.at(-1)?.root).toBe(scrollContainer);
    expect(observedOptions.at(-1)?.rootMargin).toBe('0px 0px 240px 0px');

    await act(async () => {
      triggerIntersection();
      triggerIntersection();
    });

    expect(api.fetchStoreConnectorCatalog).toHaveBeenCalledTimes(2);
    expect(api.fetchStoreConnectorCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 24 }));
    expect(container.textContent).toContain('墨刀');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    await act(async () => {
      resolvePage2({
        items: [makeStoreItem('aws-kb', 'AWS 知识库')],
        meta: { page: 2, pageSize: 24, total: 2, totalPages: 2 },
      });
    });

    expect(container.textContent).toContain('墨刀');
    expect(container.textContent).toContain('AWS 知识库');
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('stops auto-loading on page-2 error and lets the user retry manually', async () => {
    vi.mocked(api.fetchStoreConnectorCatalog)
      .mockResolvedValueOnce({
        items: [makeStoreItem('modao', '墨刀')],
        meta: { page: 1, pageSize: 24, total: 2, totalPages: 2 },
      })
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce({
        items: [makeStoreItem('baixiao', '百晓智能')],
        meta: { page: 2, pageSize: 24, total: 2, totalPages: 2 },
      });

    await renderDiscoverPage();

    await act(async () => {
      triggerIntersection();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Network timeout');
    const retryButton = container.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retryButton?.textContent).toBe('加载更多');

    await act(async () => {
      retryButton?.click();
    });

    expect(api.fetchStoreConnectorCatalog).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('百晓智能');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

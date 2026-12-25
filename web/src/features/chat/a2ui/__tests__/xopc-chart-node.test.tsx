// @vitest-environment jsdom
import {
  A2UI_PROTOCOL_V1,
  A2UI_XOPC_CATALOG_ID,
  type A2uiSurfacePresentation,
} from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  chartCanvas: vi.fn(),
}));

vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.fetchJson }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));
vi.mock('@/components/charts/chart-canvas', () => ({
  ChartCanvas: (props: { spec: { title: string; type: string }; onError: () => void }) => {
    mocks.chartCanvas(props);
    return (
      <div data-testid="mock-chart-canvas" data-chart-type={props.spec.type}>
        {props.spec.title}
        <button type="button" data-testid="trigger-chart-error" onClick={props.onError}>
          Fail
        </button>
      </div>
    );
  },
}));

import { useUiSurfaceStore } from '@/features/chat/ui-surface/ui-surface-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import {
  __resetA2uiSurfaceRegistryForTests,
  A2uiSurfacePanel,
} from '../a2ui-surface-panel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const VALID_BAR_SPEC = {
  version: 1,
  type: 'bar',
  title: 'Latency by Endpoint',
  summary: 'Checkout p95 is highest at 240 ms.',
  dataKind: 'real',
  sources: ['Gateway metrics snapshot, 2026-12-06'],
  xAxis: { label: 'Endpoint', values: ['/search', '/checkout', '/profile'] },
  yAxis: { label: 'p95 Latency', unit: 'ms' },
  series: [{ name: 'p95', values: [95, 240, 62] }],
};

const VALID_LINE_SPEC = {
  version: 1,
  type: 'line',
  title: 'Weekly Active Users (example)',
  summary: 'Illustrative growth across four weeks.',
  dataKind: 'example',
  xAxis: { label: 'Week', values: ['W1', 'W2', 'W3', 'W4'] },
  yAxis: { label: 'Users', unit: 'count' },
  series: [{ name: 'WAU', values: [120, 145, 168, 210] }],
};

beforeEach(() => {
  vi.clearAllMocks();
  __resetA2uiSurfaceRegistryForTests();
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();
  mocks.fetchJson.mockRejectedValue(new Error('not hydrated'));

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('XopcChart A2UI component', () => {
  it('renders a valid inline ChartSpec via ChartCanvas with title, summary, and sources', async () => {
    const surfaceId = 'surf_chart_inline';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Latency Dashboard',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['latency_chart'] },
              { id: 'latency_chart', component: 'XopcChart', spec: VALID_BAR_SPEC },
            ],
          },
        },
      ],
      fallbackMarkdown: 'Checkout p95 is 240 ms.',
    };

    await act(async () => {
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-chart"
          language="en"
          mode="inline"
        />,
      );
    });

    const chartNode = container.querySelector('[data-a2ui-component="XopcChart"]');
    expect(chartNode).not.toBeNull();
    expect(container.querySelector('[data-a2ui-chart-error="true"]')).toBeNull();

    const canvas = container.querySelector('[data-testid="mock-chart-canvas"]');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('data-chart-type')).toBe('bar');
    expect(container.textContent).toContain('Latency by Endpoint');
    expect(container.textContent).toContain('Checkout p95 is highest at 240 ms.');
    expect(container.textContent).toContain('Gateway metrics snapshot, 2026-12-06');

    // Trigger canvas error callback -> shows graceful error UI with retry button
    const failBtn = container.querySelector('[data-testid="trigger-chart-error"]') as HTMLButtonElement;
    await act(async () => {
      failBtn.click();
    });
    expect(container.querySelector('[data-a2ui-chart-render-error="true"]')).not.toBeNull();
    expect(container.textContent).toContain('Chart failed to render.');
  });

  it('resolves data-bound @path chart specs from dataModel', async () => {
    const surfaceId = 'surf_chart_bound';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Growth Overview',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['trend_chart'] },
              { id: 'trend_chart', component: 'XopcChart', spec: { '@path': '/metrics/trend' } },
            ],
            dataModel: {
              metrics: {
                trend: VALID_LINE_SPEC,
              },
            },
          },
        },
      ],
      fallbackMarkdown: 'Weekly active users grew from 120 to 210.',
    };

    await act(async () => {
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-chart"
          language="en"
          mode="inline"
        />,
      );
    });

    const canvas = container.querySelector('[data-testid="mock-chart-canvas"]');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('data-chart-type')).toBe('line');
    expect(container.textContent).toContain('Weekly Active Users (example)');
    expect(container.textContent).toContain('Example');
  });

  it('renders graceful fallback text for invalid or missing specs without throwing', async () => {
    const surfaceId = 'surf_chart_invalid';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Broken Chart Test',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['bad_chart', 'missing_chart'] },
              {
                id: 'bad_chart',
                component: 'XopcChart',
                spec: { version: 1, type: 'pie', title: 'Unsupported' },
              },
              {
                id: 'missing_chart',
                component: 'XopcChart',
                spec: { '@path': '/nonexistent' },
              },
            ],
            dataModel: {},
          },
        },
      ],
      fallbackMarkdown: 'Chart data unavailable.',
    };

    await act(async () => {
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-chart"
          language="en"
          mode="inline"
        />,
      );
    });

    const errors = container.querySelectorAll('[data-a2ui-chart-error="true"]');
    expect(errors).toHaveLength(2);
    expect(container.querySelector('[data-testid="mock-chart-canvas"]')).toBeNull();
    expect(errors[0]?.textContent).toContain('$.type: UNSUPPORTED_TYPE');
    expect(errors[1]?.textContent).toContain('Missing chart specification');
  });
});

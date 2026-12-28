// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchManagedDevicesMock = vi.hoisted(() => vi.fn());
const apiFetchMock = vi.hoisted(() => vi.fn());
const fetchJsonMock = vi.hoisted(() => vi.fn());

vi.mock('@/features/endpoint-tools/management-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/endpoint-tools/management-api')>(),
  fetchManagedDevices: fetchManagedDevicesMock,
}));

vi.mock('@/lib/fetch', () => ({
  apiFetch: apiFetchMock,
  fetchJson: fetchJsonMock,
}));

import { ExecutionDevicePicker, selectVisibleEndpoints } from '@/features/endpoint-tools/execution-device-picker';
import type { ManagedDevice } from '@/features/endpoint-tools/management-api';
import { clearEndpointTurnClaim, publishEndpointTurnClaim } from '@/features/endpoint-tools/turn-claim';
import { useLocaleStore } from '@/stores/locale-store';

const CONVERSATION_ID = '11111111-2222-4333-8444-555555555555';

function makeDevice(partial: Partial<ManagedDevice> & Pick<ManagedDevice, 'id' | 'displayName' | 'kind' | 'endpoints'>): ManagedDevice {
  return {
    platform: partial.kind === 'browser' ? 'chrome' : partial.kind,
    createdAt: 100,
    access: null,
    principal: { createdAt: 100 },
    ...partial,
  };
}

describe('ExecutionDevicePicker', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useLocaleStore.setState({ language: 'zh' });
    fetchManagedDevicesMock.mockReset();
    apiFetchMock.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    fetchJsonMock.mockReset();
    clearEndpointTurnClaim();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearEndpointTurnClaim();
  });

  it('deduplicates multiple web tab endpoints and filters offline endpoints', () => {
    const devices: ManagedDevice[] = [
      makeDevice({
        id: 'chrome-1',
        displayName: 'xopc Chrome',
        kind: 'browser',
        endpoints: [
          {
            principalId: 'chrome-1',
            endpointId: 'chrome-1:live',
            connectionId: 'c1',
            displayName: 'xopc Chrome',
            kind: 'browser',
            platform: 'chrome',
            appVersion: '1.0.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: 200,
            tools: [],
          },
          {
            principalId: 'chrome-1',
            endpointId: 'chrome-1:offline',
            connectionId: 'c2',
            displayName: 'xopc Chrome',
            kind: 'browser',
            platform: 'chrome',
            appVersion: '1.0.0',
            availability: 'background',
            lifecycle: 'offline',
            lastHeartbeatAt: 100,
            tools: [],
          },
        ],
      }),
      makeDevice({
        id: 'web-1',
        displayName: 'Web browser',
        kind: 'web',
        endpoints: [
          {
            principalId: 'web-1',
            endpointId: 'web-1:tab-a',
            connectionId: 'w1',
            displayName: 'Web browser',
            kind: 'web',
            platform: 'web',
            appVersion: '1.0.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: 300,
            tools: [],
          },
          {
            principalId: 'web-1',
            endpointId: 'web-1:tab-b',
            connectionId: 'w2',
            displayName: 'Web browser',
            kind: 'web',
            platform: 'web',
            appVersion: '1.0.0',
            availability: 'background',
            lifecycle: 'online',
            lastHeartbeatAt: 250,
            tools: [],
          },
        ],
      }),
    ];

    const visible = selectVisibleEndpoints(devices, 'web-1:tab-a', undefined);
    expect(visible.map((item) => item.endpoint.endpointId)).toEqual(['chrome-1:live', 'web-1:tab-a']);
  });

  it('renders clean localized labels without duplicate Chrome/web suffixes and shows dynamic connect & manage actions', async () => {
    publishEndpointTurnClaim('web-1:tab-a', 'tok');
    fetchManagedDevicesMock.mockResolvedValue([
      makeDevice({
        id: 'chrome-1',
        displayName: 'xopc Chrome',
        kind: 'browser',
        endpoints: [
          {
            principalId: 'chrome-1',
            endpointId: 'chrome-1:live',
            connectionId: 'c1',
            displayName: 'xopc Chrome',
            kind: 'browser',
            platform: 'chrome',
            appVersion: '1.0.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: 200,
            tools: [],
          },
        ],
      }),
      makeDevice({
        id: 'web-1',
        displayName: 'Web browser',
        kind: 'web',
        endpoints: [
          {
            principalId: 'web-1',
            endpointId: 'web-1:tab-a',
            connectionId: 'w1',
            displayName: 'Web browser',
            kind: 'web',
            platform: 'web',
            appVersion: '1.0.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: 300,
            tools: [],
          },
          {
            principalId: 'web-1',
            endpointId: 'web-1:tab-b',
            connectionId: 'w2',
            displayName: 'Web browser',
            kind: 'web',
            platform: 'web',
            appVersion: '1.0.0',
            availability: 'background',
            lifecycle: 'online',
            lastHeartbeatAt: 250,
            tools: [],
          },
        ],
      }),
    ]);

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter>
            <ExecutionDevicePicker conversationId={CONVERSATION_ID} disabled={false} />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    expect(container.textContent).toContain('执行设备');
    expect(container.textContent).toContain('自动（按对话选择）');
    expect(container.textContent).toContain('配对手机或其他设备');
    expect(container.querySelector('a[href="/capabilities/devices"]')?.textContent).toContain('管理设备');

    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="选择执行设备"]')!;
    await act(async () => { trigger.click(); });

    const menuText = document.body.textContent ?? '';
    expect(menuText).toContain('xopc Chrome');
    expect(menuText).not.toContain('xopc Chrome · Chrome');
    expect(menuText).toContain('当前浏览器标签页');
    expect(menuText).not.toContain('Web browser · web');
  });
});

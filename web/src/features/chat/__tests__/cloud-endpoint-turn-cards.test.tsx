// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchJsonMock = vi.fn();
const fetchManagedDevicesMock = vi.fn();

vi.mock('@/lib/fetch', () => ({
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
  apiFetch: vi.fn(),
}));

vi.mock('@/features/endpoint-tools/management-api', () => ({
  fetchManagedDevices: (...args: unknown[]) => fetchManagedDevicesMock(...args),
  managedDevicesKey: () => '/api/endpoint-tools/devices',
}));

import {
  CloudEndpointTurnCards,
  extractCloudEndpointTurnState,
} from '@/features/chat/messages/cloud-endpoint-turn-cards';
import { atMentionProviders } from '@/features/chat/palette/at-mention-api';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

describe('CloudEndpointTurnCards & lazy @device pairing UX', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    fetchJsonMock.mockReset();
    fetchManagedDevicesMock.mockReset();
    useLocaleStore.setState({ language: 'zh' });
    useGatewayStore.setState({ cloudMode: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    useGatewayStore.setState({ cloudMode: false });
    window.location.hash = '';
  });

  it('stays completely invisible on pure chat or non-sandbox tool turns', () => {
    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-web',
        name: 'web_search',
        status: 'done',
        result: 'ok',
      },
    ]);
    expect(state).toEqual({
      cloudWorkspaceStatus: null,
      artifacts: [],
      executionJobIds: [],
      localCompanion: null,
      offlineLocalCompanion: null,
      offlinePersonalEndpoint: null,
    });

    act(() => {
      root.render(<CloudEndpointTurnCards state={state} conversationId="11111111-2222-3333-4444-555555555555" />);
    });
    expect(container.innerHTML).toBe('');
  });

  it('renders zero-jargon Cloud Workspace strip and triggers authenticated download-grant for exported artifacts', async () => {
    const sha256 = 'b'.repeat(64);
    fetchJsonMock.mockResolvedValue({
      ok: true,
      payload: { downloadUrl: 'https://storage.example.test/presigned/q4.xlsx' },
    });

    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-exec',
        name: 'sandbox_exec_command',
        status: 'done',
        details: { endpointId: 'sandbox:default', endpointKind: 'sandbox' },
        result: '{"exitCode":0}',
      },
      {
        type: 'tool_use',
        id: 't-export',
        name: 'endpoint_export_artifact',
        status: 'done',
        input: { relativePath: 'out/q4-report.xlsx' },
        details: {
          endpointId: 'sandbox:default',
          endpointKind: 'sandbox',
          artifact: {
            artifactUri: `artifact://sha256/${sha256}`,
            sha256,
            size: 49_152,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            fileName: 'q4-report.xlsx',
          },
        },
      },
    ]);

    expect(state.cloudWorkspaceStatus).toBe('ready');
    expect(state.artifacts).toHaveLength(1);

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      act(() => {
        root.render(
          <SWRConfig value={{ provider: () => new Map() }}>
            <CloudEndpointTurnCards
              state={state}
              conversationId="11111111-2222-3333-4444-555555555555"
            />
          </SWRConfig>,
        );
      });

      expect(container.textContent).toContain('云工作区已就绪 · 空闲自动休眠不计费');
      expect(container.textContent).toContain('q4-report.xlsx');
      expect(container.textContent).toContain('48.0 KB');

      const downloadBtn = container.querySelector<HTMLButtonElement>(`[data-endpoint-artifact-card="${sha256}"] button`);
      expect(downloadBtn).not.toBeNull();
      await act(async () => {
        downloadBtn!.click();
      });

      expect(fetchJsonMock).toHaveBeenCalledWith(
        expect.stringContaining(`/api/endpoint-tools/artifacts/${sha256}/download-grant`),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ fileName: 'q4-report.xlsx' }),
        }),
      );
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('renders Fail-Closed recovery card when a pinned personal device is offline and unpins on switch to Cloud Workspace', async () => {
    const convId = '11111111-2222-3333-4444-555555555555';
    fetchJsonMock.mockResolvedValue({ ok: true });

    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-offline',
        name: 'sandbox_read_file',
        status: 'error',
        result: '[ENDPOINT_OFFLINE endpointId=mac:desktop kind=desktop displayName=Joyce%20MacBook] Endpoint is offline',
      },
    ]);

    expect(state.offlinePersonalEndpoint).toEqual({
      endpointId: 'mac:desktop',
      kind: 'desktop',
      displayName: 'Joyce MacBook',
    });

    act(() => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CloudEndpointTurnCards state={state} conversationId={convId} />
        </SWRConfig>,
      );
    });

    expect(container.textContent).toContain('Joyce MacBook');
    expect(container.textContent).toContain('不会在云端静默替身运行');

    const switchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('切换回云工作区'),
    );
    expect(switchBtn).toBeDefined();

    await act(async () => {
      switchBtn!.click();
    });

    expect(fetchJsonMock).toHaveBeenCalledWith(
      expect.stringContaining(`/api/endpoint-tools/targets/${convId}`),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(container.textContent).toContain('已切换至云工作区');
  });

  it('ignores literal ENDPOINT_OFFLINE tags in non-endpoint tools, successful endpoint reads, and cloud sandbox failures', () => {
    const literalTag = '[ENDPOINT_OFFLINE endpointId=mac:desktop kind=desktop displayName=Joyce%20MacBook] Endpoint is offline';

    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-read-source',
        name: 'read_file',
        status: 'done',
        result: `const sample = '${literalTag}';`,
      },
      {
        type: 'tool_use',
        id: 't-bash-fail',
        name: 'bash',
        status: 'error',
        result: `AssertionError: expected ${literalTag}`,
      },
      {
        type: 'tool_use',
        id: 't-sandbox-read-ok',
        name: 'sandbox_read_file',
        status: 'done',
        result: literalTag,
      },
      {
        type: 'tool_use',
        id: 't-sandbox-exec-fail',
        name: 'sandbox_exec_command',
        status: 'error',
        details: { endpointId: 'sandbox:default', endpointKind: 'sandbox' },
        result: `Test failed: ${literalTag}`,
      },
    ]);

    expect(state.offlinePersonalEndpoint).toBeNull();
  });

  it('surfaces lazy on-demand companion pairing item in @endpoint provider only when zero personal devices exist', async () => {
    const endpointProvider = atMentionProviders.find((p) => p.kind === 'endpoint')!;

    fetchManagedDevicesMock.mockResolvedValue([
      {
        id: 'cloud-sb',
        kind: 'sandbox',
        displayName: '默认云工作区',
        endpoints: [
          {
            endpointId: 'sandbox:default',
            kind: 'sandbox',
            displayName: '默认云工作区',
            lifecycle: 'wakeable',
          },
        ],
      },
    ]);

    const withoutPersonal = await endpointProvider.search('电脑', {
      conversationId: 'conv-1',
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    });
    expect(withoutPersonal).toEqual([
      expect.objectContaining({
        id: 'endpoint:pair-companion',
        kind: 'endpoint',
        action: 'pair_device',
        name: '连接电脑或手机伴侣端…',
      }),
    ]);

    fetchManagedDevicesMock.mockResolvedValue([
      {
        id: 'mac-1',
        kind: 'desktop',
        displayName: 'Joyce MacBook',
        endpoints: [
          {
            endpointId: 'mac-1:desktop',
            kind: 'desktop',
            displayName: 'Joyce MacBook',
            lifecycle: 'online',
          },
        ],
      },
    ]);

    const withPersonal = await endpointProvider.search('电脑', {
      conversationId: 'conv-1',
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    });
    expect(withPersonal.some((item) => item.kind === 'endpoint' && item.action === 'pair_device')).toBe(false);
    expect(withPersonal[0]?.name).toBe('Joyce MacBook');
  });

  it('shows quick authorize-folder, companion-settings, and Full Disk Access buttons when local companion lacks permission', async () => {
    const addMount = vi.fn(async () => ({ id: 'proj-1', label: 'Downloads', path: '/Users/test/Downloads', tier: 'read_only' }));
    const openPermissionGuide = vi.fn(async () => ({ ok: true }));
    const openPrivacy = vi.fn(async () => ({ ok: true as const }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        projectMounts: { add: addMount },
        system: { openPrivacy, openPermissionGuide },
      },
    });

    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-list',
        name: 'companion_project_list',
        status: 'done',
        details: { executionTarget: 'local_companion', deviceName: 'Mic MacBook', needsFolderAuth: true, permissionDenied: true },
        result: JSON.stringify({ ok: true, projects: [] }),
      },
    ]);

    expect(state.localCompanion).toMatchObject({
      status: 'ready',
      deviceName: 'Mic MacBook',
      needsFolderAuth: true,
      permissionDenied: true,
    });

    act(() => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CloudEndpointTurnCards state={state} conversationId="11111111-2222-3333-4444-555555555555" />
        </SWRConfig>,
      );
    });

    const authBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('授权本地目录'),
    );
    const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('前往伴侣设置'),
    );
    const diskBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('打开完全磁盘访问'),
    );
    expect(authBtn).toBeDefined();
    expect(settingsBtn).toBeDefined();
    expect(diskBtn).toBeDefined();

    await act(async () => {
      authBtn!.click();
    });
    expect(addMount).toHaveBeenCalledWith({ tier: 'read_only' });
    expect(container.textContent).toContain('已授权目录，请重试');

    await act(async () => {
      diskBtn!.click();
    });
    expect(openPermissionGuide).toHaveBeenCalledWith('fullDisk');

    act(() => {
      settingsBtn!.click();
    });
    expect(window.location.hash).toBe('#/capabilities/devices');
  });

  it('flags tier-forbidden errors for settings guidance and clears stale needsFolderAuth after a later successful project read', () => {
    const tierBlocked = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-exec-blocked',
        name: 'companion_project_exec',
        status: 'done',
        details: { executionTarget: 'local_companion', deviceName: 'Mic MacBook', projectLabel: 'xopc' },
        result: JSON.stringify({ ok: false, error: 'PROJECT_EXEC_FORBIDDEN', message: 'Upgrade to dev_exec' }),
      },
    ]);
    expect(tierBlocked.localCompanion?.needsFolderAuth).toBe(true);

    const recovered = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-miss',
        name: 'companion_project_read',
        status: 'done',
        details: { executionTarget: 'local_companion', deviceName: 'Mic MacBook', needsFolderAuth: true },
        result: JSON.stringify({ ok: false, error: 'PROJECT_NOT_FOUND' }),
      },
      {
        type: 'tool_use',
        id: 't-hit',
        name: 'companion_project_read',
        status: 'done',
        details: { executionTarget: 'local_companion', deviceName: 'Mic MacBook', projectLabel: 'xopc' },
        result: JSON.stringify({ ok: true, result: { content: 'hello' } }),
      },
    ]);
    expect(recovered.localCompanion?.needsFolderAuth).toBeUndefined();
    expect(recovered.localCompanion?.projectLabel).toBe('xopc');
  });

  it('hides local companion and cloud workspace tips when running against a local gateway', () => {
    useGatewayStore.setState({ cloudMode: false });
    const state = extractCloudEndpointTurnState([
      {
        type: 'tool_use',
        id: 't-local-companion',
        name: 'companion_project_list',
        status: 'done',
      },
      {
        type: 'tool_use',
        id: 't-sandbox',
        name: 'sandbox_exec_command',
        status: 'done',
        details: { endpointId: 'sandbox:default', endpointKind: 'sandbox' },
      },
    ]);

    expect(state.localCompanion).toEqual({ status: 'ready' });
    expect(state.cloudWorkspaceStatus).toBe('ready');

    act(() => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CloudEndpointTurnCards state={state} conversationId="11111111-2222-3333-4444-555555555555" />
        </SWRConfig>,
      );
    });

    expect(container.innerHTML).toBe('');
    expect(container.querySelector('[data-local-companion-strip]')).toBeNull();
    expect(container.querySelector('[data-cloud-workspace-strip]')).toBeNull();
  });
});

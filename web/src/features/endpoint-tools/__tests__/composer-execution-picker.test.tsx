// @vitest-environment jsdom
import type { ExecutionDevice } from '@xopcai/endpoint-tools-protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerExecutionPicker } from '../composer-execution-picker';
import * as executionApi from '../execution-plane-api';
import * as devicePicker from '../execution-device-picker';

vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (selector: (s: { language: string }) => unknown) => selector({ language: 'zh' }),
}));

describe('ComposerExecutionPicker', () => {
  const CONV_ID = '11111111-1111-4111-8111-111111111111';
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('displays bound device and workspace directly in the composer trigger', () => {
    const devices: ExecutionDevice[] = [
      {
        deviceId: 'mac-1',
        endpointId: 'mac-1:ep',
        principalId: 'mac-1',
        kind: 'desktop',
        displayName: 'MacBook Pro',
        platform: 'darwin',
        lifecycle: 'online',
        attached: true,
        paused: false,
        screenLocked: false,
        unattendedMode: 'locked_block',
        chromeConnected: false,
        chromeTabsCount: 0,
        codingAgents: ['claude'],
        capabilities: ['read', 'edit', 'exec', 'coding_agent'],
        workspaces: [
          {
            workspaceId: 'ws-1',
            deviceId: 'mac-1',
            label: 'xopc',
            tier: 'dev_exec',
            allowCodingAgent: true,
            isolateWorktree: true,
          },
        ],
      },
    ];

    vi.spyOn(executionApi, 'useExecutionEnvironments').mockReturnValue({
      data: devices,
      isLoading: false,
      error: undefined,
      mutate: vi.fn(),
      isValidating: false,
    });

    vi.spyOn(devicePicker, 'useExecutionTarget').mockReturnValue({
      data: {
        endpointId: 'mac-1:ep',
        principalId: 'mac-1',
        connectionId: 'conn-1',
        expiresAt: Date.now() + 60_000,
        displayName: 'MacBook Pro',
        kind: 'desktop',
        lifecycle: 'online',
        workspaceId: 'ws-1',
        workspaceLabel: 'xopc',
      },
      isLoading: false,
      error: undefined,
      mutate: vi.fn(),
      isValidating: false,
    } as unknown as ReturnType<typeof devicePicker.useExecutionTarget>);

    act(() => {
      root.render(<ComposerExecutionPicker conversationId={CONV_ID} />);
    });
    expect(container.textContent).toContain('MacBook Pro / xopc');
  });

  it('stays hidden when only local non-executable desktop endpoints exist', () => {
    const localOnlyDesktop: ExecutionDevice[] = [
      {
        deviceId: 'local-mac',
        endpointId: 'local-mac:ep',
        principalId: 'local-mac',
        kind: 'desktop',
        displayName: 'xopc Desktop',
        platform: 'darwin',
        lifecycle: 'online',
        attached: true,
        paused: false,
        screenLocked: false,
        unattendedMode: 'locked_block',
        chromeConnected: false,
        chromeTabsCount: 0,
        codingAgents: [],
        capabilities: [],
        workspaces: [],
      },
    ];

    vi.spyOn(executionApi, 'useExecutionEnvironments').mockReturnValue({
      data: localOnlyDesktop,
      isLoading: false,
      error: undefined,
      mutate: vi.fn(),
      isValidating: false,
    });
    vi.spyOn(devicePicker, 'useExecutionTarget').mockReturnValue({
      data: null,
      isLoading: false,
      error: undefined,
      mutate: vi.fn(),
      isValidating: false,
    } as unknown as ReturnType<typeof devicePicker.useExecutionTarget>);

    act(() => {
      root.render(<ComposerExecutionPicker conversationId={CONV_ID} />);
    });
    expect(container.innerHTML).toBe('');
  });
});

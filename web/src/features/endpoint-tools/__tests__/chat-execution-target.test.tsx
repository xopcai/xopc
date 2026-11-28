// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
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

import { atMentionProviders } from '@/features/chat/palette/at-mention-api';
import { ChatExecutionTargetPill } from '@/features/endpoint-tools/chat-execution-target-pill';

const CONVERSATION_ID = '11111111-2222-4333-8444-555555555555';

describe('@endpoint mention provider & ChatExecutionTargetPill', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    fetchManagedDevicesMock.mockReset();
    apiFetchMock.mockReset();
    fetchJsonMock.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('discovers online desktop and wakeable sandbox endpoints via @ mention', async () => {
    fetchManagedDevicesMock.mockResolvedValue([
      {
        id: 'sb-1',
        displayName: 'xopc Cloud Sandbox',
        kind: 'sandbox',
        platform: 'linux',
        createdAt: 100,
        access: null,
        principal: { createdAt: 100 },
        endpoints: [
          {
            principalId: 'sb-1',
            endpointId: 'sb-1:sandbox',
            connectionId: 'wakeable',
            displayName: 'xopc Cloud Sandbox',
            kind: 'sandbox',
            platform: 'linux',
            appVersion: '0.1.0',
            availability: 'background',
            lifecycle: 'wakeable',
            workspaceSummary: {
              rootLabels: ['analytics-repo', 'src', 'package.json'],
              gitBranch: 'main',
              updatedAt: 100,
            },
            lastHeartbeatAt: 0,
            tools: [],
          },
        ],
      },
      {
        id: 'mac-1',
        displayName: 'Joyce MacBook',
        kind: 'desktop',
        platform: 'darwin',
        createdAt: 200,
        access: null,
        principal: { createdAt: 200 },
        endpoints: [
          {
            principalId: 'mac-1',
            endpointId: 'mac-1:desktop',
            connectionId: 'live-1',
            displayName: 'Joyce MacBook',
            kind: 'desktop',
            platform: 'darwin',
            appVersion: '0.1.0',
            availability: 'foreground',
            lifecycle: 'online',
            lastHeartbeatAt: 200,
            tools: [],
          },
        ],
      },
    ]);

    const endpointProvider = atMentionProviders.find(p => p.kind === 'endpoint')!;
    expect(endpointProvider).toBeDefined();

    const sandboxMatches = await endpointProvider.search('沙箱', {
      conversationId: CONVERSATION_ID,
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    });
    expect(sandboxMatches).toEqual([
      expect.objectContaining({
        kind: 'endpoint',
        endpointId: 'sb-1:sandbox',
        endpointKind: 'sandbox',
        lifecycle: 'wakeable',
        description: expect.stringContaining('analytics-repo (main)'),
      }),
    ]);

    const macMatches = await endpointProvider.search('电脑', {
      conversationId: CONVERSATION_ID,
      language: 'zh',
      selectedContextKeys: new Set(),
      recentPaths: new Set(),
    });
    expect(macMatches).toEqual([
      expect.objectContaining({
        kind: 'endpoint',
        endpointId: 'mac-1:desktop',
        endpointKind: 'desktop',
        lifecycle: 'online',
      }),
    ]);
  });

  it('stays hidden when unpinned and renders removable @device pill when pinned', async () => {
    apiFetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));

    await act(async () => {
      root.render(
        <SWRConfig key="unpinned" value={{ provider: () => new Map() }}>
          <ChatExecutionTargetPill conversationId={CONVERSATION_ID} />
        </SWRConfig>,
      );
    });
    expect(container.querySelector('[data-chat-execution-target]')).toBeNull();

    apiFetchMock.mockResolvedValueOnce(
      Response.json({
        ok: true,
        payload: {
          endpointId: 'mac-1:desktop',
          principalId: 'mac-1',
          connectionId: 'live-1',
          expiresAt: Date.now() + 60_000,
          displayName: 'Joyce MacBook',
          kind: 'desktop',
          lifecycle: 'online',
        },
      }),
    );
    fetchJsonMock.mockResolvedValueOnce({ ok: true, payload: { removed: true } });

    await act(async () => {
      root.render(
        <SWRConfig key="pinned" value={{ provider: () => new Map() }}>
          <ChatExecutionTargetPill conversationId={CONVERSATION_ID} />
        </SWRConfig>,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-chat-execution-target="mac-1:desktop"]')).not.toBeNull();
    });
    const pill = container.querySelector('[data-chat-execution-target="mac-1:desktop"]');
    expect(pill?.textContent).toContain('@Joyce MacBook');

    const clearBtn = pill?.querySelector('button');
    expect(clearBtn).not.toBeNull();
    await act(async () => {
      clearBtn?.click();
    });
    expect(fetchJsonMock).toHaveBeenCalledWith(
      expect.stringContaining(`/api/endpoint-tools/targets/${CONVERSATION_ID}`),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(container.querySelector('[data-chat-execution-target]')).toBeNull();
  });
});

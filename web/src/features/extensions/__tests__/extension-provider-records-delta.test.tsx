// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchGatewayRealtimeEvent } from '@/features/gateway/dispatch-realtime-event';
import { ExtensionProvider, useExtensionRouter } from '../extension-provider';

vi.mock('../theme-bridge', () => ({
  observeExtensionTheme: () => () => {},
  buildThemeInfo: () => ({ mode: 'light', tokens: {} }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function MountedFrame({
  extensionId,
  iframe,
  permissions = ['storage'],
}: {
  extensionId: string;
  iframe: HTMLIFrameElement;
  permissions?: string[];
}) {
  const router = useExtensionRouter();
  useEffect(() => {
    router.registerIframe(extensionId, iframe, permissions, 'a'.repeat(64), 'grant-1', true);
    return () => router.unregisterIframe(extensionId);
  }, [extensionId, iframe, permissions, router]);
  return null;
}

describe('ExtensionProvider records.delta realtime forwarding', () => {
  it('forwards local_app.records.delta to the matching iframe once across dual-topic broadcasts', async () => {
    const targetFrame = document.createElement('iframe');
    const otherFrame = document.createElement('iframe');
    document.body.append(targetFrame, otherFrame);
    const targetPost = vi.spyOn(targetFrame.contentWindow!, 'postMessage');
    const otherPost = vi.spyOn(otherFrame.contentWindow!, 'postMessage');

    try {
      await act(async () => {
        root.render(
          <ExtensionProvider>
            <MountedFrame extensionId="client-followups" iframe={targetFrame} />
            <MountedFrame extensionId="delivery-review" iframe={otherFrame} />
          </ExtensionProvider>,
        );
      });

      const payload = {
        appId: 'app-1',
        extensionId: 'client-followups',
        collection: 'followups',
        records: [
          {
            extensionId: 'client-followups',
            collection: 'followups',
            recordId: 'rec_agent_1',
            data: { title: 'Confirm contract', client: 'Acme', status: '待联系' },
            version: 1,
            updatedAtMs: 1700000000000,
            updatedBy: 'agent',
            deletedAtMs: null,
          },
        ],
      };

      // Simulate Gateway publishing local_app.records.delta to both `gateway` and `sessions` topics.
      await act(async () => {
        dispatchGatewayRealtimeEvent('local_app.records.delta', payload);
        dispatchGatewayRealtimeEvent('local_app.records.delta', payload);
      });

      expect(targetPost).toHaveBeenCalledTimes(1);
      expect(targetPost).toHaveBeenCalledWith(
        {
          source: 'xopc-host',
          type: 'event',
          event: 'records.delta.followups',
          data: payload.records,
        },
        '*',
      );
      expect(otherPost).not.toHaveBeenCalled();
    } finally {
      targetFrame.remove();
      otherFrame.remove();
    }
  });
});

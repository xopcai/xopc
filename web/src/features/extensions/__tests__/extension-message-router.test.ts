// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtensionMessageRouter, registerBuiltinMethods } from '../extension-message-router';
import { useGatewayStore } from '@/stores/gateway-store';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); vi.restoreAllMocks(); });
function setup() {
  const router = new ExtensionMessageRouter();
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  router.registerIframe('trusted', iframe, ['storage']);
  const reply = vi.spyOn(iframe.contentWindow!, 'postMessage');
  const handler = vi.fn().mockResolvedValue('result');
  router.registerMethod('storage.get', handler);
  const send = (source: Window | null, extensionId = 'trusted') => window.dispatchEvent(new MessageEvent('message', {
    source, data: { source: 'xopc-extension', extensionId, type: 'request', requestId: 'r1', method: 'storage.get', params: { key: 'key' } },
  }));
  cleanups.push(() => { router.dispose(); iframe.remove(); });
  return { router, iframe, handler, reply, send };
}
describe('extension iframe identity', () => {
  it.each(['feeds.list', 'feeds.syncNow', 'recipes.list', 'recipes.run', 'recipes.listRuns', 'decisions.list', 'decisions.openReview'])(
    'reports retired %s locally without sending an API request', async method => {
      const { router, iframe, reply } = setup();
      registerBuiltinMethods(router);
      const request = vi.spyOn(globalThis, 'fetch');
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: {
        source: 'xopc-extension', extensionId: 'trusted', type: 'request', requestId: 'old', method,
      } }));
      await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.objectContaining({ message: expect.stringContaining('no longer available') }),
      }), '*'));
      expect(request).not.toHaveBeenCalled();
    },
  );
  it('rejects null and unregistered message sources', async () => {
    const { handler, send } = setup();
    send(null);
    send(window);
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();
  });
  it('derives identity from the registered frame, not the claimed extension ID', async () => {
    const { iframe, handler, reply, send } = setup();
    send(iframe.contentWindow, 'other-extension');
    await Promise.resolve();
    expect(handler).toHaveBeenCalledWith('trusted', { key: 'key' });
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({ type: 'response', result: 'result' }), '*'));
  });
  it.each(['unregister', 'permissions', 'logout'] as const)('drops pending responses after %s', async (change) => {
    const { router, iframe, handler, reply, send } = setup();
    let resolve!: (value: string) => void;
    handler.mockReturnValue(new Promise<string>(done => { resolve = done; }));
    send(iframe.contentWindow);
    await Promise.resolve();
    const previous = useGatewayStore.getState().conversationId;
    if (change === 'unregister') router.unregisterIframe('trusted');
    if (change === 'permissions') router.registerIframe('trusted', iframe, []);
    if (change === 'logout') useGatewayStore.setState({ conversationId: 'changed-identity' });
    reply.mockClear();
    resolve('private result');
    await Promise.resolve();
    expect(reply).not.toHaveBeenCalled();
    useGatewayStore.setState({ conversationId: previous });
  });
  it('does not process messages from a disposed or replaced frame', async () => {
    const { router, iframe, handler, send } = setup();
    router.dispose();
    send(iframe.contentWindow);
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();
  });

  it('persists records in-memory across preview CRUD without touching production APIs', () => {
    const router = new ExtensionMessageRouter();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    cleanups.push(() => { router.dispose(); iframe.remove(); });
    router.registerIframe('draft-app', iframe, ['storage'], 'digest-1', undefined, true, 'preview-session-1');

    const up1 = router.previewRecordsUpsert('draft-app', 'tasks', { recordId: 't1', data: { title: 'Drink water' }, clientMutationId: 'm1' });
    expect(up1.record.version).toBe(1);
    expect(up1.deduplicated).toBe(false);

    const dup = router.previewRecordsUpsert('draft-app', 'tasks', { recordId: 't1', data: { title: 'Changed' }, clientMutationId: 'm1' });
    expect(dup.deduplicated).toBe(true);
    expect(dup.record.data).toEqual({ title: 'Drink water' });

    router.previewRecordsUpsert('draft-app', 'tasks', { recordId: 't2', data: { title: 'Walk 20m' } });

    const page1 = router.previewRecordsList('draft-app', 'tasks', { limit: 1, offset: 0 });
    expect(page1.records).toHaveLength(1);
    expect(page1.total).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(1);

    const page2 = router.previewRecordsList('draft-app', 'tasks', { limit: 1, offset: 1 });
    expect(page2.records).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextOffset).toBeNull();

    const del = router.previewRecordsDelete('draft-app', 'tasks', 't1', { expectedVersion: 1 });
    expect(del.record?.deletedAtMs).not.toBeNull();
    expect(router.previewRecordsList('draft-app', 'tasks').records).toHaveLength(1);

    // Switching preview session starts with an isolated clean slate
    router.registerIframe('draft-app', iframe, ['storage'], 'digest-2', undefined, true, 'preview-session-2');
    expect(router.previewRecordsList('draft-app', 'tasks').records).toHaveLength(0);
  });

  it('forwards live records.delta events to mounted frames with storage permission and deduplicates dual-topic copies', () => {
    const router = new ExtensionMessageRouter();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    cleanups.push(() => { router.dispose(); iframe.remove(); });
    router.registerIframe('client-followups', iframe, ['theme', 'storage'], 'digest-1', 'grant-1', true);
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage');

    const r1 = {
      extensionId: 'client-followups',
      collection: 'followups',
      recordId: 'rec_1',
      data: { title: 'Send proposal', client: 'Acme' },
      version: 1,
      updatedAtMs: 1000,
      updatedBy: 'agent',
      deletedAtMs: null,
    };

    expect(router.forwardRecordsDelta('client-followups', 'followups', [r1])).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenLastCalledWith(
      {
        source: 'xopc-host',
        type: 'event',
        event: 'records.delta.followups',
        data: [r1],
      },
      '*',
    );

    // Exact duplicate from gateway + sessions dual-topic broadcast is skipped
    expect(router.forwardRecordsDelta('client-followups', 'followups', [r1])).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);

    // Next version is forwarded
    const r1v2 = { ...r1, version: 2, updatedAtMs: 2000, data: { ...r1.data, status: '已完成' } };
    expect(router.forwardRecordsDelta('client-followups', 'followups', [r1v2])).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith(
      {
        source: 'xopc-host',
        type: 'event',
        event: 'records.delta.followups',
        data: [r1v2],
      },
      '*',
    );

    // Soft-delete tombstone is forwarded
    const r1v3 = { ...r1v2, version: 3, updatedAtMs: 3000, deletedAtMs: 3000 };
    expect(router.forwardRecordsDelta('client-followups', 'followups', [r1v3])).toBe(true);
    expect(post).toHaveBeenCalledTimes(3);

    // Re-registering the frame clears dedup state
    router.registerIframe('client-followups', iframe, ['theme', 'storage'], 'digest-1', 'grant-1', true);
    expect(router.forwardRecordsDelta('client-followups', 'followups', [r1v3])).toBe(true);
    expect(post).toHaveBeenCalledTimes(4);
  });

  it('blocks records.delta forwarding for preview frames, missing storage permission, or stale gateway sessions', () => {
    const router = new ExtensionMessageRouter();
    const previewFrame = document.createElement('iframe');
    const noPermFrame = document.createElement('iframe');
    const liveFrame = document.createElement('iframe');
    document.body.append(previewFrame, noPermFrame, liveFrame);
    cleanups.push(() => { router.dispose(); previewFrame.remove(); noPermFrame.remove(); liveFrame.remove(); });

    router.registerIframe('preview-app', previewFrame, ['storage'], 'digest-p', undefined, true, 'preview-1');
    router.registerIframe('no-perm-app', noPermFrame, ['theme'], 'digest-n', 'grant-n', true);
    router.registerIframe('live-app', liveFrame, ['storage'], 'digest-l', 'grant-l', true);

    const previewPost = vi.spyOn(previewFrame.contentWindow!, 'postMessage');
    const noPermPost = vi.spyOn(noPermFrame.contentWindow!, 'postMessage');
    const livePost = vi.spyOn(liveFrame.contentWindow!, 'postMessage');

    const record = { recordId: 'rec_1', version: 1, updatedAtMs: 1000, deletedAtMs: null, data: { title: 'Test' } };

    expect(router.forwardRecordsDelta('preview-app', 'items', [record])).toBe(false);
    expect(router.forwardRecordsDelta('no-perm-app', 'items', [record])).toBe(false);
    expect(router.forwardRecordsDelta('unregistered-app', 'items', [record])).toBe(false);
    expect(previewPost).not.toHaveBeenCalled();
    expect(noPermPost).not.toHaveBeenCalled();

    const previous = useGatewayStore.getState().conversationId;
    useGatewayStore.setState({ conversationId: 'switched-gateway' });
    expect(router.forwardRecordsDelta('live-app', 'items', [record])).toBe(false);
    expect(livePost).not.toHaveBeenCalled();
    useGatewayStore.setState({ conversationId: previous });
  });

  it('supports multiple concurrent iframes for the same extension and rejects non-opaque origins', async () => {
    const router = new ExtensionMessageRouter();
    const frameA = document.createElement('iframe');
    const frameB = document.createElement('iframe');
    document.body.append(frameA, frameB);
    cleanups.push(() => { router.dispose(); frameA.remove(); frameB.remove(); });
    router.registerIframe('multi', frameA, ['storage']);
    router.registerIframe('multi', frameB, ['storage']);
    const handler = vi.fn().mockResolvedValue('ok');
    router.registerMethod('storage.get', handler);

    // Rejects navigated external origins even if event.source matches.
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://evil.example',
      source: frameA.contentWindow,
      data: { source: 'xopc-extension', extensionId: 'multi', type: 'request', requestId: 'evil-1', method: 'storage.get' },
    }));
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();

    // Both frames remain independently addressable with opaque `'null'` origin.
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'null',
      source: frameA.contentWindow,
      data: { source: 'xopc-extension', extensionId: 'multi', type: 'request', requestId: 'a1', method: 'storage.get' },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'null',
      source: frameB.contentWindow,
      data: { source: 'xopc-extension', extensionId: 'multi', type: 'request', requestId: 'b1', method: 'storage.get' },
    }));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));

    // Unregistering frameA keeps frameB operational.
    router.unregisterIframe('multi', frameA);
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'null',
      source: frameB.contentWindow,
      data: { source: 'xopc-extension', extensionId: 'multi', type: 'request', requestId: 'b2', method: 'storage.get' },
    }));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(3));
  });

  it('restricts ui.navigate to allowlisted routes and blocks arbitrary settings/capability redirects', async () => {
    const { router, iframe, reply } = setup();
    registerBuiltinMethods(router);
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'null',
      source: iframe.contentWindow,
      data: { source: 'xopc-extension', extensionId: 'trusted', type: 'request', requestId: 'nav-1', method: 'ui.navigate', params: { path: '/settings/security' } },
    }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'nav-1',
      error: expect.objectContaining({ message: expect.stringContaining('not allowed') }),
    }), '*'));
  });
});

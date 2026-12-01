// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtensionMessageRouter } from '../extension-message-router';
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
});

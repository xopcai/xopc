import { describe, expect, it, vi } from 'vitest';

import { createExtensionClient } from './client.js';
import type { Transport } from './transport.js';

describe('extension client product navigation', () => {
  it('shares run subscriptions and stops only after the final listener is removed', async () => {
    const request = vi.fn(async () => undefined), off = vi.fn();
    const on = vi.fn(() => off);
    const client = createExtensionClient({ transport: { request, on } as unknown as Transport });
    const [first, second] = await Promise.all([client.automation.watchRun('run', vi.fn()), client.automation.watchRun('run', vi.fn())]);
    expect(request.mock.calls).toEqual([['automation.watchRun', { runId: 'run' }]]);
    first(); first(); expect(request).toHaveBeenCalledTimes(1);
    second(); expect(request.mock.calls[1]).toEqual(['automation.unwatchRun', { runId: 'run' }]);
    expect(off).toHaveBeenCalledTimes(2);
    await client.automation.reviewProposal('proposal');
    expect(request).toHaveBeenLastCalledWith('automation.reviewProposal', { proposalId: 'proposal' });
  });
  it('opens host attachment and resource review without supplying authority', async () => {
    const request = vi.fn(async () => undefined);
    const client = createExtensionClient({ transport: { request } as unknown as Transport });
    await client.files.pickAttachment();
    await client.requests.review('request');
    expect(request.mock.calls).toEqual([['files.pickAttachment'], ['apps.reviewRequest', { requestId: 'request' }]]);
  });
  it('requests permission review without sending grants or identity', async () => {
    const request = vi.fn(async () => undefined);
    const client = createExtensionClient({ transport: { request } as unknown as Transport });
    await client.ui.reviewPermissions();
    expect(request).toHaveBeenCalledWith('ui.reviewPermissions');
  });
  it('forwards the pinned capability contract without attaching caller authority', async () => {
    const request = vi.fn(async () => ({ status: 'succeeded', releaseId: 'release', data: {} }));
    const client = createExtensionClient({ transport: { request } as unknown as Transport });
    const call = { majorVersion: 1, descriptorDigest: 'a'.repeat(64), input: {} };
    await client.capability.describe('xopc.notes.list');
    await client.capability.call('xopc.notes.list', call);
    expect(request.mock.calls).toEqual([
      ['capability.describe', { id: 'xopc.notes.list' }], ['capability.call', { id: 'xopc.notes.list', call }],
    ]);
  });
  it('opens first-class product references through the host router', async () => {
    const request = vi.fn(async () => undefined);
    const transport = {
      ready: Promise.resolve(),
      request,
      emit: vi.fn(),
      on: vi.fn(() => () => undefined),
    } as unknown as Transport;
    const client = createExtensionClient({ transport });

    await client.ui.openProduct({ kind: 'note', id: 'note/1' });

    expect(request).toHaveBeenCalledWith('ui.navigate', {
      path: '/notes/note%2F1',
    });
  });

  it('rejects references without a routable product surface', async () => {
    const transport = {
      ready: Promise.resolve(),
      request: vi.fn(),
      emit: vi.fn(),
      on: vi.fn(() => () => undefined),
    } as unknown as Transport;
    const client = createExtensionClient({ transport });

    await expect(client.ui.openProduct({ kind: 'file', id: '/tmp/result.md' }))
      .rejects.toThrow('cannot be opened');
  });

  it('forwards structured records, connectivity, haptics, image picker, and share methods', async () => {
    const request = vi.fn(async () => ({ records: [], cursorMs: 0, state: 'online' }));
    const handlers = new Map<string, (data: unknown) => void>();
    const on = vi.fn((event: string, handler: (data: unknown) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    });
    const client = createExtensionClient({ transport: { request, on } as unknown as Transport });

    await client.records.list('logs', { sinceMs: 100 });
    await client.records.upsert('logs', { recordId: 'r1', data: { ml: 250 } });
    await client.records.delete('logs', 'r1', { expectedVersion: 1 });
    await client.connectivity.getState();
    await client.device.haptics('selection');
    await client.media.pickImage({ source: 'library' });
    await client.ui.share({ title: 'Tracker', text: 'Done' });

    const onDelta = vi.fn();
    const unsub = client.records.onChange('logs', onDelta);
    handlers.get('records.delta.logs')?.([{ recordId: 'r1' }]);
    expect(onDelta).toHaveBeenCalledWith([{ recordId: 'r1' }]);
    unsub();

    expect(request.mock.calls).toEqual([
      ['records.list', { collection: 'logs', sinceMs: 100 }],
      ['records.upsert', { collection: 'logs', recordId: 'r1', data: { ml: 250 } }],
      ['records.delete', { collection: 'logs', recordId: 'r1', expectedVersion: 1 }],
      ['connectivity.getState'],
      ['device.haptics', { style: 'selection' }],
      ['media.pickImage', { source: 'library' }],
      ['ui.share', { title: 'Tracker', text: 'Done' }],
    ]);
  });

  it('forwards inbox review and feed sync methods', async () => {
    const request = vi.fn(async () => ({ ok: true }));
    const handlers = new Map<string, (data: unknown) => void>();
    const on = vi.fn((event: string, handler: (data: unknown) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    });
    const client = createExtensionClient({
      transport: { ready: Promise.resolve(), request, emit: vi.fn(), on } as never,
    });

    await client.records.list('watches', { reviewState: 'pending', limit: 20 });
    await client.records.review('watches', 'rec-1', { decision: 'accept', patchData: { note: 'verified' } });
    await client.feeds.list();
    await client.feeds.syncNow('flight-watch');

    const onStatus = vi.fn();
    const unsub = client.feeds.onStatus(onStatus);
    handlers.get('feeds.status')?.({ feedId: 'flight-watch', status: 'ok' });
    expect(onStatus).toHaveBeenCalledWith({ feedId: 'flight-watch', status: 'ok' });
    unsub();

    expect(request.mock.calls).toEqual([
      ['records.list', { collection: 'watches', reviewState: 'pending', limit: 20 }],
      ['records.review', { collection: 'watches', recordId: 'rec-1', decision: 'accept', patchData: { note: 'verified' } }],
      ['feeds.list'],
      ['feeds.syncNow', { feedId: 'flight-watch' }],
    ]);
  });

  it('forwards M2 recipe, decision pack, and scoped memory slice methods', async () => {
    const request = vi.fn(async () => ({ ok: true }));
    const handlers = new Map<string, (data: unknown) => void>();
    const on = vi.fn((event: string, handler: (data: unknown) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    });
    const client = createExtensionClient({
      transport: { ready: Promise.resolve(), request, emit: vi.fn(), on } as never,
    });

    await client.recipes.list();
    await client.recipes.run('draft-price-match', { input: { recordId: 'rec-1' } });
    await client.recipes.listRuns(10);
    await client.decisions.list('pending');
    await client.decisions.openReview('dpack-1');
    await client.context.getMemorySlice(['preferences.diet', 'finance.currency']);

    expect(request.mock.calls).toEqual([
      ['recipes.list'],
      ['recipes.run', { recipeId: 'draft-price-match', input: { recordId: 'rec-1' } }],
      ['recipes.listRuns', { limit: 10 }],
      ['decisions.list', { status: 'pending' }],
      ['decisions.openReview', { packId: 'dpack-1' }],
      ['context.getMemorySlice', { slices: ['preferences.diet', 'finance.currency'] }],
    ]);
  });
});

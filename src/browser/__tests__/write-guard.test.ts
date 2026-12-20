import { expect, it } from 'vitest';
import { verifyBrowserExpectation, type BrowserObservation } from '@xopcai/browser-control-contract';

import { BrowserWriteGuard } from '../runtime/write-guard.js';

const page: BrowserObservation = {
  sessionId: 's', tabId: 't', url: 'https://example.org', documentId: 'd', title: 'test',
  revision: 1, nodes: [{ ref: 'e2', role: 'button', name: 'Send', states: [] }],
  changes: { added: [], changed: [], removed: [] }, textExcerpt: 'Status\nQueued\nDetails',
};

it('blocks concurrent dispatch and ambiguous timeouts, but allows retry after a preflight rejection', async () => {
  const guard = new BrowserWriteGuard();
  const input = { action: 'click' as const, revision: 1, ref: 'e2' };
  let calls = 0;
  const attempt = () => guard.run(input, page, page.nodes[0], 'external_effect',
    async () => ({ ok: false, error: { code: ++calls === 1 ? 'STALE_OBSERVATION' : 'TIMEOUT', message: 'test' } }),
    async () => page);
  expect(await attempt()).toMatchObject({ error: { code: 'STALE_OBSERVATION' } });
  const [first, parallel] = await Promise.all([attempt(), attempt()]);
  expect(first).toMatchObject({ error: { code: 'TIMEOUT' } });
  expect(parallel).toMatchObject({ error: { message: expect.stringContaining('in progress') } });
  expect(await attempt()).toMatchObject({ error: { message: expect.stringContaining('withheld') } });
  expect(calls).toBe(2);
});

it('preflights retained inputs once on a different action after resume without replaying the old target', async () => {
  const guard = new BrowserWriteGuard();
  const observe = async () => ({ ...page, nodes: [
    ...page.nodes,
    { ref: 'xopc-e3', role: 'button', name: 'Schedule', states: [] },
    { ref: 'xopc-e4', role: 'textbox', name: 'Duration', value: '30', states: [] },
  ] });
  const before = await observe();
  expect(verifyBrowserExpectation({ ref: 'e3', state: 'visible' }, before)).toBeNull();
  expect(verifyBrowserExpectation({ ref: 'e3', state: 'hidden' }, before)).toContain('still visible');
  let sent = 0;
  const click = (index: number) => guard.run(
    { action: 'click', ref: before.nodes[index]!.ref, revision: 1 }, before, before.nodes[index],
    'draft', async onRequest => {
      sent++;
      onRequest?.();
      return { ok: true, receipt: { action: 'click', risk: 'draft', durationMs: 1, verified: true, observation: before } };
    }, observe,
  );
  expect(await click(0)).toMatchObject({ ok: true });
  guard.beginDelegation();
  expect(await click(0)).toMatchObject({ error: { message: expect.stringContaining('Repeat write withheld') } });
  expect(await click(1)).toMatchObject({ error: { message: expect.stringContaining('No action sent') } });
  expect(sent).toBe(1);
  expect(await click(1)).toMatchObject({ ok: true });
  expect(sent).toBe(2);
});

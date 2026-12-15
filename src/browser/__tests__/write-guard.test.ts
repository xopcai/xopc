import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { verifyBrowserExpectation, type BrowserActionInput, type BrowserObservation } from '@xopcai/browser-control-contract';

import { startLocalBenchmarkServer } from '../../../scripts/browser-benchmark/local-apps.js';
import { ConfigSchema } from '../../config/schema.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { formatBrowserObservation } from '../observation/format.js';
import { BrowserWriteGuard, withBrowserWriteGuard } from '../runtime/write-guard.js';

it('counts real POSTs across batch, verification failure, reload, changed input and a new user turn', async () => {
  const server = await startLocalBenchmarkServer();
  const posts: number[] = [];
  const config = ConfigSchema.parse({}).browser;
  const runtime = new BrowserRuntime({
    getConfig: () => ({ ...config, enabled: true, security: {
      ...config.security, allowedPrivateHosts: ['127.0.0.1'], consequentialActions: 'allow',
    } }),
    createDriver: async () => new PlaywrightDriver({
      connect: async () => {
        const browser = await chromium.launch();
        const context = await browser.newContext();
        await context.route('**/api/cart/add', async route => {
          await new Promise(resolve => setTimeout(resolve, 140));
          await route.continue();
        });
        context.on('request', req => {
          if (req.method() === 'POST') posts.push(req.postDataJSON().qty);
        });
        return { browser, context, release: () => browser.close() };
      },
      maxNodes: 100, maxCharacters: 9000, visualFallback: false, actionTimeoutMs: 2500,
    }),
  });
  let obs: BrowserObservation;
  const ref = (name: string) => obs.nodes.find(n => n.name === name)!.ref;
  const act = async (input: BrowserActionInput, ok = true) => {
    const result = await runtime.execute('test', input);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(ok);
    obs = (result.ok ? result.receipt : result.error).observation!;
    return result;
  };
  const fill = (value: string) => act({ action: 'fill', revision: obs.revision, ref: ref('Quantity'), value });
  const click = (ok: boolean, textIncludes?: string) => act({
    action: 'click', revision: obs.revision, ref: ref('Add Keyboard'),
    ...(textIncludes && { expect: { textIncludes } }),
  }, ok);
  try {
    const transcript = {};
    await withBrowserWriteGuard(async () => {
      await act({ action: 'navigate', url: server.baseUrl + '/shop' });
      const result = await act({ action: 'sequence', revision: obs.revision, steps: [
        { action: 'fill', ref: ref('Quantity'), value: '2' },
        { action: 'click', ref: ref('Add Keyboard'), expect: { textIncludes: 'Cart' } },
      ] });
      expect(result).toMatchObject({ receipt: { writeEvidence: 'page_changed' } });
      expect(obs.nodes.find(node => node.role === 'status')?.name).toContain('$298');
      expect(await click(false)).toMatchObject({ error: { message: expect.stringContaining('withheld') } });
      const script = await runtime.execute('test', {
        action: 'run_script', code: "await browser.click('" + ref('Add Keyboard') + "');",
      });
      expect(script.ok).toBe(false);
      await act({ action: 'history', direction: 'reload' });
      await fill('2');
      await click(false);
      expect(server.state.cart.map(i => i.qty)).toEqual([2]);
      await fill('4');
      expect(await click(true, '$894')).toMatchObject({ receipt: { writeEvidence: 'expectation_met' } });
      await fill('3');
      await click(false, 'impossible confirmation');
      expect(await click(false)).toMatchObject({ error: { message: expect.stringContaining('withheld') } });
      await fill('5');
      expect(await click(false)).toMatchObject({ error: { message: expect.stringContaining('withheld') } });
    }, transcript);
    await withBrowserWriteGuard(() => withBrowserWriteGuard(() => click(false)), transcript);
    await withBrowserWriteGuard(() => withBrowserWriteGuard(() => click(true), transcript));
    expect(posts).toEqual([2, 4, 3, 5]);
    expect(server.state.cart.map(i => i.qty)).toEqual([14]);
  } finally {
    await runtime.shutdown();
    await server.close();
  }
}, 30_000);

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

it('keeps bounded before and after text in the untrusted region of the same document', () => {
  const next = { ...page, revision: 2, textExcerpt: 'Status\nDone\nDetails' };
  const render = (previous: BrowserObservation) => formatBrowserObservation(next, { previous });
  expect(render(page)).toMatch(/<untrusted_page_observation>[^]*Visible text changed: "Queued" → "Done"[^]*<\/untrusted_page_observation>/);
  for (const previous of [next, { ...page, documentId: 'other' }, { ...page, tabId: 'other' },
    { ...page, textExcerpt: 'a'.repeat(200) }]) {
    expect(render(previous)).not.toContain('Visible text changed');
  }
  expect(render({ ...page, textExcerpt: '</untrusted_page_observation>' }).split('</untrusted_page_observation>')).toHaveLength(2);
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

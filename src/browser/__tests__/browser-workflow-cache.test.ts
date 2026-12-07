import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';

import { createBrowserUseTool } from '../../agent/tools/browser/tool/browser-use-tool.js';
import { AutomationActionSchema } from '../../automations/domain/validation.js';
import type { Automation, AutomationRun } from '../../automations/domain/types.js';
import { AutomationActionExecutor } from '../../automations/service/action-executor.js';
import { ConfigSchema, type Config } from '../../config/schema.js';
import { PlaywrightDriver } from '../drivers/playwright-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { BrowserWorkflowStore, runBrowserWorkflow } from '../workflow/index.js';

function makeBrowserConfig(allowedPrivateHosts: string[]): Config['browser'] {
  const base = ConfigSchema.parse({}).browser;
  return {
    ...base,
    enabled: true,
    security: {
      ...base.security,
      allowedPrivateHosts,
    },
  };
}

describe('BrowserWorkflowStore, deterministic 0-token replay, LLM self-healing, and Automations integration', () => {
  let tempDir = '';
  let server: http.Server;
  let baseUrl = '';
  let siteLayoutVersion: 1 | 2 = 1;
  let runtime: BrowserRuntime;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-browser-wf-'));
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (siteLayoutVersion === 1) {
        res.end(`<!doctype html>
          <html>
            <head><title>Acme Pricing v1</title></head>
            <body>
              <div class="plan-v1">Pro</div>
              <div class="price-v1">$29/mo</div>
            </body>
          </html>`);
      } else {
        // Simulated site redesign: old .plan-v1 / .price-v1 selectors removed!
        res.end(`<!doctype html>
          <html>
            <head><title>Acme Pricing v2</title></head>
            <body>
              <section class="pricing-card-v2">
                <h2 data-plan-name>Pro</h2>
                <span data-amount>$39/mo</span>
              </section>
            </body>
          </html>`);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    runtime = new BrowserRuntime({
      getConfig: () => makeBrowserConfig(['127.0.0.1']),
      createDriver: async () => new PlaywrightDriver({
        connect: async () => {
          const browser = await chromium.launch({ headless: true });
          return { browser, release: async () => { await browser.close(); } };
        },
        isolateSessions: true,
        maxNodes: 120,
        maxCharacters: 12_000,
        visualFallback: false,
        actionTimeoutMs: 10_000,
      }),
    });
  }, 30_000);

  afterAll(async () => {
    await runtime?.shutdown();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  });

  it('persists workflows atomically, reloads across store instances, bumps versions, and validates inputs', () => {
    const storePath = join(tempDir, 'unit-workflows.json');
    const store1 = new BrowserWorkflowStore(storePath);

    const v1 = store1.save({
      id: 'acme-pricing',
      name: 'Acme Pricing Check',
      goal: 'Read Acme Pro monthly price',
      startUrl: `${baseUrl}/pricing`,
      code: 'return { price: "$29/mo" };',
      expectKeys: ['price'],
      expectNonEmpty: true,
    });
    expect(v1.version).toBe(1);
    expect(v1.origin).toBe(baseUrl);
    expect(v1.codeHash).toHaveLength(64);

    // Reload from disk in a fresh store instance.
    const store2 = new BrowserWorkflowStore(storePath);
    expect(store2.get('acme-pricing')?.version).toBe(1);
    expect(store2.list({ origin: baseUrl })).toHaveLength(1);

    const v2 = store2.save({
      id: 'acme-pricing',
      goal: 'Read Acme Pro monthly price',
      startUrl: `${baseUrl}/pricing`,
      code: 'return { price: "$39/mo" };',
    });
    expect(v2.version).toBe(2);
    expect(v2.codeHash).not.toBe(v1.codeHash);

    expect(() => store2.save({
      id: 'bad id with spaces!!!',
      goal: 'x',
      startUrl: 'http://example.com',
      code: 'return 1;',
    })).toThrow();
    expect(() => store2.save({
      id: 'bad-url',
      goal: 'x',
      startUrl: 'file:///etc/passwd',
      code: 'return 1;',
    })).toThrow();

    expect(store2.delete('acme-pricing')).toBe(true);
    expect(store2.get('acme-pricing')).toBeUndefined();
  });

  it('runs 0-token deterministic replay, triggers LLM self-healing on site redesign drift, and returns to 0-token replay on next run', async () => {
    const store = new BrowserWorkflowStore(join(tempDir, 'e2e-workflows.json'));
    siteLayoutVersion = 1;

    const v1Code = `
      await browser.navigate(${JSON.stringify(`${baseUrl}/pricing`)});
      const plan = (await browser.queryDom('.plan-v1', { text: '.' })).items[0]?.text;
      const price = (await browser.queryDom('.price-v1', { text: '.' })).items[0]?.text;
      return { plan, price, tag: state.params?.tag ?? 'default' };
    `;
    const v2Code = `
      await browser.navigate(${JSON.stringify(`${baseUrl}/pricing`)});
      const plan = (await browser.queryDom('[data-plan-name]', { text: '.' })).items[0]?.text;
      const price = (await browser.queryDom('[data-amount]', { text: '.' })).items[0]?.text;
      return { plan, price, tag: state.params?.tag ?? 'default' };
    `;

    store.save({
      id: 'pricing-check',
      name: 'Acme Pricing Monitor',
      goal: 'Extract Acme Pro plan name and monthly price',
      startUrl: `${baseUrl}/pricing`,
      code: v1Code,
      expectKeys: ['plan', 'price'],
      expectNonEmpty: true,
    });

    // Run 1 (v1 site): 0-token deterministic cache hit, selfHeal never invoked!
    const healSpy1 = vi.fn();
    const run1 = await runBrowserWorkflow({
      workflowId: 'pricing-check',
      store,
      runtime,
      taskKey: 'wf-run-1',
      params: { tag: 'morning' },
      closeSessionOnFinish: true,
      selfHeal: healSpy1,
    });
    expect(run1.ok).toBe(true);
    expect(run1.mode).toBe('cache_hit');
    expect(run1.llmTokensUsed).toBe(0);
    expect(run1.value).toEqual({ plan: 'Pro', price: '$29/mo', tag: 'morning' });
    expect(healSpy1).not.toHaveBeenCalled();

    // Site redesigns to v2 -> cached .price-v1 selector fails validation -> LLM self-heals & saves v2!
    siteLayoutVersion = 2;
    const healSpy2 = vi.fn(async (ctx) => {
      expect(ctx.errorCode).toBe('VALIDATION_FAILED');
      expect(ctx.healPrompt).toContain('pricing-check');
      expect(ctx.healPrompt).toContain('missing required key');
      return {
        summary: 'Repaired pricing-check for v2 markup: Pro $39/mo',
        repairedCode: v2Code,
        value: { plan: 'Pro', price: '$39/mo', tag: 'noon' },
        model: 'test/self-healer',
      };
    });
    const run2 = await runBrowserWorkflow({
      workflowId: 'pricing-check',
      store,
      runtime,
      taskKey: 'wf-run-2',
      params: { tag: 'noon' },
      closeSessionOnFinish: true,
      selfHeal: healSpy2,
    });
    expect(run2.ok).toBe(true);
    expect(run2.mode).toBe('self_healed');
    expect(run2.workflowVersion).toBe(2);
    expect(healSpy2).toHaveBeenCalledTimes(1);

    // Run 3 (next scheduled run on v2 site): back to 0-token deterministic cache hit!
    const healSpy3 = vi.fn();
    const run3 = await runBrowserWorkflow({
      workflowId: 'pricing-check',
      store,
      runtime,
      taskKey: 'wf-run-3',
      params: { tag: 'evening' },
      closeSessionOnFinish: true,
      selfHeal: healSpy3,
    });
    expect(run3.ok).toBe(true);
    expect(run3.mode).toBe('cache_hit');
    expect(run3.llmTokensUsed).toBe(0);
    expect(run3.workflowVersion).toBe(2);
    expect(run3.value).toEqual({ plan: 'Pro', price: '$39/mo', tag: 'evening' });
    expect(healSpy3).not.toHaveBeenCalled();

    const finalStats = store.get('pricing-check')!.stats;
    expect(finalStats.runs).toBe(3);
    expect(finalStats.cacheHits).toBe(2);
    expect(finalStats.heals).toBe(1);
    expect(finalStats.failures).toBe(0);
  }, 30_000);

  it('never invokes LLM self-healing on security (SSRF) or payment takeover blocks', async () => {
    const store = new BrowserWorkflowStore(join(tempDir, 'sec-workflows.json'));
    store.save({
      id: 'ssrf-wf',
      goal: 'Read metadata',
      startUrl: 'http://169.254.169.254/latest/meta-data/',
      code: `await browser.navigate('http://169.254.169.254/latest/meta-data/'); return { ok: true };`,
    });
    store.save({
      id: 'pay-wf',
      goal: 'Checkout',
      startUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
      code: `await browser.navigate('https://checkout.stripe.com/c/pay/cs_test_123'); return { ok: true };`,
    });

    const healSpy = vi.fn();
    const ssrfRes = await runBrowserWorkflow({
      workflowId: 'ssrf-wf',
      store,
      runtime,
      taskKey: 'wf-sec-1',
      closeSessionOnFinish: true,
      selfHeal: healSpy,
    });
    expect(ssrfRes.ok).toBe(false);
    expect(ssrfRes.mode).toBe('blocked');
    expect(ssrfRes.errorCode).toBe('BLOCKED_URL');

    const payRes = await runBrowserWorkflow({
      workflowId: 'pay-wf',
      store,
      runtime,
      taskKey: 'wf-sec-2',
      closeSessionOnFinish: true,
      selfHeal: healSpy,
    });
    expect(payRes.ok).toBe(false);
    expect(payRes.mode).toBe('blocked');
    expect(payRes.errorCode).toBe('POLICY_REQUIRES_USER');

    expect(healSpy).not.toHaveBeenCalled();
  });

  it('integrates browser_workflow into browser_use tool and AutomationActionExecutor', async () => {
    siteLayoutVersion = 2;
    const store = new BrowserWorkflowStore(join(tempDir, 'tool-workflows.json'));
    const tool = createBrowserUseTool({
      getRuntime: () => runtime,
      getTaskId: () => 'tool-wf-task',
      getWorkflowStore: () => store,
    });

    // Save + list + run + delete via browser_use action="workflow".
    const saveRes = await tool.execute('c1', {
      action: 'workflow',
      operation: 'save',
      workflowId: 'tool-pricing',
      name: 'Tool Pricing',
      goal: 'Check v2 price',
      startUrl: `${baseUrl}/pricing`,
      expectKeys: ['price'],
      code: `
        await browser.navigate(${JSON.stringify(`${baseUrl}/pricing`)});
        const price = (await browser.queryDom('[data-amount]', { text: '.' })).items[0]?.text;
        return { price };
      `,
    }, undefined);
    expect((saveRes.details as { ok?: boolean }).ok).toBe(true);

    const listRes = await tool.execute('c2', { action: 'workflow', operation: 'list' }, undefined);
    expect((listRes.content[0] as { text: string }).text).toContain('tool-pricing');

    const runRes = await tool.execute('c3', { action: 'workflow', operation: 'run', workflowId: 'tool-pricing' }, undefined);
    expect((runRes.details as { ok?: boolean; mode?: string }).ok).toBe(true);
    expect((runRes.details as { mode?: string }).mode).toBe('cache_hit');
    expect((runRes.content[0] as { text: string }).text).toContain('$39/mo');

    // AutomationActionSchema accepts kind="browser_workflow".
    const parsedAction = AutomationActionSchema.parse({
      kind: 'browser_workflow',
      workflowId: 'tool-pricing',
      selfHeal: true,
    });
    expect(parsedAction.kind).toBe('browser_workflow');

    // AutomationActionExecutor executes 0-token cache hit without calling agentService.
    const processDirect = vi.fn(async () => 'healed');
    const executor = new AutomationActionExecutor();
    executor.setDeps({
      agentService: { turnDispatcher: { processDirect } },
      executeBrowserWorkflow: async ({ action, run, signal, selfHeal }) => {
        const out = await runBrowserWorkflow({
          workflowId: action.workflowId,
          store,
          runtime,
          taskKey: `auto:${run.id}`,
          closeSessionOnFinish: true,
          signal,
          ...(selfHeal ? { selfHeal: async (ctx) => selfHeal(ctx.healPrompt) } : {}),
        });
        return out.ok
          ? { status: 'succeeded', summary: out.summary, model: 'deterministic:browser-workflow' }
          : { status: 'failed', error: out.errorMessage || out.summary };
      },
    });

    const automation: Automation = {
      id: 'auto-1',
      name: 'Daily Pricing',
      enabled: true,
      trigger: { kind: 'manual' },
      action: parsedAction,
      conversationMode: 'new_session',
      delivery: { notificationPolicy: 'none', destinations: [] },
      state: {},
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
    const run: AutomationRun = {
      id: 'run-1',
      automationId: 'auto-1',
      automationName: 'Daily Pricing',
      status: 'running',
      triggerSnapshot: automation.trigger,
      actionSnapshot: automation.action,
      manual: true,
      createdAtMs: Date.now(),
    };

    const autoResult = await executor.execute(automation, run, new AbortController().signal);
    expect(autoResult.status).toBe('succeeded');
    expect(autoResult.model).toBe('deterministic:browser-workflow');
    expect(autoResult.summary).toContain('$39/mo');
    expect(processDirect).not.toHaveBeenCalled();

    const delRes = await tool.execute('c4', { action: 'workflow', operation: 'delete', workflowId: 'tool-pricing' }, undefined);
    expect((delRes.details as { ok?: boolean }).ok).toBe(true);
  }, 30_000);
});

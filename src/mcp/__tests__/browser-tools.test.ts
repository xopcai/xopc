import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';
import { afterEach, describe, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import {
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
  setActiveExternalMcpGatewayPort,
} from '../../agent/external/mcp-bridge.js';
import { setSessionInteractionPolicy } from '../../agent/session/interaction-policy.js';
import type { BrowserDriver, BrowserPrimitiveInput } from '../../browser/drivers/browser-driver.js';
import { BrowserRuntime } from '../../browser/runtime/browser-runtime.js';
import { BrowserWorkflowStore } from '../../browser/workflow/index.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema, type Config } from '../../config/schema.js';
import { ProjectStore } from '../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { mcpBrowserTools, registerBrowserTools } from '../browser-tools.js';
import { authenticateMcpConnection } from '../connection-grants.js';
import { resolveMcpToolsetCapabilities } from '../product-tools.js';

const tempDirs: string[] = [];
const originalStateDir = process.env.XOPC_STATE_DIR;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeDriver(): BrowserDriver & { sessionsSeen: string[]; actions: string[] } {
  let rev = 1;
  let url = 'https://docs.example.test/home';
  const sessionsSeen: string[] = [];
  const actions: string[] = [];

  const obs = (sessionId: string): BrowserObservation => ({
    sessionId,
    tabId: 'tab-1',
    revision: rev,
    documentId: 'doc-1',
    url,
    title: 'Docs Home',
    nodes: [
      { ref: 'xopc-e1', role: 'textbox', name: 'Search', states: [] },
      { ref: 'xopc-e2', role: 'button', name: 'Find', states: [] },
    ],
    textExcerpt: 'Welcome to Docs Home',
    changes: { added: [], changed: [], removed: [] },
  });

  return {
    kind: 'playwright',
    sessionsSeen,
    actions,
    async connect() {},
    async disconnect() {},
    async createSession(sessionId) { sessionsSeen.push(sessionId); },
    async closeSession() {},
    async navigate(sessionId, input) {
      actions.push(`navigate:${input.url}`);
      url = input.url;
      rev += 1;
      return { ok: true, receipt: { action: 'navigate', risk: 'read', durationMs: 2, verified: true, observation: obs(sessionId) } };
    },
    async observe(sessionId) {
      actions.push('observe');
      rev += 1;
      return obs(sessionId);
    },
    async perform(sessionId, input: BrowserPrimitiveInput): Promise<BrowserControlResult> {
      actions.push(input.action);
      if (input.action === 'query_dom') {
        return {
          ok: true,
          receipt: {
            action: 'query_dom',
            risk: 'read',
            durationMs: 1,
            verified: true,
            domQuery: {
              sessionId,
              tabId: 'tab-1',
              revision: rev,
              url,
              title: 'Docs Home',
              selector: input.selector,
              totalMatched: 1,
              returnedCount: 1,
              items: [{ text: 'API Guide' }],
            },
          },
        };
      }
      if (input.action === 'network') {
        return {
          ok: true,
          receipt: {
            action: 'network',
            risk: 'read',
            durationMs: 1,
            verified: true,
            network: {
              sessionId,
              tabId: 'tab-1',
              revision: rev,
              url,
              title: 'Docs Home',
              totalBuffered: 1,
              returnedCount: 1,
              entries: [{ url: 'https://docs.example.test/api/v1/items', method: 'GET', status: 200, timestamp: 1, bodyJson: { count: 42 } }],
            },
          },
        };
      }
      rev += 1;
      return { ok: true, receipt: { action: input.action, risk: 'draft', durationMs: 2, verified: true, observation: obs(sessionId) } };
    },
    async tabs() {
      actions.push('tabs');
      return { ok: true, receipt: { action: 'tabs', risk: 'read', durationMs: 1, verified: true, tabs: [{ id: 'tab-1', url, title: 'Docs Home', active: true }] } };
    },
  };
}

afterEach(() => {
  setActiveExternalMcpGatewayPort(undefined);
  revokeAllExternalSessionMcpGrants();
  closeXopcDatabase();
  if (originalStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = originalStateDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('xopc.browser.* MCP capabilities for external agents', () => {
  it('supports xopc.browser.read, xopc.browser.act (including run_script & SSRF/payment guards), and xopc.browser.workflow', async () => {
    const dir = makeTempDir('xopc-mcp-browser-');
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    const cfg: Config = ConfigSchema.parse({});
    const driver = makeFakeDriver();
    const runtime = new BrowserRuntime({
      getConfig: () => cfg.browser,
      createDriver: async () => driver,
    });
    const store = new BrowserWorkflowStore(join(dir, 'workflows.json'));

    const dispatcher = new CapabilityDispatcher();
    registerBrowserTools(dispatcher, {
      getConfig: () => cfg,
      getBrowserRuntime: () => runtime,
      getWorkflowStore: () => store,
    });
    for (const [id, spec] of Object.entries(mcpBrowserTools)) {
      dispatcher.exposeToMcp(id, spec);
    }

    const readCtx = {
      principalId: 'mcp:conn-1',
      conversationId: 'conv-ext-1',
      actor: { kind: 'integration' as const, id: 'mcp:conn-1' },
      surface: 'mcp' as const,
      scopes: ['workspace.read' as const, 'workspace.write' as const],
      authorize: () => true,
    };

    const expectWrite = (id: string, idempotencyKey: string) => {
      const desc = dispatcher.describe(id, readCtx);
      return { majorVersion: desc.majorVersion, descriptorDigest: desc.descriptorDigest, idempotencyKey };
    };

    // 1. xopc.browser.read: navigate + query_dom + network without idempotencyKey
    const nav = await dispatcher.call('xopc.browser.read', {
      action: 'navigate',
      url: 'https://docs.example.test/guide',
    }, readCtx) as { ok: boolean; revision?: number; url?: string; text: string };
    expect(nav.ok).toBe(true);
    expect(nav.url).toBe('https://docs.example.test/guide');
    expect(nav.text).toContain('<untrusted_page_observation>');

    const qdom = await dispatcher.call('xopc.browser.read', {
      action: 'query_dom',
      selector: '.card',
    }, readCtx) as { ok: boolean; text: string };
    expect(qdom.ok).toBe(true);
    expect(qdom.text).toContain('API Guide');

    const net = await dispatcher.call('xopc.browser.read', {
      action: 'network',
      urlIncludes: '/api/v1',
    }, readCtx) as { ok: boolean; text: string };
    expect(net.ok).toBe(true);
    expect(net.text).toContain('"count": 42');

    // Read capability schema strictly rejects mutating tab operations
    await expect(dispatcher.call('xopc.browser.read', {
      action: 'tabs',
      operation: 'close',
      tabId: 'tab-1',
    }, readCtx)).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    // 2. xopc.browser.act: run_script + SSRF/payment policy enforcement
    const scriptRes = await dispatcher.call('xopc.browser.act', {
      action: 'run_script',
      code: `
        const n = await browser.network('/api/v1');
        return { total: n.entries[0]?.bodyJson?.count };
      `,
    }, readCtx, expectWrite('xopc.browser.act', 'k-script-1')) as { ok: boolean; data?: { scriptResult?: { value?: unknown } } };
    expect(scriptRes.ok).toBe(true);
    expect(scriptRes.data?.scriptResult?.value).toEqual({ total: 42 });

    // SSRF IMDS blocked cleanly
    const ssrf = await dispatcher.call('xopc.browser.act', {
      action: 'navigate',
      url: 'http://169.254.169.254/latest/meta-data/',
    }, readCtx, expectWrite('xopc.browser.act', 'k-ssrf-1')) as { ok: boolean; errorCode?: string };
    expect(ssrf.ok).toBe(false);
    expect(ssrf.errorCode).toBe('BLOCKED_URL');

    // Stripe checkout signals needsUser=true for human takeover
    const payment = await dispatcher.call('xopc.browser.act', {
      action: 'navigate',
      url: 'https://checkout.stripe.com/c/pay/cs_test_123',
    }, readCtx, expectWrite('xopc.browser.act', 'k-pay-1')) as { ok: boolean; errorCode?: string; needsUser?: boolean };
    expect(payment.ok).toBe(false);
    expect(payment.errorCode).toBe('POLICY_REQUIRES_USER');
    expect(payment.needsUser).toBe(true);

    // 3. xopc.browser.workflow: save -> list -> deterministic replay -> delete
    const saved = await dispatcher.call('xopc.browser.workflow', {
      operation: 'save',
      workflowId: 'docs-count',
      goal: 'Fetch item count from network buffer',
      startUrl: 'https://docs.example.test/guide',
      code: `const n = await browser.network('/api/v1'); return { count: n.entries[0]?.bodyJson?.count };`,
      expectKeys: ['count'],
    }, readCtx, expectWrite('xopc.browser.workflow', 'k-wf-save')) as { ok: boolean };
    expect(saved.ok).toBe(true);

    const replayed = await dispatcher.call('xopc.browser.workflow', {
      operation: 'run',
      workflowId: 'docs-count',
    }, readCtx, expectWrite('xopc.browser.workflow', 'k-wf-run')) as { ok: boolean; data?: { mode?: string; value?: unknown } };
    expect(replayed.ok).toBe(true);
    expect(replayed.data?.mode).toBe('cache_hit');
    expect(replayed.data?.value).toEqual({ count: 42 });

    // Conversation-scoped taskKey bound browser session directly to conv-ext-1
    expect(runtime.getSessionId('conv-ext-1')).toBeTruthy();

    await runtime.shutdown();
  });

  it('auto-mounts browser capabilities in ExternalMcpBridge respecting contextAccess, plan mode, browser.enabled, and agent tool deny policy', () => {
    const root = makeTempDir('xopc-mcp-ext-browser-');
    process.env.XOPC_STATE_DIR = root;
    openXopcDatabase({ path: join(root, 'xopc.db') });

    const cfg = ConfigSchema.parse({});
    const project = new ProjectStore().create({ name: 'Atlas', workspaceRoot: root });
    const conv = createConversation({ agentId: 'claude-ext', projectId: project.id, sourceChannel: 'webchat' }, root);
    const convDenied = createConversation({ agentId: 'claude-no-browser', projectId: project.id, sourceChannel: 'webchat' }, root);

    seedTestAgentCatalog({
      defaults: { models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} }, skills: { mode: 'all-enabled', exclude: [] }, tools: {}, runtime: {} },
      agents: [
        { id: 'claude-ext', enabled: true, execution: { kind: 'claude', contextAccess: 'read_write' }, profile: { name: 'Claude' } },
        { id: 'claude-no-browser', enabled: true, execution: { kind: 'claude', contextAccess: 'read_write' }, tools: { browser_use: { mode: 'deny' } }, profile: { name: 'Claude No Browser' } },
      ],
    });

    // MCP toolset preset includes browser capabilities cleanly
    expect(resolveMcpToolsetCapabilities('browser')).toEqual(['xopc.browser.read', 'xopc.browser.act', 'xopc.browser.workflow']);
    expect(resolveMcpToolsetCapabilities('browser', false)).toEqual(['xopc.browser.read']);

    // read_only external agent gets xopc.browser.read ONLY
    const ro = resolveExternalTurnMcpContext({
      workspaceDir: root,
      agentId: 'claude-ext',
      conversationId: conv.key,
      projectId: project.id,
      contextAccess: 'read_only',
      gatewayPort: 18790,
      cfg,
    });
    const roToken = ro.servers.find((s) => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const roGrant = authenticateMcpConnection(roToken!);
    expect(roGrant?.capabilityIds).toContain('xopc.browser.read');
    expect(roGrant?.capabilityIds).not.toContain('xopc.browser.act');
    expect(roGrant?.capabilityIds).not.toContain('xopc.browser.workflow');

    // read_write external agent gets all 3 browser capabilities
    const rw = resolveExternalTurnMcpContext({
      workspaceDir: root,
      agentId: 'claude-ext',
      conversationId: conv.key,
      projectId: project.id,
      contextAccess: 'read_write',
      gatewayPort: 18790,
      cfg,
    });
    const rwToken = rw.servers.find((s) => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const rwGrant = authenticateMcpConnection(rwToken!);
    expect(rwGrant?.capabilityIds).toContain('xopc.browser.read');
    expect(rwGrant?.capabilityIds).toContain('xopc.browser.act');
    expect(rwGrant?.capabilityIds).toContain('xopc.browser.workflow');

    // plan mode downgrades to read-only browser capability
    setSessionInteractionPolicy(conv.key, { mode: 'plan', access: 'configured' });
    const plan = resolveExternalTurnMcpContext({
      workspaceDir: root,
      agentId: 'claude-ext',
      conversationId: conv.key,
      projectId: project.id,
      contextAccess: 'read_write',
      gatewayPort: 18790,
      cfg,
    });
    const planToken = plan.servers.find((s) => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const planGrant = authenticateMcpConnection(planToken!);
    expect(planGrant?.capabilityIds).toContain('xopc.browser.read');
    expect(planGrant?.capabilityIds).not.toContain('xopc.browser.act');

    // Agent with tools.browser_use.mode="deny" gets ZERO browser capabilities
    const denied = resolveExternalTurnMcpContext({
      workspaceDir: root,
      agentId: 'claude-no-browser',
      conversationId: convDenied.key,
      projectId: project.id,
      contextAccess: 'read_write',
      gatewayPort: 18790,
      cfg,
    });
    const deniedToken = denied.servers.find((s) => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const deniedGrant = authenticateMcpConnection(deniedToken!);
    expect(deniedGrant?.capabilityIds).not.toContain('xopc.browser.read');
    expect(deniedGrant?.capabilityIds).not.toContain('xopc.browser.act');

    // Global browser.enabled=false also removes all browser capabilities
    const disabledCfg = ConfigSchema.parse({ browser: { enabled: false } });
    const disabled = resolveExternalTurnMcpContext({
      workspaceDir: root,
      agentId: 'claude-ext',
      conversationId: conv.key,
      projectId: project.id,
      contextAccess: 'read_only',
      gatewayPort: 18790,
      cfg: disabledCfg,
    });
    const disabledToken = disabled.servers.find((s) => s.name === 'xopc' && s.transport === 'stdio')?.env?.XOPC_MCP_TOKEN;
    const disabledGrant = authenticateMcpConnection(disabledToken!);
    expect(disabledGrant?.capabilityIds).not.toContain('xopc.browser.read');
  });
});

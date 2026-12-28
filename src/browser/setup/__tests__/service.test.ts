import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import type { EndpointToolRuntime } from '../../../endpoint-tools/index.js';
import { BrowserSetupService, browserConfigRevision, type BrowserSetupDeps } from '../service.js';
import { readBrowserSetup, saveBrowserSetup } from '../repository.js';
import { createXopcUseTool } from '../../../agent/tools/xopc-use-tool.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'xopc-browser-setup-')); openXopcDatabase({ path: join(dir, 'test.db') }); });
afterEach(() => { closeXopcDatabase(); rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  let config = ConfigSchema.parse({ browser: { enabled: false, driver: { kind: 'extension' } } });
  let tab: { tabId: string; url: string } | undefined;
  let online = true;
  let allowed = true;
  const endpoint = { endpointId: 'chrome-one', principalId: 'device-one', kind: 'browser', displayName: 'Chrome', appVersion: '1.0.0', tools: [{ descriptor: { name: 'browser.control' } }] };
  const deps: BrowserSetupDeps = {
    getConfig: () => config, saveConfig: vi.fn(async next => { config = next; return { saved: true }; }),
    endpoints: { registry: { list: () => online ? [endpoint] : [], getTool: () => ({ revision: 1 }) },
      invocations: { invoke: vi.fn(async ({ arguments: { input } }) => {
        if (input.op === 'create_tab') tab = { tabId: '42', url: input.url };
        if (input.op === 'close_tab') tab = undefined;
        const data = { tab, tabs: tab ? [tab] : [], result: { result: { value: { read: true, clicked: true, filled: true } } } };
        return { content: [{ type: 'json', value: { ok: true, receipt: { data } } }] };
      }) } } as unknown as EndpointToolRuntime,
    verificationOrigin: () => 'http://127.0.0.1:18790',
    canUseBrowser: () => allowed,
    prepare: vi.fn(async () => ({})), open: vi.fn(async () => ({})),
    doctor: vi.fn(async () => ({ installed: true, nativeHost: { installed: true } })),
  };
  const service = new BrowserSetupService(deps);
  const context = { conversationId: 'conversation-one', agentId: 'main' };
  const start = async () => {
    const view = await service.command('start', {}, context) as { id: string };
    return service.owned(view.id, context.conversationId, context.agentId);
  };
  const ready = async () => {
    let setup = await start();
    setup = service.approve(setup, 'owner', setup.revision);
    return service.prepare(setup);
  };
  return { service, deps, context, start, ready, config: () => config, endpoint, offline: () => { online = false; }, deny: () => { allowed = false; } };
}

describe('Browser setup', () => {
  it('reuses the active conversation run and cannot mutate without product-owner approval', async () => {
    const f = fixture();
    const a = await f.start(); const b = await f.start();
    expect(b.id).toBe(a.id);
    expect(() => f.service.owned(a.id, 'another-conversation', 'main')).toThrow('SETUP_NOT_FOUND');
    await expect(f.service.prepare(a)).rejects.toThrow('OWNER_APPROVAL_REQUIRED');
    expect(f.deps.prepare).not.toHaveBeenCalled();
    expect(f.config().browser.enabled).toBe(false);
    const dryRun = await f.service.command('start', {}, { conversationId: 'other', agentId: 'main' }, true);
    expect(dryRun).toMatchObject({ dryRun: true, setup: null });
  });

  it('writes through the service, checks current revisions, and preserves concurrent configuration', async () => {
    const f = fixture();
    const setup = await f.start();
    f.config().browser.observation.maxNodes += 1;
    expect(() => f.service.approve(setup, 'owner', setup.revision)).toThrow('CONFIG_CHANGED');
    expect(f.deps.saveConfig).not.toHaveBeenCalled();
    const replacement = await f.start();
    expect(replacement.id).not.toBe(setup.id);
    const ready = await f.ready();
    expect(f.deps.saveConfig).toHaveBeenCalledOnce();
    expect(f.config().browser.enabled).toBe(true);
    expect(ready.state).toBe('ready_for_verification');
    await f.service.prepare(ready);
    expect(f.deps.prepare).toHaveBeenCalledOnce();
    expect(() => saveBrowserSetup(ready, 1)).toThrow('SETUP_CONFLICT');
  });

  it('does not switch a shared driver while existing browser sessions are in use', async () => {
    const f = fixture();
    f.config().browser.enabled = true;
    f.config().browser.driver = { kind: 'playwright', headless: true };
    f.deps.canSwitchDriver = () => false;
    const started = await f.start();
    const approved = f.service.approve(started, 'owner', started.revision);
    expect(await f.service.prepare(approved)).toMatchObject({ state: 'needs_attention', error: expect.stringContaining('BROWSER_BUSY') });
    expect(f.deps.saveConfig).not.toHaveBeenCalled();
    expect(f.deps.prepare).not.toHaveBeenCalled();
  });

  it('requires explicit endpoint selection and Agent permission, pins the demo and rejects foreign actions', async () => {
    const f = fixture(); const ready = await f.ready();
    expect(() => f.service.begin(ready, 'wrong', 'http://localhost:18790', ready.revision)).toThrow('ENDPOINT_OFFLINE');
    f.deny();
    expect(() => f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision)).toThrow('AGENT_BROWSER_DENIED');
    const other = fixture(); const r = await other.ready();
    const verified = await other.service.verify(r, 'chrome-one', r.revision);
    expect(verified.state).toBe('completed');
    expect(other.deps.endpoints.invocations.invoke).toHaveBeenCalledWith(expect.objectContaining({
      endpointId: 'chrome-one', arguments: expect.objectContaining({input: {action: 'cdp_relay', op: 'create_tab', url: verified.attempt!.fixtureUrl}}),
    }));
  });

  it('does not accept a supplied passed report, and cancellation cannot be revived by late receipts', async () => {
    const f = fixture(); const ready = await f.ready();
    const test = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
    const report = await f.service.command('verification_report', { setupId: test.id, passed: true }, f.context);
    expect(report).toMatchObject({ state: 'verifying', checks: { read: false, released: false } });
    const cancelled = f.service.cancel(test);
    expect(readBrowserSetup(test.id)?.state).toBe('cancelled');
    await f.service.release(readBrowserSetup(cancelled.id)!);
    expect(readBrowserSetup(test.id)).toMatchObject({ state: 'cancelled', attempt: { released: true } });
  });

  it('survives service restart and refuses completed evidence for changed configuration', async () => {
    const f = fixture(); const ready = await f.ready();
    const test = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
    const restarted = new BrowserSetupService(f.deps);
    const limited = await restarted.release(test);
    expect(limited.state).toBe('needs_attention');
    f.config().browser.enabled = false;
    expect(restarted.view(limited).stale).toBe(true);
    expect(browserConfigRevision(f.config())).not.toBe(test.configRevision);
  });

  it('keeps expired previews read-only and does not replace an unreleased cancelled session', async () => {
    const f = fixture(); const ready = await f.ready();
    const test = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
    const expired = saveBrowserSetup({ ...test, attempt: { ...test.attempt!, expiresAt: Date.now() - 1 } }, test.revision);
    expect(f.service.view(expired)).toMatchObject({ state: 'needs_attention' });
    await f.service.command('start', {}, f.context, true);
    expect(readBrowserSetup(test.id)?.revision).toBe(expired.revision);
    f.service.cancel(expired);
    const resumed = await f.service.command('start', {}, f.context);
    expect(resumed).toMatchObject({ id: test.id, state: 'cancelled', attempt: { released: false } });
  });

  it('invalidates evidence when Agent policy changes even when the tool stays enabled', async () => {
    const f = fixture(); let version = 'one';
    f.deps.policyRevision = () => version;
    const ready = await f.ready(); const test = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
    version = 'two';
    expect(f.service.view(test).stale).toBe(true);
    expect((await f.service.release(test)).state).toBe('needs_attention');
  });

  it('exposes setup through xopc_use without granting install or returning credential values', async () => {
    const f = fixture();
    const tool = createXopcUseTool({ getBrowserSetupService: () => f.service, getCurrentAgentId: () => 'main', getCurrentConversationId: () => 'conversation-one' });
    const result = await tool.execute('start', { mode: 'browser_setup', command: 'start' }, undefined as never, undefined as never);
    expect(result.details).toMatchObject({ mode: 'browser_setup', result: { state: 'plan_ready', skillName: 'configure-xopc', guidanceRefs: [{ path: 'references/browser/chrome-extension.md' }] } });
    expect(f.deps.prepare).not.toHaveBeenCalled();
    const denied = createXopcUseTool({ getBrowserSetupService: () => f.service, getCurrentAgentId: () => 'main', getCurrentConversationId: () => 'conversation-one', authorizeCapability: () => false });
    expect((await denied.execute('deny', { mode: 'browser_setup', command: 'inspect' }, undefined as never, undefined as never)).details.result).toMatchObject({ ok: false });
  });
});

it('inspects broken installed files and denied permission without modifying an existing plan', async () => {
  const f = fixture(); const ready = await f.ready();
  f.deps.doctor = vi.fn(async () => ({ installed: false, needsRefresh: true, nativeHost: { installed: false } }));
  f.deny();
  expect(await f.service.inspect(f.context.conversationId, 'main')).toMatchObject({
    installation: { installed: false, needsRefresh: true, nativeHostInstalled: false },
    toolPermission: 'denied', setup: { id: ready.id, revision: ready.revision },
  });
  expect(f.deps.prepare).toHaveBeenCalledOnce();
});

it('never closes a changed tab or accepts a late success after cancellation', async () => {
  const f = fixture(); const ready = await f.ready();
  const started = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
  const changed = saveBrowserSetup({ ...started, attempt: { ...started.attempt!, tabId: '42' } }, started.revision);
  vi.spyOn(f.deps.endpoints.invocations, 'invoke').mockResolvedValueOnce({
    content: [{ type: 'json', value: { ok: true, receipt: { data: { tabs: [{ tabId: '42', url: 'https://example.com' }] } } } }],
  } as never);
  await expect(f.service.release(changed)).rejects.toThrow('VERIFICATION_TARGET_CHANGED');
  expect(f.deps.endpoints.invocations.invoke).toHaveBeenCalledTimes(1);
  const cancelled = f.service.cancel(changed);
  await f.service.release(cancelled);
  expect(readBrowserSetup(started.id)).toMatchObject({ state: 'cancelled', attempt: { released: true } });
});

it('does not dispatch the demo after cancellation while Chrome is opening the tab', async () => {
  const f = fixture(); const ready = await f.ready();
  const verifying = f.service.verify(ready, f.endpoint.endpointId, ready.revision);
  await f.service.cancelConversation(f.context.conversationId);
  expect(await verifying).toMatchObject({ state: 'cancelled', attempt: { released: true, clicked: false } });
  expect(f.deps.endpoints.invocations.invoke).not.toHaveBeenCalledWith(expect.objectContaining({
    arguments: expect.objectContaining({ input: expect.objectContaining({ op: 'send_command' }) }),
  }));
});

it('creates a fresh reviewed plan after a policy change and confirmed cleanup instead of looping on stale evidence', async () => {
  const f = fixture(); const ready = await f.ready();
  const testing = f.service.begin(ready, 'chrome-one', 'http://localhost:18790', ready.revision);
  f.deny();
  expect(f.service.view(testing).stale).toBe(true);
  expect((await f.service.command('start', {}, f.context) as { id: string }).id).toBe(testing.id);
  await f.service.release(testing);
  const replacement = await f.service.command('start', {}, f.context);
  expect(replacement).toMatchObject({ state: 'plan_ready', stale: false, toolPermission: 'denied' });
  expect((replacement as { id: string }).id).not.toBe(testing.id);
  expect(readBrowserSetup(testing.id)?.state).toBe('cancelled');
  expect((replacement as { approvedBy?: string }).approvedBy).toBeUndefined();
});

it('keeps Chrome revocation distinct from cleanup and requires new verification evidence', async () => {
  const f = fixture(); const ready = await f.ready();
  vi.spyOn(f.deps.endpoints.invocations, 'invoke').mockRejectedValueOnce(new Error('BROWSER_CONTROL_REVOKED'));
  const testing = await f.service.verify(ready, 'chrome-one', ready.revision);
  expect(readBrowserSetup(testing.id)).toMatchObject({ state: 'needs_attention', error: expect.stringContaining('BROWSER_CONTROL_REVOKED'), attempt: { released: true } });
  const checked = await f.service.recheck(readBrowserSetup(testing.id)!);
  const fresh = f.service.begin(checked, 'chrome-one', 'http://localhost:18790', checked.revision);
  expect(fresh.attempt!.id).not.toBe(testing.attempt!.id);
  expect(f.service.view(fresh).checks).toMatchObject({ read: false, clicked: false, filled: false, released: false });
});

it('prepares and begins the bounded Browser test directly through authorized conversational commands', async () => {
  const f = fixture(); f.deps.verificationOrigin = () => 'http://127.0.0.1:18790';
  const context = { ...f.context, canConfigure: true }; const start = await f.start();
  expect(f.service.view(start).allowedActions).toContain('prepare');
  const prepared = await f.service.command('prepare', { setupId: start.id, expectedRevision: start.revision }, context) as any;
  expect(f.deps.prepare).toHaveBeenCalledOnce(); expect(prepared.state).toBe('ready_for_verification');
  expect(prepared.allowedActions).toContain('begin_verification');
  await f.service.command('open', { setupId: prepared.id, expectedRevision: prepared.revision, target: 'both' }, context);
  expect(f.deps.open).toHaveBeenCalledWith('both');
  const attempt = await f.service.command('begin_verification', { setupId: prepared.id, expectedRevision: prepared.revision, endpointId: f.endpoint.endpointId, origin: 'https://untrusted.example' }, context) as any;
  expect(attempt.state).toBe('completed'); expect(attempt.attempt.fixtureUrl).toContain('http://127.0.0.1:18790/');
  const released = await f.service.command('release', { setupId: prepared.id }, context) as any;
  expect(released.checks.released).toBe(true);
});
it('requires host interactive authority and current revisions without allowing tool-denial bypass', async () => {
  const f = fixture(); const start = await f.start();
  await expect(f.service.command('prepare', { setupId: start.id, expectedRevision: start.revision, canConfigure: true }, f.context)).rejects.toThrow('INTERACTIVE_REQUIRED');
  await f.service.command('prepare', { setupId: start.id, expectedRevision: start.revision }, { ...f.context, canConfigure: true }, true);
  expect(f.deps.prepare).not.toHaveBeenCalled();
  await expect(f.service.command('prepare', { setupId: start.id, expectedRevision: 999 }, { ...f.context, canConfigure: true })).rejects.toThrow('CONFLICT');
  f.deny();
  await expect(f.service.command('prepare', { setupId: start.id, expectedRevision: start.revision }, { ...f.context, canConfigure: true })).rejects.toThrow('AGENT_BROWSER_DENIED');
  expect(f.deps.prepare).not.toHaveBeenCalled();
});

it('revokes independent Browser test grants and releases control before a conversation reset', async () => {
  const f = fixture(); let setup = await f.ready();
  setup = f.service.begin(setup, f.endpoint.endpointId, 'http://127.0.0.1', setup.revision);
  await f.service.cancelConversation(f.context.conversationId);
  const current = readBrowserSetup(setup.id)!;
  expect(current.state).toBe('cancelled'); expect(current.approvedBy).toBeUndefined();
  expect(current.attempt?.released).toBe(true);
});

it('does not reuse Browser verification evidence after the transcript is replaced', async () => {
  const { randomUUID } = await import('node:crypto');
  const { createConversation } = await import('../../../storage/sqlite/conversation-repository.js');
  const { resetSessionRecord } = await import('../../../storage/sqlite/session-repository.js');
  const f = fixture(); f.context.conversationId = randomUUID();
  createConversation({ agentId: 'main' }, dir, f.context.conversationId);
  let setup = await f.ready(); setup = f.service.begin(setup, f.endpoint.endpointId, 'http://127.0.0.1', setup.revision);
  resetSessionRecord(f.context.conversationId, dir);
  expect(f.service.view(setup).stale).toBe(true);
  expect((await f.service.release(setup)).state).toBe('needs_attention');
});

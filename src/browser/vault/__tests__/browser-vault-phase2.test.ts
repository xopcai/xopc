import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserObservation } from '@xopcai/browser-control-contract';

import { ConfigSchema } from '../../../config/schema.js';
import { createBrowserUseTool } from '../../../agent/tools/browser/tool/browser-use-tool.js';
import type { BrowserDriver, ManagedBrowserLiveHandle } from '../../drivers/browser-driver.js';
import { BrowserRuntime } from '../../runtime/browser-runtime.js';
import { BrowserVaultService } from '../browser-vault.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createLoginFixture(initialUrl = 'https://kyfw.12306.cn/otn/resources/login.html') {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-vault-phase2-'));
  tempDirs.push(dir);
  const vault = new BrowserVaultService({ credentialsDir: dir });
  let currentUrl = initialUrl;
  let revision = 0;

  const makeObservation = (sessionId: string): BrowserObservation => ({
    sessionId,
    tabId: 'tab-1',
    documentId: 'doc-login',
    revision: ++revision,
    url: currentUrl,
    title: '中国铁路12306网站',
    nodes: [
      { ref: 'xopc-e1', role: 'textbox', name: '用户名/邮箱/手机号', states: [] },
      { ref: 'xopc-e2', role: 'textbox', name: '密码', states: ['sensitive'] },
      { ref: 'xopc-e3', role: 'button', name: '立即登录', states: ['submit'] },
    ],
    changes: { added: [], changed: [], removed: [] },
    textExcerpt: '账号登录 扫码登录 立即登录',
  });

  const fillCredentials = vi.fn(async () => ({ filledUsername: true, filledPassword: true }));
  const invalidateRefs = vi.fn();
  const emitted: Array<{ type: string; payload: unknown }> = [];
  let approvalDecision: 'approved' | 'waiting' | 'denied' = 'waiting';
  const requestActionApproval = vi.fn(async () => approvalDecision);

  let sessionIdRef = '';
  const liveHandle: ManagedBrowserLiveHandle = {
    get sessionId() { return sessionIdRef; },
    getViewport: () => ({ width: 1280, height: 720, version: 1 }),
    getUrl: () => currentUrl,
    getTitle: async () => '中国铁路12306网站',
    startScreencast: async () => async () => {},
    dispatchInput: async () => {},
    fillCredentials,
    invalidateRefs,
  };

  const driver: BrowserDriver = {
    kind: 'playwright',
    connect: async () => {},
    disconnect: async () => {},
    createSession: async (sessionId) => { sessionIdRef = sessionId; },
    closeSession: async () => {},
    getLiveHandle: (sessionId) => (sessionId === sessionIdRef ? liveHandle : undefined),
    observe: async (sessionId) => makeObservation(sessionId),
    navigate: async (sessionId, input) => {
      currentUrl = input.url;
      return {
        ok: true,
        receipt: { action: 'navigate', risk: 'read', durationMs: 5, verified: true, observation: makeObservation(sessionId) },
      };
    },
    perform: async (sessionId, input) => ({
      ok: true,
      receipt: { action: input.action, risk: 'draft', durationMs: 5, verified: true, observation: makeObservation(sessionId) },
    }),
    tabs: async () => ({ ok: true, receipt: { action: 'tabs', risk: 'read', durationMs: 1, verified: true, tabs: [] } }),
  };

  const runtime = new BrowserRuntime({
    getConfig: () => ConfigSchema.parse({ browser: { enabled: true } }).browser,
    createDriver: async () => driver,
    requestActionApproval,
    emit: (type, payload) => { emitted.push({ type, payload }); },
  });

  const tool = createBrowserUseTool({
    getRuntime: () => runtime,
    getTaskId: () => 'conv-vault-p2',
    getVault: () => vault,
  });

  return {
    vault,
    runtime,
    tool,
    fillCredentials,
    invalidateRefs,
    requestActionApproval,
    emitted,
    setUrl: (next: string) => { currentUrl = next; },
    setApprovalDecision: (next: 'approved' | 'waiting' | 'denied') => { approvalDecision = next; },
  };
}

describe('Browser Vault Phase 2 — Agent-blind autofill & Sentinel approval', () => {
  it('stops when the saved account or policy changes during approval', async () => {
    const f = createLoginFixture();
    const origin = 'https://kyfw.12306.cn';
    const entry = f.vault.create({ origin, username: 'first', password: 'sample', policy: 'ask' });
    await f.tool.execute('nav', { action: 'navigate', url: origin + '/login' });
    f.requestActionApproval.mockImplementationOnce(async () => {
      f.vault.update(entry.id, { username: 'second', policy: 'manual_only' });
      return 'approved' as const;
    });
    const result = await f.tool.execute('fill', { action: 'fill_credential', credentialId: entry.id });
    expect(result.details).toMatchObject({ ok: false, error: { code: 'STALE_OBSERVATION' } });
    expect(f.fillCredentials).not.toHaveBeenCalled();
  });

  it('surfaces redacted Vault handles on login pages and enforces manual_only / ask / auto policies with zero password leakage', async () => {
    const f = createLoginFixture();
    const secret = 'UltraSecret12306Pass!';
    const askEntry = f.vault.create({
      origin: 'https://kyfw.12306.cn',
      label: '12306 主账号',
      username: '13812348888',
      password: secret,
      policy: 'ask',
    });
    const manualEntry = f.vault.create({
      origin: 'https://kyfw.12306.cn',
      label: '12306 仅人工账号',
      username: '13900001111',
      password: 'ManualOnlyPassword!',
      policy: 'manual_only',
    });
    const autoEntry = f.vault.create({
      origin: 'https://kyfw.12306.cn',
      label: '12306 自动填充账号',
      username: '13799998888',
      password: 'AutoFillSecretPassword!',
      policy: 'auto',
    });

    // 1. Navigate to login page -> observation exposes safe Vault handles only (never passwords).
    const navRes = await f.tool.execute('tc-nav', {
      action: 'navigate',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
    });
    const navText = navRes.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    expect(navText).toContain('Saved Vault logins for https://kyfw.12306.cn');
    expect(navText).toContain(askEntry.id);
    expect(navText).toContain('138****8888');
    expect(navText).toContain('action="fill_credential"');
    expect(navText).not.toContain(secret);
    expect(navText).not.toContain('ManualOnlyPassword!');
    expect(navText).not.toContain('AutoFillSecretPassword!');

    // 2. manual_only entry is refused with POLICY_REQUIRES_USER and never injects.
    const manualRes = await f.tool.execute('tc-manual', {
      action: 'fill_credential',
      credentialId: manualEntry.id,
    });
    expect(manualRes.details).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(f.fillCredentials).not.toHaveBeenCalled();

    // 3. ask entry triggers Sentinel approval: waiting -> denied -> approved.
    f.setApprovalDecision('waiting');
    const waitingRes = await f.tool.execute('tc-ask-wait', {
      action: 'fill_credential',
      credentialId: askEntry.id,
    });
    expect(waitingRes.details).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(f.requestActionApproval).toHaveBeenCalledWith(
      'conv-vault-p2',
      expect.objectContaining({ url: 'https://kyfw.12306.cn/otn/resources/login.html' }),
      expect.objectContaining({
        operation: 'Fill saved login',
        destination: 'https://kyfw.12306.cn',
        fingerprint: `${askEntry.id}:${askEntry.updatedAt}`,
      }),
    );
    expect(f.fillCredentials).not.toHaveBeenCalled();

    f.setApprovalDecision('denied');
    const deniedRes = await f.tool.execute('tc-ask-deny', {
      action: 'fill_credential',
      credentialId: askEntry.id,
    });
    expect(deniedRes.details).toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });
    expect(f.fillCredentials).not.toHaveBeenCalled();

    f.setApprovalDecision('approved');
    const approvedRes = await f.tool.execute('tc-ask-approve', {
      action: 'fill_credential',
      credentialId: askEntry.id,
    });
    expect(approvedRes.details).toMatchObject({
      ok: true,
      browserActivity: { site: 'kyfw.12306.cn', verified: true },
      browserSteps: [{ action: 'interact', site: 'kyfw.12306.cn', result: 'completed' }],
    });
    expect(f.fillCredentials).toHaveBeenCalledWith('https://kyfw.12306.cn', {
      username: '13812348888',
      password: secret,
    });
    expect(f.invalidateRefs).toHaveBeenCalled();
    // Password must NEVER leak in tool text, details, or audit events.
    expect(JSON.stringify(approvedRes)).not.toContain(secret);
    const auditEvent = f.emitted.find((e) => e.type === 'browser.vault.filled');
    expect(auditEvent?.payload).toMatchObject({
      conversationId: 'conv-vault-p2',
      credentialId: askEntry.id,
      origin: 'https://kyfw.12306.cn',
      policy: 'ask',
      filledUsername: true,
      filledPassword: true,
    });
    expect(JSON.stringify(auditEvent)).not.toContain(secret);

    // 4. auto entry fills directly without invoking requestActionApproval.
    f.requestActionApproval.mockClear();
    f.fillCredentials.mockClear();
    const autoRes = await f.tool.execute('tc-auto', {
      action: 'fill_credential',
      credentialId: autoEntry.id,
    });
    expect(autoRes.details).toMatchObject({ ok: true });
    expect(f.requestActionApproval).not.toHaveBeenCalled();
    expect(f.fillCredentials).toHaveBeenCalledWith('https://kyfw.12306.cn', {
      username: '13799998888',
      password: 'AutoFillSecretPassword!',
    });
    expect(JSON.stringify(autoRes)).not.toContain('AutoFillSecretPassword!');

    // 5. Cross-origin page blocks fill_credential with BLOCKED_URL.
    f.fillCredentials.mockClear();
    f.setUrl('https://evil-phishing.example.com/login');
    const crossRes = await f.tool.execute('tc-cross', {
      action: 'fill_credential',
      credentialId: autoEntry.id,
    });
    expect(crossRes.details).toMatchObject({ ok: false, error: { code: 'BLOCKED_URL' } });
    expect(f.fillCredentials).not.toHaveBeenCalled();

    await f.runtime.shutdown();
  });
});

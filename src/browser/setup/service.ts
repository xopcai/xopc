import { createHash, randomUUID } from 'node:crypto';

import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';

import type { BrowserSetupView } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { getSessionMetadata } from '../../storage/sqlite/session-read-repository.js';
import { getBrowserTabBinding } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { createLogger } from '../../utils/logger.js';
import { ExtensionCdpBackend } from '../cdp-relay/extension-cdp-backend.js';
import { createBrowserSetup, findBrowserSetup, listConversationBrowserSetups, readBrowserSetup, saveBrowserSetup } from './repository.js';
import type { BrowserSetup } from './types.js';

const log = createLogger('BrowserSetup');
const VERSION = '1';
const VERIFY_MS = 120_000;
const ref = (name: string, section?: string) => ({ sceneId: 'browser', path: `references/browser/${name}.md`, resourceVersion: VERSION, ...(section ? { section } : {}) });
export const browserConfigRevision = (config: Config) => createHash('sha256').update(JSON.stringify(config.browser)).digest('hex');

export interface BrowserSetupDeps {
  getConfig: () => Config;
  verificationOrigin?: () => string;
  saveConfig: (next: Config, expected: Config) => Promise<{ saved: boolean; error?: string }>;
  endpoints: EndpointToolRuntime;
  canUseBrowser: (agentId: string) => boolean;
  canSwitchDriver?: (conversationId: string) => boolean;
  policyRevision?: (agentId: string) => string;
  prepare: () => Promise<unknown>;
  open: (action: 'chrome' | 'folder' | 'both') => Promise<unknown>;
  doctor: () => Promise<{ installed: boolean; needsRefresh?: boolean; extensionDir?: string; nativeHost?: { installed: boolean } }>;
}

/** Setup writes use host-authorized interactive turns or existing owner grants. */
export class BrowserSetupService {
  private readonly preparing = new Set<string>();
  private readonly operationSettled = new Map<string, Promise<void>>();
  constructor(private readonly deps: BrowserSetupDeps) {}

  private scopeCurrent(setup: BrowserSetup) {
    const metadata = getSessionMetadata(setup.conversationId);
    return setup.transcriptId ? metadata?.transcriptId === setup.transcriptId && metadata.agentId === setup.agentId : !metadata;
  }
  async cancelConversation(conversationId: string) {
    const setups = listConversationBrowserSetups(conversationId).map(setup => this.cancel(setup));
    await Promise.all(setups.map(async setup => {
      await this.operationSettled.get(setup.id);
      await this.release(readBrowserSetup(setup.id)!);
    }));
  }

  private policyRevision(agentId: string) { return this.deps.policyRevision?.(agentId) ?? String(this.deps.canUseBrowser(agentId)); }

  endpoints() {
    return this.deps.endpoints.registry.list().filter(e => e.kind === 'browser' && e.tools.some(t => t.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME))
      .map(e => ({ endpointId: e.endpointId, principalId: e.principalId, displayName: e.displayName, appVersion: e.appVersion }));
  }

  owned(id: string, conversationId: string, agentId: string) {
    const setup = readBrowserSetup(id);
    if (!setup || setup.conversationId !== conversationId || setup.agentId !== agentId) throw new Error('SETUP_NOT_FOUND');
    return setup;
  }

  view(setup: BrowserSetup): BrowserSetupView & Record<string, unknown> {
    if (setup.state === 'verifying' && setup.attempt && Date.now() > setup.attempt.expiresAt) {
      setup = { ...setup, state: 'needs_attention', error: 'VERIFICATION_EXPIRED: Release the demo session before starting a new test.' };
    }
    const attempt = setup.attempt ? (({ observation: _observation, ...summary }) => summary)(setup.attempt) : undefined;
    const endpoint = setup.attempt ? this.endpoints().find(e => e.endpointId === setup.attempt!.endpointId) : undefined;
    const changed = !this.scopeCurrent(setup) || setup.configRevision !== browserConfigRevision(this.deps.getConfig()) || Boolean(setup.attempt && (setup.attempt.policyRevision !== this.policyRevision(setup.agentId) || !this.deps.canUseBrowser(setup.agentId) || (endpoint && (endpoint.principalId !== setup.attempt.principalId || endpoint.appVersion !== setup.attempt.appVersion))));
    return { ...setup, attempt: setup.attempt ? attempt : undefined, sceneId: 'browser', skillName: 'configure-xopc', resourceVersion: VERSION,
      interactionPath: `/configuration/browser/${setup.id}?conversationId=${encodeURIComponent(setup.conversationId)}`,
      stale: changed, toolPermission: this.deps.canUseBrowser(setup.agentId) ? 'allowed' : 'denied', currentDriverKind: this.deps.getConfig().browser.driver.kind, endpoints: this.endpoints(), settingsPath: `/settings/agent-browser?browserSetup=${setup.id}&conversationId=${setup.conversationId}`,
      checks: { configured: this.deps.getConfig().browser.enabled && this.deps.getConfig().browser.driver.kind === 'extension',
        read: setup.attempt?.read ?? false, clicked: setup.attempt?.clicked ?? false, filled: setup.attempt?.filled ?? false, released: setup.attempt?.released ?? false },
      guidanceRefs: [ref(setup.state === 'verifying' || setup.state === 'completed' ? 'acceptance' : setup.error ? 'troubleshooting' : 'chrome-extension')],
      allowedActions: setup.state === 'cancelled' ? ['get', 'release'] : setup.state === 'completed' ? ['get', 'verification_report']
        : ['get', 'recheck', 'cancel', 'release', ...(!changed && setup.state !== 'verifying' ? ['prepare', 'advance'] : []),
          ...(setup.approvedBy ? ['open'] : []), ...(setup.state === 'ready_for_verification' && !changed ? ['begin_verification'] : [])],
    };
  }

  async inspect(conversationId: string, agentId: string) {
    const config = this.deps.getConfig();
    const existing = findBrowserSetup(conversationId, agentId);
    const installation = await this.deps.doctor();
    return { sceneId: 'browser', supportedConnection: 'extension', configRevision: browserConfigRevision(config),
      installation: { installed: installation.installed, needsRefresh: installation.needsRefresh ?? false, nativeHostInstalled: installation.nativeHost?.installed === true, extensionDir: installation.extensionDir },
      toolPermission: this.deps.canUseBrowser(agentId) ? 'allowed' : 'denied',
      enabled: config.browser.enabled, driverKind: config.browser.driver.kind, sharedScope: 'gateway', endpoints: this.endpoints(),
      setup: existing ? this.view(existing) : null, guidanceRefs: [ref('overview')],
      interaction: 'conversation', supportedActions: ['inspect', 'preview', 'start', 'get', 'prepare', 'advance', 'open', 'release', 'recheck', 'request_interaction', 'begin_verification', 'verification_report', 'cancel'],
    };
  }

  async command(command: string, args: Record<string, unknown>, context: { conversationId: string; agentId: string; canConfigure?: boolean }, dryRun = false) {
    if (command === 'inspect' || command === 'preview') return this.inspect(context.conversationId, context.agentId);
    if (dryRun) return { dryRun: true, ...(await this.inspect(context.conversationId, context.agentId)), message: 'No changes made. Explain the proposed setup steps in the conversation.' };
    if (command === 'start') {
      const previous = findBrowserSetup(context.conversationId, context.agentId);
      if (previous?.attempt && !previous.attempt.released) return this.view(previous);
      if (previous && this.view(previous).stale && (!previous.attempt || previous.attempt.released)) this.cancel(previous);
      return this.view(createBrowserSetup(context.conversationId, context.agentId, browserConfigRevision(this.deps.getConfig())));
    }
    if (typeof args.setupId !== 'string') throw new Error('setupId is required');
    let setup = this.owned(args.setupId, context.conversationId, context.agentId);
    if (command === 'get' || command === 'verification_report' || command === 'request_interaction') return this.view(setup);
    if (command === 'recheck') return this.view(await this.recheck(setup));
    if (command === 'release') return this.view(await this.release(setup));
    if (['prepare', 'advance', 'open', 'begin_verification'].includes(command)) {
      if (!this.scopeCurrent(setup)) throw new Error('SETUP_SCOPE_CHANGED: Start a new setup in the current conversation.');
      if (!context.canConfigure) throw new Error('SETUP_INTERACTIVE_REQUIRED: Continue in an authorized interactive conversation.');
      if (!Number.isInteger(args.expectedRevision) || args.expectedRevision !== setup.revision) throw new Error('SETUP_CONFLICT: Read the current progress.');
      if (!this.deps.canUseBrowser(context.agentId)) throw new Error('AGENT_BROWSER_DENIED: Review this Agent tool permission in settings.');
      if (command === 'prepare' || command === 'advance') {
        const config = this.deps.getConfig();
        if (config.browser.enabled && config.browser.driver.kind !== 'extension' && args.switchDriver !== true) throw new Error('DRIVER_CHANGE_REQUIRED: Explain the shared driver change and confirm it with the user first.');
        if (!setup.approvedBy) setup = this.approve(setup, `conversation:${context.conversationId}:${context.agentId}`, setup.revision);
        const prepared = await this.prepare(setup);
        return { ...this.view(prepared), extensionDir: (await this.deps.doctor()).extensionDir };
      }
      if (command === 'open') {
        if (args.target !== undefined && !['chrome', 'folder', 'both'].includes(String(args.target))) throw new Error('Choose chrome, folder or both');
        if (!setup.approvedBy) throw new Error('SETUP_NOT_READY: Prepare the extension first.');
        await this.open(setup, (args.target ?? 'both') as 'chrome' | 'folder' | 'both');
        return this.view(readBrowserSetup(setup.id)!);
      }
      if (typeof args.endpointId !== 'string') throw new Error('Select the exact Chrome with the user before testing');
      return this.view(await this.verify(setup, args.endpointId, setup.revision));
    }
    if (command === 'cancel') return this.view(this.cancel(setup));
    throw new Error('Unsupported browser_setup command');
  }

  approve(setup: BrowserSetup, principalId: string, revision: number) {
    this.revision(setup, revision);
    if (!this.scopeCurrent(setup) || setup.state === 'cancelled' || setup.state === 'verifying' || setup.state === 'completed') throw new Error('SETUP_STATE_CHANGED');
    if (setup.configRevision !== browserConfigRevision(this.deps.getConfig())) throw new Error('CONFIG_CHANGED: Review the current configuration before approving.');
    return saveBrowserSetup({ ...setup, approvedBy: principalId, error: undefined }, setup.revision);
  }

  private revision(setup: BrowserSetup, revision: number) {
    if (setup.revision !== revision) throw new Error('SETUP_CONFLICT: Read the current progress.');
  }

  async prepare(setup: BrowserSetup) {
    if (!this.scopeCurrent(setup) || !setup.approvedBy || setup.state === 'cancelled' || setup.state === 'verifying' || setup.state === 'completed') throw new Error('OWNER_APPROVAL_REQUIRED');
    if (setup.attempt && !setup.attempt.released) throw new Error('CONTROL_RELEASE_REQUIRED');
    if (this.preparing.has(setup.id)) return readBrowserSetup(setup.id)!;
    if (['waiting_extension', 'ready_for_verification'].includes(setup.state) && !setup.error) return this.recheck(setup);
    const config = this.deps.getConfig();
    if (setup.configRevision !== browserConfigRevision(config)) throw new Error('CONFIG_CHANGED: Review a new plan.');
    if (config.browser.enabled && config.browser.driver.kind !== 'extension' && this.deps.canSwitchDriver?.(setup.conversationId) === false) {
      return saveBrowserSetup({ ...setup, state: 'needs_attention', error: 'BROWSER_BUSY: Release existing browser sessions and wait for other runs before switching the shared driver.' }, setup.revision);
    }
    let settled!: () => void;
    this.operationSettled.set(setup.id, new Promise<void>(resolve => { settled = resolve; }));
    this.preparing.add(setup.id);
    let current = setup;
    try {
      current = saveBrowserSetup({ ...setup, state: 'preparing', error: undefined, operation: { key: setup.operation?.key ?? randomUUID(), startedAt: Date.now() } }, setup.revision);
      const next = structuredClone(config);
      next.browser.enabled = true;
      next.browser.driver = { kind: 'extension' };
      if (browserConfigRevision(next) !== browserConfigRevision(config)) {
        const result = await this.deps.saveConfig(next, config);
        if (!result.saved) throw new Error('CONFIG_CHANGED: Configuration was not saved. Review the current settings.');
      }
      current = readBrowserSetup(setup.id)!;
      if (current.state === 'cancelled') return current;
      current = saveBrowserSetup({ ...current, configRevision: browserConfigRevision(this.deps.getConfig()) }, current.revision);
      await this.deps.prepare();
      current = readBrowserSetup(setup.id)!;
      if (current.state === 'cancelled') return current;
      this.preparing.delete(setup.id);
      return await this.recheck(saveBrowserSetup({ ...current, state: 'waiting_extension', operation: undefined }, current.revision));
    } catch (error) {
      log.warn({ err: error, setupId: setup.id }, 'Browser setup preparation failed');
      current = readBrowserSetup(setup.id)!;
      if (current.state === 'cancelled') return current;
      return saveBrowserSetup({ ...current, state: 'needs_attention', operation: undefined, error: 'PREPARE_FAILED: Check the local installation and retry. Existing settings and files may have been prepared.' }, current.revision);
    } finally { this.preparing.delete(setup.id); this.operationSettled.delete(setup.id); settled(); }
  }

  async recheck(setup: BrowserSetup) {
    if (setup.state === 'cancelled' || setup.state === 'completed' || setup.state === 'verifying' || this.preparing.has(setup.id)) return setup;
    if (!setup.approvedBy || (setup.attempt && !setup.attempt.released)) return setup;
    if (setup.configRevision !== browserConfigRevision(this.deps.getConfig())) {
      return saveBrowserSetup({ ...setup, state: 'needs_attention', approvedBy: undefined, error: 'CONFIG_CHANGED: Restart the plan using the current settings.' }, setup.revision);
    }
    const doctor = await this.deps.doctor();
    const current = readBrowserSetup(setup.id)!;
    if (current.revision !== setup.revision) return current;
    const ready = doctor.installed && !doctor.needsRefresh && doctor.nativeHost?.installed === true;
    return saveBrowserSetup({ ...setup, state: ready ? this.endpoints().length ? 'ready_for_verification' : 'waiting_extension' : 'needs_attention',
      operation: undefined, error: ready ? undefined : 'INSTALLATION_REQUIRED: Prepare or repair the local extension files.' }, setup.revision);
  }

  async open(setup: BrowserSetup, action: 'chrome' | 'folder' | 'both') {
    if (!this.scopeCurrent(setup) || !setup.approvedBy || setup.state === 'cancelled') throw new Error('OWNER_APPROVAL_REQUIRED');
    return this.deps.open(action);
  }

  begin(setup: BrowserSetup, endpointId: string, origin: string, revision: number) {
    this.revision(setup, revision);
    if (!this.scopeCurrent(setup) || !setup.approvedBy || setup.state !== 'ready_for_verification') throw new Error('SETUP_NOT_READY');
    if (setup.configRevision !== browserConfigRevision(this.deps.getConfig())) throw new Error('CONFIG_CHANGED');
    if (setup.attempt && !setup.attempt.released) throw new Error('CONTROL_RELEASE_REQUIRED');
    if (!this.deps.canUseBrowser(setup.agentId)) throw new Error('AGENT_BROWSER_DENIED: Enable browser for this Agent and start a refreshed turn.');
    if (getBrowserTabBinding(setup.conversationId)) throw new Error('TAB_ALREADY_ATTACHED: Release the existing tab before starting this test.');
    const endpoint = this.endpoints().find(e => e.endpointId === endpointId);
    if (!endpoint) throw new Error('ENDPOINT_OFFLINE');
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_ORIGIN');
    const id = randomUUID();
    const marker = `XOPC-${randomUUID()}`;
    return saveBrowserSetup({ ...setup, state: 'verifying', error: undefined, attempt: {
      id, endpointId, principalId: endpoint.principalId, appVersion: endpoint.appVersion, policyRevision: this.policyRevision(setup.agentId),
      fixtureUrl: `${url.origin}/browser-setup-test.html#${marker}`, marker, sample: `Hello-${id.slice(0, 8)}`,
      expiresAt: Date.now() + VERIFY_MS, actions: 0, read: false, clicked: false, filled: false, released: false,
    } }, setup.revision);
  }

  cancel(setup: BrowserSetup) {
    if (setup.state === 'cancelled') return setup;
    return saveBrowserSetup({ ...setup, state: 'cancelled', approvedBy: undefined,
      error: setup.attempt && !setup.attempt.released ? 'CONTROL_RELEASE_REQUIRED: Close the verification browser session; cancellation does not prove release.' : undefined }, setup.revision);
  }

  private relay(setup: BrowserSetup) {
    const attempt = setup.attempt!;
    const endpoint = this.endpoints().find(e => e.endpointId === attempt.endpointId);
    if (!endpoint || endpoint.principalId !== attempt.principalId || endpoint.appVersion !== attempt.appVersion) {
      throw new Error('ENDPOINT_CHANGED: Reconnect the selected Chrome before continuing.');
    }
    return new ExtensionCdpBackend(this.deps.endpoints, endpoint.endpointId, setup.conversationId);
  }

  /** Run only the fixed demo on a fresh tab, never the user's active or attached tab. */
  async verify(setup: BrowserSetup, endpointId: string, revision: number) {
    if (!this.deps.verificationOrigin) throw new Error('Verification requires a running Gateway');
    const started = this.begin(setup, endpointId, this.deps.verificationOrigin(), revision);
    const a = started.attempt!;
    let settled!: () => void;
    this.operationSettled.set(setup.id, new Promise<void>(resolve => { settled = resolve; }));
    try {
      const { tabId } = await this.relay(started).createTab(a.fixtureUrl);
      const current = readBrowserSetup(setup.id)!;
      if (current.attempt?.id !== a.id) throw new Error('VERIFICATION_STOPPED');
      const active = saveBrowserSetup({ ...current, attempt: { ...current.attempt, tabId } }, current.revision);
      if (active.state !== 'verifying' || this.view(active).stale || Date.now() > a.expiresAt) throw new Error('VERIFICATION_STOPPED');
      const response = await this.relay(active).sendCommand(tabId, 'Runtime.evaluate', {
        awaitPromise: true, returnByValue: true, timeout: 10_000,
        expression: `(async () => {
          if (document.readyState === 'loading') await new Promise(resolve => addEventListener('DOMContentLoaded', resolve, {once:true}));
          if (location.href !== ${JSON.stringify(a.fixtureUrl)} || document.getElementById('read')?.textContent !== ${JSON.stringify('Read check: ' + a.marker)}) return {};
          document.getElementById('click').click();
          if (document.getElementById('clicked')?.textContent !== ${JSON.stringify('Click passed: ' + a.marker)}) return {read:true};
          const input = document.getElementById('input');
          input.value = ${JSON.stringify(a.sample)};
          input.dispatchEvent(new Event('input', {bubbles:true}));
          return {read:true, clicked:true, filled:document.getElementById('filled')?.textContent === ${JSON.stringify('Input passed: ' + a.sample)}};
        })()`,
      });
      const checks = (response.result as { value?: Record<string, unknown> })?.value;
      const read = checks?.read === true;
      const clicked = read && checks?.clicked === true;
      const filled = clicked && checks?.filled === true;
      saveBrowserSetup({ ...active, attempt: { ...a, tabId, read, clicked, filled, actions: 3 } }, active.revision);
    } catch (error) {
      const current = readBrowserSetup(setup.id)!;
      if (current.state === 'verifying' && current.attempt?.id === a.id) {
        const revoked = String(error).includes('BROWSER_CONTROL_REVOKED');
        saveBrowserSetup({ ...current, state: 'needs_attention', error: revoked
          ? 'BROWSER_CONTROL_REVOKED: Chrome control was stopped by the user.'
          : 'VERIFICATION_INCOMPLETE: Review the demo checks before retrying.' }, current.revision);
      }
    } finally {
      this.operationSettled.delete(setup.id);
      settled();
    }
    return this.release(readBrowserSetup(setup.id)!);
  }

  async release(setup: BrowserSetup) {
    if (!setup.attempt || setup.attempt.released) return setup;
    const pending = this.operationSettled.get(setup.id);
    if (pending) {
      await pending;
      setup = readBrowserSetup(setup.id)!;
    }
    const a = setup.attempt!;
    if (a.released) return setup;
    const relay = this.relay(setup);
    // A lost create_tab acknowledgement can leave a demo open without a persisted tab ID.
    const tab = (await relay.listTabs()).find(t => a.tabId ? t.tabId === a.tabId : t.url === a.fixtureUrl);
    if (tab) {
      if (tab.url !== a.fixtureUrl) throw new Error('VERIFICATION_TARGET_CHANGED: Close the demo tab manually before retrying release.');
      await relay.closeTab(tab.tabId);
      if ((await relay.listTabs()).some(t => t.tabId === tab.tabId)) throw new Error('CONTROL_RELEASE_REQUIRED');
    }
    const current = readBrowserSetup(setup.id)!;
    if (current.attempt?.id !== a.id || current.attempt.released) return current;
    const complete = current.state === 'verifying' && !this.view(current).stale && Date.now() <= a.expiresAt && a.read && a.clicked && a.filled;
    const cancelled = current.state === 'cancelled';
    return saveBrowserSetup({ ...current, attempt: { ...a, released: true },
      state: cancelled ? 'cancelled' : complete ? 'completed' : 'needs_attention',
      error: complete || cancelled ? undefined : current.error ?? 'VERIFICATION_INCOMPLETE: Review the checks and start a new test.' }, current.revision);
  }
}

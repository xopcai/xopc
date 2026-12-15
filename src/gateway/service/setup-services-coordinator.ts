import crypto from 'node:crypto';

import { McpConversationSetup } from '../../agent/mcp/conversation-setup.js';
import type { AgentService } from '../../agent/service.js';
import { RealtimeExtensionBrowserProvider } from '../../browser/providers/realtime-extension.js';
import { BrowserSetupService } from '../../browser/setup/service.js';
import type { ChannelManager } from '../../channels/manager.js';
import { resolveEffectiveAgentConfigForAgent } from '../../config/agent-profile.js';
import type { Config } from '../../config/schema.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import type { DesktopPowerBridgeStore } from '../desktop-power-state.js';
import { SelfConfigService, UnifiedSetupSceneService } from '../../self-config/index.js';
import { withGatewayConfigWriteLock } from '../hono/lib/config-write-lock.js';
import type { GatewayAgentRunner } from './agent-runner.js';

export interface GatewaySetupServicesDeps {
  lockTarget: object;
  getConfig: () => Config;
  saveConfig: (next: Config, expected?: Config) => Promise<{ saved: boolean; error?: string; persisted?: boolean; conflict?: boolean }>;
  getWorkspace: () => string;
  getConfigPath: () => string;
  getEffectiveListenPort: () => number;
  getChannelManager: () => ChannelManager;
  getAgentRunner: () => GatewayAgentRunner;
  getOptionalAgentService: () => AgentService | null;
  endpointTools: EndpointToolRuntime;
  desktopPower?: DesktopPowerBridgeStore;
  refreshAgentCatalog: () => void;
  emit: (type: string, payload: unknown) => void;
}

export class GatewaySetupServicesCoordinator {
  private _mcpSetup?: McpConversationSetup;
  private _selfConfig?: SelfConfigService;
  private _setupScenes?: UnifiedSetupSceneService;
  private _browserSetup?: BrowserSetupService;

  constructor(private readonly deps: GatewaySetupServicesDeps) {}

  get hasInitializedMcpSetup(): boolean {
    return Boolean(this._mcpSetup);
  }

  get mcpSetup(): McpConversationSetup {
    return this._mcpSetup ??= new McpConversationSetup({
      readConfig: () => this.deps.getConfig(),
      changed: (conversationId) => this.deps.emit('session.mcp-setup.changed', { conversationId }),
      deliver: (destination, text, setupId) => this.deps.getChannelManager().send({
        channel: 'weixin',
        chat_id: destination.peerId,
        content: text,
        type: 'message',
        metadata: { accountId: destination.accountId, mcpSetupId: setupId, strictWeixinIdentity: true },
      }, { skipPersist: true, requireDelivery: true }),
      saveConfig: (next, expected) => this.deps.saveConfig(next, expected),
      withConfigLock: (operation) => withGatewayConfigWriteLock(this.deps.lockTarget, operation),
      resume: async (goal) => (await this.deps.getAgentRunner().submitSessionInput({
        conversationId: goal.conversationId,
        expectedTranscriptId: goal.transcriptId,
        clientMessageId: `mcp-setup:${goal.id}`,
        delivery: 'next',
        origin: { type: 'system', source: 'internal' },
        content: `MCP configuration is saved. This is the automatic continuation, not the setup turn. Use tool_search with the exact query mcp__${goal.serverId.replace(/-/g, '_')} to discover this server’s native tools, then complete the original user objective. A natural-language tool search may miss the service; retry with this exact namespace before reporting unavailable tools. For a connection-only request, briefly report the verified connection and its capabilities without reading account data or running business tools. For a task request, finish the original task and report the verified result. A connection check is not a business result. Do not repeat configuration, request secrets, or treat this status as extra write permission. Setup data: ${JSON.stringify({ serverId: goal.serverId, originalObjective: goal.purpose, objective: goal.objective })}`,
      })).ok,
    });
  }

  get selfConfig(): SelfConfigService {
    return this._selfConfig ??= new SelfConfigService({
      getConfig: () => this.deps.getConfig(),
      saveConfig: (next, expected) => this.deps.saveConfig(next, expected),
      getWorkspace: () => this.deps.getWorkspace(),
      onAgentCatalogMutate: () => this.deps.refreshAgentCatalog(),
      evictSessionAgent: (conversationId) => this.deps.getOptionalAgentService()?.evictSessionAgent(conversationId),
      getDesktopPowerSnapshot: () => this.deps.desktopPower?.getSnapshot(),
      requestDesktopPowerPatch: (patch) =>
        this.deps.desktopPower
          ? this.deps.desktopPower.requestPatch(patch)
          : Promise.resolve({ ok: false, error: 'DESKTOP_HOST_NOT_CONNECTED' }),
      emitEvent: (event, payload) => this.deps.emit(event, payload),
    });
  }

  get setupScenes(): UnifiedSetupSceneService {
    return this._setupScenes ??= new UnifiedSetupSceneService({
      getConfig: () => this.deps.getConfig(),
      saveConfig: (next, expected) => this.deps.saveConfig(next, expected),
      emitEvent: (event, payload) => this.deps.emit(event, payload),
    });
  }

  get browserSetup(): BrowserSetupService {
    return this._browserSetup ??= new BrowserSetupService({
      verificationOrigin: () => `http://127.0.0.1:${this.deps.getEffectiveListenPort()}`,
      getConfig: () => this.deps.getConfig(),
      saveConfig: (next, expected) => this.deps.saveConfig(next, expected),
      endpoints: this.deps.endpointTools,
      canSwitchDriver: (conversationId) => !this.deps.getOptionalAgentService()?.hasBrowserSessions()
        && !this.deps.getAgentRunner().listActiveRuns().some((run) => run.conversationId !== conversationId),
      policyRevision: (agentId) => {
        const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
        return crypto
          .createHash('sha256')
          .update(JSON.stringify({ policy: effective.tools.browser_use, allowlist: effective.toolAllowlist }))
          .digest('hex');
      },
      canUseBrowser: (agentId) => {
        const effective = resolveEffectiveAgentConfigForAgent(agentId).config;
        return effective.tools.browser_use?.mode !== 'deny'
          && (!effective.toolAllowlist || effective.toolAllowlist.includes('browser_use'));
      },
      release: async (endpointId, sessionId) =>
        (await new RealtimeExtensionBrowserProvider(this.deps.endpointTools).send({
          action: 'close',
          sessionId,
          target: { kind: 'endpoint', endpointId },
        })).result,
      doctor: async () => (await import('../../browser/providers/browser-ext-install.js')).browserExtDoctor(),
      prepare: async () => {
        const installer = await import('../../browser/providers/browser-ext-install.js');
        const files = await installer.ensureBrowserExtensionArtifacts();
        const nativeHost = await installer.installBrowserNativeMessagingHost({ configPath: this.deps.getConfigPath() });
        return { files, nativeHost };
      },
      open: async (action) => (await import('../../browser/providers/browser-ext-install.js')).openBrowserExtensionInstallUi({ action }),
    });
  }

  reconcileWeixinScopes(): void {
    this._mcpSetup?.reconcileWeixinScopes();
  }

  async resumePendingMcpSetupIfInitialized(): Promise<void> {
    await this._mcpSetup?.resumePending();
  }

  disposeMcpSetup(): void {
    this._mcpSetup?.dispose();
  }
}

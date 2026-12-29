import { z } from 'zod';

import { ComplianceConfigSchema } from '../compliance/config.js';
import { TracingConfigSchema } from '../observability/config.js';
import { PlatformConfigSchema } from '../platform/contracts.js';
import { UserContextConfigSchema } from '../user-context/config.js';

import { AssistantConfigSchema } from './schema/assistant.js';
import { BrowserConfigSchema } from './schema/browser.js';
import {
  GatewayConfigSchema,
  P2pLinkConfigSchema,
  TunnelConfigSchema,
  WorkspaceConfigSchema,
} from './schema/gateway-and-tunnel.js';
import {
  CommandsConfigSchema,
  ConnectorsConfigSchema,
  ExperimentalConfigSchema,
  ExtensionsConfigSchema,
  McpConfigSchema,
  ModelCatalogConfigSchema,
  ModelsDevConfigSchema,
  ProvidersConfigSchema,
  UpdateConfigSchema,
} from './schema/providers-mcp-extensions.js';
import {
  ChannelsConfigSchema,
  RuntimeToolsConfigSchema,
  SessionConfigSchema,
  ToolsConfigSchema,
} from './schema/session-and-tools.js';
import {
  MessagesConfigSchema,
  VoiceConfigSchema,
} from './schema/voice-and-tts.js';

export {
  TelegramTopicConfigSchema,
  TelegramGroupConfigSchema,
  TelegramAccountConfigSchema,
  TelegramConfigSchema,
} from '../../extensions/telegram/src/config-schema.js';
export type { TelegramConfig } from '../../extensions/telegram/src/config-schema.js';
export { WeixinAccountConfigSchema, WeixinConfigSchema } from '../../extensions/weixin/src/config-schema.js';
export type { WeixinConfig } from '../../extensions/weixin/src/config-schema.js';

export * from '../compliance/config.js';
export * from './agent-default-models.js';
export * from './schema/assistant.js';
export * from './schema/browser.js';
export * from './schema/gateway-and-tunnel.js';
export * from './schema/providers-mcp-extensions.js';
export * from './schema/session-and-tools.js';
export * from './schema/voice-and-tts.js';

/** Ignore retired top-level `phone` and `computer` keys in existing local xopc.json files before strict validation. */
function stripRetiredConfigKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!('phone' in record) && !('computer' in record)) return value;
  const { phone: _phone, computer: _computer, ...rest } = record;
  return rest;
}

const BaseConfigSchema = z.object({
  assistant: AssistantConfigSchema.prefault({}),
  compliance: ComplianceConfigSchema.prefault({}),
  observability: z.object({ tracing: TracingConfigSchema.prefault({}) }).optional(),
  userContext: UserContextConfigSchema.prefault({}),
  session: SessionConfigSchema,
  channels: ChannelsConfigSchema,
  gateway: GatewayConfigSchema,
  browser: BrowserConfigSchema,
  tunnel: TunnelConfigSchema.optional(),
  p2pLink: P2pLinkConfigSchema.optional(),
  workspace: WorkspaceConfigSchema,
  tools: ToolsConfigSchema,
  runtimeTools: RuntimeToolsConfigSchema,
  mcp: McpConfigSchema,
  connectors: ConnectorsConfigSchema,
  experimental: ExperimentalConfigSchema,
  platform: PlatformConfigSchema.prefault({ mode: 'standalone' }),
  extensions: ExtensionsConfigSchema.default({}),
  /** Per-vendor capability provider config (image / audio / video). */
  providers: ProvidersConfigSchema.optional(),
  modelsDev: ModelsDevConfigSchema,
  modelCatalog: ModelCatalogConfigSchema,
  /** Delivery / presentation concerns (currently `tts`). */
  messages: MessagesConfigSchema,
  /** User-facing voice input behavior beyond provider selection. */
  voice: VoiceConfigSchema,
  update: UpdateConfigSchema,
  commands: CommandsConfigSchema,
}).strict().prefault({
  channels: {
    telegram: {
      enabled: false,
      debug: false,
      defaults: {
        dmPolicy: 'pairing',
        groupPolicy: 'open',
        replyToMode: 'off',
        historyLimit: 50,
        textChunkLimit: 4000,
        streaming: { mode: 'partial' },
      },
      accounts: {
        default: {
          accountId: 'default',
          enabled: true,
          botToken: '',
          allowFrom: [],
          groupAllowFrom: [],
        },
      },
    },
  },
  extensions: {
    allow: [],
    security: {
      checkPermissions: true,
      allowUntrusted: false,
      allow: [],
      trackProvenance: true,
      allowPromptInjection: false,
    },
    slots: {},
  },
});

export const ConfigSchema = z.preprocess(stripRetiredConfigKeys, BaseConfigSchema);

export type Config = z.infer<typeof ConfigSchema>;

import { z } from 'zod';

import { ComputerConfigSchema } from '../computer/config.js';
import { TracingConfigSchema } from '../observability/config.js';
import { PhoneConfigSchema } from '../phone/contracts.js';
import { PlatformConfigSchema } from '../platform/contracts.js';
import { UserContextConfigSchema } from '../user-context/config.js';

import { BrowserConfigSchema } from './schema/browser.js';
import {
  GatewayConfigSchema,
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

export * from './agent-default-models.js';
export * from './schema/browser.js';
export * from './schema/gateway-and-tunnel.js';
export * from './schema/providers-mcp-extensions.js';
export * from './schema/session-and-tools.js';
export * from './schema/voice-and-tts.js';

export const ConfigSchema = z.object({
  observability: z.object({ tracing: TracingConfigSchema.prefault({}) }).optional(),
  userContext: UserContextConfigSchema.prefault({}),
  session: SessionConfigSchema,
  channels: ChannelsConfigSchema,
  gateway: GatewayConfigSchema,
  browser: BrowserConfigSchema,
  computer: ComputerConfigSchema.prefault({}),
  phone: PhoneConfigSchema.prefault({}),
  tunnel: TunnelConfigSchema.optional(),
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

export type Config = z.infer<typeof ConfigSchema>;

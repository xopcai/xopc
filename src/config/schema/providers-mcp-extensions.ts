import { z } from 'zod';

export const ModelsDevConfigSchema = z.object({
  enabled: z.boolean().default(true),
}).prefault({});

export const ModelCatalogConfigSchema = z.object({
  enabled: z.boolean().default(true),
  refreshOnStartup: z.boolean().default(true),
  intervalHours: z.number().min(0.25).default(6),
}).strict().prefault({});

export const ProviderAzureConfigSchema = z
  .object({
    /** Azure resource name (subdomain before `.openai.azure.com`). */
    resource: z.string().min(1).optional(),
    /** Azure deployment id (configured per model). */
    deployment: z.string().min(1).optional(),
    /** Azure REST API version, e.g. `2024-08-01-preview`. */
    apiVersion: z.string().min(1).optional(),
  })
  .strict();

export const ProviderRequestOverridesSchema = z
  .object({
    /** Hard cap for a single HTTP call (ms). */
    timeoutMs: z.number().int().positive().optional(),
    /** Extra headers merged into every outbound request. */
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export const ProviderAuthConfigSchema = z
  .object({
    /** Override the default REST base URL. */
    baseUrl: z.string().url().optional(),
    /** Provider deployment region. */
    region: z.enum(['cn', 'intl']).optional(),
    /** Per-vendor request overrides. */
    request: ProviderRequestOverridesSchema.optional(),
    /** Azure OpenAI deployment overrides; only consumed by OpenAI image provider. */
    azure: ProviderAzureConfigSchema.optional(),
  })
  .strict();

export type ProviderAuthConfig = z.infer<typeof ProviderAuthConfigSchema>;

export const ProvidersConfigSchema = z.record(z.string(), ProviderAuthConfigSchema);
export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;

export const ExtensionSecurityConfigSchema = z.object({
  checkPermissions: z.boolean().default(true),
  allowUntrusted: z.boolean().default(false),
  allow: z.array(z.string()).default([]),
  trackProvenance: z.boolean().default(true),
  allowPromptInjection: z.boolean().default(false),
});

export const ExtensionSlotsConfigSchema = z.object({
  tts: z.string().optional(),
  imageGeneration: z.string().optional(),
  webSearch: z.string().optional(),
});

export const ExtensionsConfigSchema: z.ZodType<Record<string, unknown>> = z.record(z.string(), z.unknown());

export const UpdateAutoConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    stableDelayHours: z.number().min(0).default(6),
    stableJitterHours: z.number().min(0).default(12),
    betaCheckIntervalHours: z.number().min(0.25).default(1),
  })
  .strict()
  .optional();

export const UpdateConfigSchema = z
  .object({
    checkOnStart: z.boolean().default(true),
    channel: z.enum(['stable', 'beta', 'dev']).default('stable'),
    auto: UpdateAutoConfigSchema,
  })
  .strict()
  .optional();

export type UpdateConfig = z.infer<typeof UpdateConfigSchema>;

export const CommandsConfigSchema = z
  .object({
    restart: z.boolean().optional(),
  })
  .strict()
  .optional();

export type CommandsConfig = z.infer<typeof CommandsConfigSchema>;

const McpHttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'MCP server URL must use http or https');

const ConnectorSecretReferenceSchema = z.object({
  xopcSecretRef: z.object({
    provider: z.string().min(1),
    fieldKey: z.string().min(1),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    urlPolicy: z.object({
      domains: z.array(z.string()).min(1),
      pathPrefixes: z.array(z.string()).optional(),
      encodeValue: z.boolean().optional(),
    }).strict().optional(),
  }),
});

const McpConfigScalarSchema = z.union([z.string(), ConnectorSecretReferenceSchema]);
const McpExposureSchema = z.enum(['codemode', 'deferred', 'direct', 'hidden']);

export const McpOAuthConfigSchema = z.object({
  clientId: z.string().min(1).optional(),
  clientSecret: McpConfigScalarSchema.optional(),
  callbackPort: z.number().int().min(1).max(65535).optional(),
  callbackUrl: z.string().url().optional(),
  scope: z.string().optional(),
  clientName: z.string().optional(),
  clientRegistration: z.enum(['dcr', 'cimd']).optional(),
  authServerMetadataUrl: z.string().url().optional(),
}).strict();

export const McpServerSchema = z.object({
  displayName: z.string().optional(),
  xopcOAuthCredentialId: z.string().regex(/^mcp_draft_[a-f0-9]{32}$/).optional(),
  type: z.enum(['stdio', 'http', 'streamable-http', 'sse']).optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), McpConfigScalarSchema).optional(),
  cwd: z.string().optional(),
  url: z.union([McpHttpUrlSchema, ConnectorSecretReferenceSchema]).optional(),
  headers: z.record(z.string(), McpConfigScalarSchema).optional(),
  oauth: McpOAuthConfigSchema.optional(),
  auth: z.object({ provider: z.string().min(1) }).strict().optional(),
  timeout: z.number().finite().positive().optional(),
  enabled: z.boolean().optional(),
  exposure: McpExposureSchema.optional(),
  toolExposure: z.record(z.string(), McpExposureSchema).optional(),
  description: z.string().optional(),
  transport: z.never().optional(),
  workingDirectory: z.never().optional(),
  connectionTimeoutMs: z.never().optional(),
  requestTimeoutMs: z.never().optional(),
}).catchall(z.unknown()).superRefine((value, ctx) => {
  if (Boolean(value.command) === Boolean(value.url)) ctx.addIssue({ code: 'custom', message: 'MCP server requires exactly one command or url' });
  if (value.type === 'stdio' && !value.command) ctx.addIssue({ code: 'custom', message: 'stdio requires command' });
  if ((value.type === 'http' || value.type === 'streamable-http' || value.type === 'sse') && !value.url) ctx.addIssue({ code: 'custom', message: 'HTTP requires url' });
  if ((value.oauth || value.auth) && !value.url) ctx.addIssue({ code: 'custom', message: 'MCP authentication requires HTTP' });
});

export const McpConfigSchema = z.object({
  servers: z.record(z.string().regex(/^[a-zA-Z0-9_-]+$/), McpServerSchema).optional(),
}).strict().superRefine((value, ctx) => {
  const names = new Set<string>();
  for (const name of Object.keys(value.servers ?? {})) {
    const normalized = name.replace(/-/g, '_');
    if (names.has(normalized)) ctx.addIssue({ code: 'custom', path: ['servers', name], message: 'MCP names differing only by hyphens and underscores collide' });
    names.add(normalized);
  }
}).optional();

export type McpServerConfig = z.infer<typeof McpServerSchema>;
export type McpOAuthConfig = z.infer<typeof McpOAuthConfigSchema>;
export type McpConfig = z.infer<typeof McpConfigSchema>;

export const ConnectorsConfigSchema = z
  .object({
    instances: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  })
  .strict()
  .optional();

export type ConnectorsConfig = z.infer<typeof ConnectorsConfigSchema>;

export const ExperimentalConfigSchema = z
  .object({
    /** First-run activation that analyzes one explicitly selected local folder. */
    workDiscoveryOnboarding: z.boolean().default(true),
    /** Legacy default until the user saves the Personal Agent message reaction preference. */
    personalAgentMessageReactions: z.boolean().optional(),
  })
  .strict()
  .prefault({});

export type ExperimentalConfig = z.infer<typeof ExperimentalConfigSchema>;

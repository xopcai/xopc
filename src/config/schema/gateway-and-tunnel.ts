import { z } from 'zod';

import { McpCallbackConfigSchema } from '../../mcp/callback-config.js';
import { RemoteMcpConfigSchema } from '../../mcp/remote-config.js';
import { OutboundProxySchema } from '../outbound-proxy.js';
import { validatePublicUrl } from '../public-url.js';

export const GatewayAuthRateLimitSchema = z
  .object({
    enabled: z.boolean().default(true),
    maxAttempts: z.number().int().min(1).default(5),
    windowMs: z.number().default(900_000),
    blockDurationMs: z.number().default(300_000),
    /** OpenClaw alias for blockDurationMs. */
    lockoutMs: z.number().optional(),
    /** Skip rate limiting for loopback client IPs (default true). Remote browser Origin requests never exempt. */
    exemptLoopback: z.boolean().default(true),
    /**
     * Coalesce same-client failures arriving within this window into a single
     * attempt. Set to 0 to disable.
     */
    burstCoalesceMs: z.number().int().min(0).default(1000),
  })
  .optional();

export type GatewayAuthRateLimitConfig = z.infer<typeof GatewayAuthRateLimitSchema>;

export const GatewaySecuritySchema = z
  .object({
    /** When true, non-loopback binds require explicit gateway.auth.rateLimit configuration. */
    strict: z.boolean().optional(),
  })
  .optional();

export const GatewayTrustedProxySchema = z
  .object({
    /** Header set by the reverse proxy with the authenticated user identity. */
    userHeader: z.string().min(1),
    /** Additional headers that must be present (e.g. proxy auth markers). */
    requiredHeaders: z.array(z.string()).optional(),
    /** When non-empty, only these user identities are allowed. */
    allowUsers: z.array(z.string()).optional(),
    /** Allow trusted-proxy auth when the TCP source is loopback (same-host reverse proxy). */
    allowLoopback: z.boolean().optional(),
  })
  .strict();

export type GatewayTrustedProxyConfig = z.infer<typeof GatewayTrustedProxySchema>;

export const GatewayAuthSchema = z
  .object({
    mode: z.enum(['none', 'token', 'password', 'trusted-proxy']).default('token'),
    token: z.string().optional(),
    password: z.string().optional(),
    /** When true (default for Serve), browser UI may auth via Tailscale identity headers. API routes still require token. */
    allowTailscale: z.boolean().optional(),
    rateLimit: GatewayAuthRateLimitSchema,
    trustedProxy: GatewayTrustedProxySchema.optional(),
  })
  .prefault({});

export type GatewayAuthConfig = z.infer<typeof GatewayAuthSchema>;

export const GatewayTailscaleConsentSchema = z.object({
  version: z.string().min(1),
  acceptedAt: z.string().min(1),
});

export const GatewayTailscaleSchema = z
  .object({
    mode: z.enum(['off', 'serve', 'funnel']).default('off'),
    resetOnExit: z.boolean().default(true),
    consent: GatewayTailscaleConsentSchema.optional(),
  })
  .prefault({});

export const GatewayRemoteSchema = z.object({
  url: z.string().url(),
  token: z.string().optional(),
  password: z.string().optional(),
  transport: z.enum(['direct', 'ssh']).default('direct'),
  sshTarget: z.string().optional(),
  sshIdentity: z.string().optional(),
  tlsFingerprint: z.string().optional(),
});

export const GatewayTlsSchema = z
  .object({
    enabled: z.boolean().default(false),
    autoGenerate: z.boolean().default(false),
    certPath: z.string().optional(),
    keyPath: z.string().optional(),
  })
  .prefault({});

export const GatewayModeSchema = z.enum(['local', 'remote']).default('local');

export const GatewayChannelConnectDeferModeSchema = z.enum(['auto', 'off', 'explicit']);

export const TunnelConsentSchema = z.object({
  version: z.string().min(1),
  acceptedAt: z.string().min(1),
});

export const TunnelBrokerUrlSchema = z.string().url().refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, 'Tunnel broker requires HTTPS without URL credentials');

export const TunnelConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    brokerUrl: TunnelBrokerUrlSchema.default('https://frp.xopc.ai/api'),
    /** Broker register API secret. */
    registrationSecret: z.string().min(1).optional(),
    autoStart: z.boolean().default(false),
    subdomain: z.string().optional(),
    consent: TunnelConsentSchema.optional(),
  })
  .prefault({});

export type TunnelConfig = z.infer<typeof TunnelConfigSchema>;

export const P2pLinkHttpsUrlSchema = z.string().url().refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, 'P2P link endpoints require HTTPS without URL credentials');

export const P2pLinkConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    autoStart: z.boolean().default(false),
    relayUrls: z.array(P2pLinkHttpsUrlSchema).default(['https://relay.xopc.ai/']),
    discoveryUrl: P2pLinkHttpsUrlSchema.default('https://discovery.xopc.ai/pkarr'),
    disableRelays: z.boolean().default(false),
  })
  .refine(
    (cfg) => cfg.disableRelays || cfg.relayUrls.length > 0,
    {
      message: 'At least one HTTPS relay URL is required unless disableRelays is true',
      path: ['relayUrls'],
    },
  )
  .prefault({});

export type P2pLinkConfig = z.infer<typeof P2pLinkConfigSchema>;

export const WorkspaceImportConfigSchema = z.object({
  /** Workspace-relative subdir for imported files. Default `imports`. */
  targetDir: z.string().default('imports'),
  /** Per-file byte cap. Default 100 MiB. */
  maxBytes: z.number().int().min(1024).max(10_737_418_240).default(104_857_600),
  /** When false, the route rejects `onConflict: 'overwrite'`. Default true. */
  allowOverwrite: z.boolean().default(true),
});

export type WorkspaceImportConfig = z.infer<typeof WorkspaceImportConfigSchema>;

export const WorkspaceConfigSchema = z.object({
  import: WorkspaceImportConfigSchema.optional(),
}).optional();

export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

export const GatewayBindModeSchema = z.enum(['auto', 'loopback', 'lan', 'tailnet', 'custom']);
export type GatewayBindMode = z.infer<typeof GatewayBindModeSchema>;

export const GatewayWebchatConfigSchema = z.object({
  /** Default visibility of AI execution activity in the Web UI. */
  activityDetailDefault: z.enum(['off', 'on', 'stream']).default('on'),
}).prefault({});

export const GatewayConfigSchema = z.object({
  mcp: RemoteMcpConfigSchema.optional(),
  mcpCallback: McpCallbackConfigSchema.optional(),
  outboundProxy: OutboundProxySchema.optional(),
  deviceProvidersEnabled: z.boolean().optional(),
  /** Allow paired phones to review and launch stdio MCP processes on this Gateway. */
  mobileMcpAllowStdio: z.boolean().optional(),
  /** Semantic bind mode. */
  bind: GatewayBindModeSchema.optional(),
  /** IPv4 listen address when `bind` is `custom`. */
  customBindHost: z.string().optional(),
  port: z.number().optional(),
  /** local: this process runs the gateway; remote: CLI clients target gateway.remote. */
  mode: GatewayModeSchema.optional(),
  /** Persistent remote gateway target for CLI/TUI/MCP when mode=remote. */
  remote: GatewayRemoteSchema.optional(),
  tailscale: GatewayTailscaleSchema.optional(),
  tls: GatewayTlsSchema.optional(),
  auth: GatewayAuthSchema.optional(),
  webchat: GatewayWebchatConfigSchema.optional(),
  corsOrigins: z.array(z.string()).optional(),
  /** Reverse-proxy publicly reachable URL. */
  publicUrl: z
    .string()
    .superRefine((value, ctx) => {
      const result = validatePublicUrl(value);
      if (result.ok === false) {
        ctx.addIssue({ code: 'custom', message: `gateway.publicUrl: ${result.message}` });
      }
    })
    .optional(),
  /** Dangerous: allow browser Origin to match the HTTP Host header when not in corsOrigins. */
  dangerouslyAllowHostHeaderOriginFallback: z.boolean().optional(),
  /** CIDRs or exact IPs of reverse proxies allowed to terminate auth (trusted-proxy mode). */
  trustedProxies: z.array(z.string()).optional(),
  /** When true, fall back to X-Real-IP if X-Forwarded-For chain parsing fails. Default false (fail closed). */
  allowRealIpFallback: z.boolean().optional(),
  security: GatewaySecuritySchema,
  /** How channel `start()` is split around HTTP listen when using `GatewayServer`. */
  channelConnectDeferMode: GatewayChannelConnectDeferModeSchema.optional(),
  channelConnectDeferIds: z.array(z.string().min(1)).max(24).optional(),
  channelConnectDeferSkipIds: z.array(z.string().min(1)).max(24).optional(),
  /** Default skills marketplace provider id. */
  skillsMarketplaceProvider: z.string().optional(),
  /** Base URL for the xopc skills marketplace (public REST API). */
  skillsStoreBaseUrl: z.string().url().optional(),
  /** File sharing configuration. */
  share: z.object({
    enabled: z.boolean().default(true),
    defaultTtlMs: z.number().min(60_000).max(604_800_000).default(86_400_000),
    maxTtlMs: z.number().min(60_000).max(2_592_000_000).default(2_592_000_000),
    maxActiveShares: z.number().min(1).max(10_000).default(500),
    maxFileSize: z.number().min(1_048_576).max(10_737_418_240).default(524_288_000),
    inlinePreviewMimes: z.array(z.string()).default([
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/svg+xml',
      'application/pdf',
      'text/html',
      'text/markdown',
      'text/plain',
      'application/json',
    ]),
    directory: z.object({
      enabled: z.boolean().default(true),
      maxFolderSize: z.number().int().min(1_048_576).max(10_737_418_240).default(2_147_483_648),
      maxFileCount: z.number().int().min(1).max(100_000).default(10_000),
      maxDepth: z.number().int().min(1).max(64).default(20),
      listingCacheMs: z.number().int().min(0).max(600_000).default(60_000),
      zipConcurrency: z.number().int().min(1).max(8).default(1),
    }).prefault({}),
    note: z.object({
      enabled: z.boolean().default(true),
      maxMarkdownBytes: z.number().int().min(1_024).max(10_485_760).default(2_097_152),
      maxAttachmentCount: z.number().int().min(0).max(500).default(50),
      maxAttachmentSize: z.number().int().min(1_024).max(1_073_741_824).default(104_857_600),
      maxTotalSize: z.number().int().min(1_024).max(2_147_483_648).default(262_144_000),
      assetTicketTtlMs: z.number().int().min(60_000).max(3_600_000).default(600_000),
      revokeOnSourceDelete: z.boolean().default(true),
    }).prefault({}),
  }).optional(),
  /** Site-share configuration. */
  siteShare: z.object({
    enabled: z.boolean().default(true),
    publicHostSuffix: z.string().min(1).default('share.xopc.ai'),
    defaultTtlMs: z.number().int().min(60_000).max(604_800_000).default(86_400_000),
    maxTtlMs: z.number().int().min(60_000).max(2_592_000_000).default(2_592_000_000),
    maxActiveSites: z.number().int().min(1).max(1_000).default(50),
    static: z.object({
      enabled: z.boolean().default(true),
      maxRootDirSize: z.number().int().min(1_048_576).max(10_737_418_240).default(1_073_741_824),
      maxFileCount: z.number().int().min(1).max(100_000).default(20_000),
      rewriteEnabledByDefault: z.boolean().default(false),
    }).prefault({}),
    proxy: z.object({
      enabled: z.boolean().default(true),
      allowedUpstreamHosts: z.array(z.string().min(1)).default(['127.0.0.1', 'localhost', '::1']),
      allowedUpstreamPorts: z.array(z.number().int().min(1).max(65535)).default([3000, 3001, 4321, 5173, 8000, 8080, 8888, 9000]),
      forwardWebSocket: z.boolean().default(true),
      bodySizeLimit: z.number().int().min(0).max(1_073_741_824).default(52_428_800),
      requestTimeoutMs: z.number().int().min(1_000).max(600_000).default(30_000),
      wsIdleTimeoutMs: z.number().int().min(10_000).max(3_600_000).default(300_000),
      rewriteSetCookiePath: z.boolean().default(true),
    }).prefault({}),
  }).optional(),
  enableHotReload: z.boolean().optional(),
}).prefault({
  bind: 'loopback',
  port: 18790,
  auth: {},
  webchat: {},
  corsOrigins: [],
  skillsMarketplaceProvider: 'store',
  skillsStoreBaseUrl: 'https://store.xopc.ai',
});

/**
 * Configuration reload rules
 *
 * Every rule prefix is compile-time constrained to start with a real top-level
 * key of `Config`, preventing silent rule drift when config sections are renamed.
 */

import type { Config } from './schema.js';

export type ReloadKind = 'hot' | 'restart' | 'none';

export type ConfigRootSection = keyof Config & string;
export type ValidConfigReloadPrefix = ConfigRootSection | `${ConfigRootSection}.${string}`;

export interface ReloadRule {
  prefix: ValidConfigReloadPrefix;
  kind: ReloadKind;
  description?: string;
}

export interface ReloadPlan {
  changedPaths: string[];
  hotPaths: string[];
  restartPaths: string[];
  noopPaths: string[];
  requiresRestart: boolean;
  requiresHotReload: boolean;
}

export const BASE_RELOAD_RULES: ReloadRule[] = [
  // Models & provider connection settings - hot reload
  { prefix: 'providers', kind: 'hot', description: 'Model & capability provider URLs, regions, overrides' },
  { prefix: 'modelsDev', kind: 'hot', description: 'models.dev metadata toggle' },
  { prefix: 'modelCatalog', kind: 'hot', description: 'Model catalog refresh policy' },

  // Gateway - listener/transport/security settings require process restart
  { prefix: 'gateway.outboundProxy', kind: 'restart', description: 'Outbound HTTP proxy' },
  { prefix: 'gateway.bind', kind: 'restart', description: 'Gateway bind mode' },
  { prefix: 'gateway.customBindHost', kind: 'restart', description: 'Gateway custom bind host' },
  { prefix: 'gateway.port', kind: 'restart', description: 'Port number' },
  { prefix: 'gateway.mode', kind: 'restart', description: 'Gateway local/remote CLI mode' },
  { prefix: 'gateway.remote', kind: 'restart', description: 'Remote gateway CLI target' },
  { prefix: 'gateway.tailscale', kind: 'restart', description: 'Tailscale Serve/Funnel exposure' },
  { prefix: 'gateway.tls', kind: 'restart', description: 'Gateway native TLS' },
  { prefix: 'gateway.auth', kind: 'restart', description: 'Authentication settings' },
  { prefix: 'gateway.security', kind: 'restart', description: 'Gateway security policy' },
  { prefix: 'gateway.trustedProxies', kind: 'restart', description: 'Trusted reverse proxy CIDRs' },
  { prefix: 'gateway.allowRealIpFallback', kind: 'restart', description: 'Trusted-proxy X-Real-IP fallback' },
  { prefix: 'gateway.dangerouslyAllowHostHeaderOriginFallback', kind: 'restart', description: 'Host-header origin fallback' },
  { prefix: 'gateway.channelConnectDeferMode', kind: 'restart', description: 'Channel connect defer mode' },
  { prefix: 'gateway.channelConnectDeferIds', kind: 'restart', description: 'Explicit channel connect defer list' },
  { prefix: 'gateway.channelConnectDeferSkipIds', kind: 'restart', description: 'Channel connect defer skip list' },
  { prefix: 'gateway.share', kind: 'restart', description: 'File share policy' },
  { prefix: 'gateway.siteShare', kind: 'restart', description: 'Site share policy' },
  { prefix: 'gateway.skillsStoreBaseUrl', kind: 'restart', description: 'Skills marketplace API base URL' },
  { prefix: 'gateway.mcp', kind: 'restart', description: 'Gateway inbound MCP endpoint settings' },
  { prefix: 'gateway.mcpCallback', kind: 'restart', description: 'Gateway MCP callback settings' },
  // Gateway runtime-dynamic settings - hot reload
  { prefix: 'gateway.corsOrigins', kind: 'hot', description: 'CORS allowlist' },
  { prefix: 'gateway.publicUrl', kind: 'hot', description: 'Public gateway origin URL' },
  { prefix: 'gateway.composerPredictions', kind: 'hot', description: 'Composer predictions' },
  { prefix: 'gateway.webchat', kind: 'hot', description: 'Webchat presentation defaults' },
  { prefix: 'gateway.skillsMarketplaceProvider', kind: 'hot', description: 'Default skills marketplace provider' },
  { prefix: 'gateway.deviceProvidersEnabled', kind: 'hot', description: 'Device provider toggle' },
  { prefix: 'gateway.mobileMcpAllowStdio', kind: 'hot', description: 'Mobile stdio MCP toggle' },
  { prefix: 'gateway.enableHotReload', kind: 'hot', description: 'Hot reload toggle' },

  // Observability & runtime subsystems - hot reload
  { prefix: 'compliance', kind: 'hot', description: 'Compliance profile and AIGC labeling policy' },
  { prefix: 'observability', kind: 'hot', description: 'Tracing storage and export' },
  { prefix: 'channels', kind: 'hot', description: 'Channel plugin accounts and policies' },
  { prefix: 'tools', kind: 'hot', description: 'Tools and web search configuration' },
  { prefix: 'runtimeTools', kind: 'hot', description: 'Managed Node/Python/uv runtime preferences' },
  { prefix: 'mcp', kind: 'hot', description: 'MCP server definitions' },
  { prefix: 'connectors', kind: 'hot', description: 'Connector instance settings' },
  { prefix: 'tunnel', kind: 'hot', description: 'Tunnel broker and auto-start settings' },
  { prefix: 'userContext', kind: 'hot', description: 'User model, memory, and context planning' },
  { prefix: 'session', kind: 'hot', description: 'Session routing, reset, and storage policy' },
  { prefix: 'browser', kind: 'hot', description: 'Browser driver, observation, and security policy' },
  { prefix: 'workspace', kind: 'hot', description: 'Workspace import settings' },
  { prefix: 'messages', kind: 'hot', description: 'Message delivery and TTS settings' },
  { prefix: 'voice', kind: 'hot', description: 'Voice input and realtime settings' },
  { prefix: 'experimental', kind: 'hot', description: 'Experimental feature flags' },
  { prefix: 'update', kind: 'hot', description: 'Auto-update check policy' },
  { prefix: 'commands', kind: 'hot', description: 'In-chat command policy' },
  { prefix: 'platform', kind: 'restart', description: 'Platform mode (standalone / cloud)' },

  // Extension list toggles — require process restart unless handled via marketplace coordinator
  { prefix: 'extensions.enabled', kind: 'restart', description: 'Extension enable list (requires restart)' },
  { prefix: 'extensions.disabled', kind: 'restart', description: 'Extension disable list (requires restart)' },
  // Extension instance config — hot-reloaded via extension registerReload handlers
  { prefix: 'extensions', kind: 'hot', description: 'Extension configuration (hot-reloaded via extension handlers)' },
];

export function matchReloadRule(path: string): ReloadRule | null {
  const exact = BASE_RELOAD_RULES.find((r) => r.prefix === path);
  if (exact) return exact;
  const sorted = [...BASE_RELOAD_RULES].sort((a, b) => b.prefix.length - a.prefix.length);
  for (const rule of sorted) {
    if (path === rule.prefix || path.startsWith(`${rule.prefix}.`)) {
      return rule;
    }
  }
  return null;
}

export function buildReloadPlan(changedPaths: string[]): ReloadPlan {
  const plan: ReloadPlan = {
    changedPaths,
    hotPaths: [],
    restartPaths: [],
    noopPaths: [],
    requiresRestart: false,
    requiresHotReload: false,
  };

  for (const path of changedPaths) {
    const rule = matchReloadRule(path);
    if (!rule) {
      plan.restartPaths.push(path);
      plan.requiresRestart = true;
      continue;
    }

    switch (rule.kind) {
      case 'hot':
        plan.hotPaths.push(path);
        plan.requiresHotReload = true;
        break;
      case 'restart':
        plan.restartPaths.push(path);
        plan.requiresRestart = true;
        break;
      case 'none':
        plan.noopPaths.push(path);
        break;
    }
  }

  return plan;
}

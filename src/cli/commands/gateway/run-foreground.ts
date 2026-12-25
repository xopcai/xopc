import { dirname, join } from 'node:path';

import { loadDotenvIfAllowed } from '../../../config/loader.js';
import { installProcessDiagnostics } from '../../../infra/process-diagnostics.js';
import { FIRST_RUN_COMMAND } from '../../setup-guidance.js';

import type { CLIContext } from '../../registry.js';
import type { Config } from '../../../config/schema.js';

export type GatewayRunCliOptions = {
  bind?: string;
  port?: string | number;
  token?: string;
  tailscale?: string;
  tailscaleResetOnExit?: boolean;
  force?: boolean;
  hotReload?: boolean;
  foreground?: boolean;
};

async function ensureGatewayReady(
  configPath: string,
  workspacePath: string,
  port?: number,
): Promise<Config> {
  const { initWorkspace } = await import('../../utils/init-workspace.js');
  const result = await initWorkspace({
    configPath,
    workspacePath,
    gatewayPort: port,
    deferApplicationBootstrap: true,
  });

  if (result.configCreated || result.workspaceCreated) {
    console.log('');
    console.log('👋 Welcome to xopc! Running first-time setup before starting the gateway...');
    console.log('');
    console.log('✅ First-time setup complete!');
    console.log(`   Config:    ${configPath}`);
    console.log(`   Workspace: ${workspacePath}`);
    console.log(`   Token:     ${result.token.slice(0, 8)}...${result.token.slice(-8)}`);
    console.log('');
    console.log(`💡 Tip: run \`${FIRST_RUN_COMMAND}\` to configure a model and start locally.`);
    console.log('');
  }
  return result.config;
}

export async function runGatewayFromCliOptions(
  options: GatewayRunCliOptions,
  ctx: CLIContext,
): Promise<void> {
  installProcessDiagnostics(process.env.XOPC_GATEWAY_DIAGNOSTIC_PATH
    ?? join(process.env.XOPC_LOG_DIR ?? join(dirname(ctx.configPath), 'logs'), 'gateway-process.log'));
  loadDotenvIfAllowed();

  const tailscaleModes = new Set(['off', 'serve', 'funnel']);
  const tailscaleRaw =
    typeof options.tailscale === 'string' ? options.tailscale.trim().toLowerCase() : undefined;
  const tailscaleOverride =
    tailscaleRaw && tailscaleModes.has(tailscaleRaw)
      ? (tailscaleRaw as 'off' | 'serve' | 'funnel')
      : undefined;
  if (tailscaleRaw && !tailscaleOverride) {
    console.error(`Invalid --tailscale mode "${tailscaleRaw}". Use: off, serve, funnel.`);
    process.exit(1);
  }

  if (tailscaleOverride && tailscaleOverride !== 'off') {
    process.env.XOPC_GATEWAY_TAILSCALE_MODE = tailscaleOverride;
  }
  if (options.tailscaleResetOnExit === true) {
    process.env.XOPC_GATEWAY_TAILSCALE_RESET_ON_EXIT = '1';
  }

  const [{ resolveConfigPath }, { runGatewayLoop }, gatewayPorts, { resolveGatewayListenPlan }] = await Promise.all([
    import('../../../config/paths.js'),
    import('../../../gateway/run-loop.js'),
    import('../../../gateway/ports.js'),
    import('../../../gateway/listen.js'),
  ]);
  const { checkPortAvailable, forceFreePortAndWait } = gatewayPorts;

  const bindFromFlagRaw =
    typeof options.bind === 'string' && options.bind.trim().length > 0
      ? options.bind.trim().toLowerCase()
      : undefined;
  const bindModes = new Set(['auto', 'loopback', 'lan', 'tailnet', 'custom']);
  const bindFromFlag = bindFromFlagRaw && bindModes.has(bindFromFlagRaw)
    ? (bindFromFlagRaw as import('../../../config/schema.js').GatewayBindMode)
    : undefined;
  if (bindFromFlagRaw && !bindFromFlag) {
    console.error(`Invalid --bind mode "${bindFromFlagRaw}". Use: loopback, lan, auto, custom, tailnet.`);
    process.exit(1);
  }

  const portRaw = options.port;
  const portFromFlag =
    portRaw !== undefined && portRaw !== null && String(portRaw).trim().length > 0
      ? parseInt(String(portRaw), 10)
      : undefined;

  const explicitPort = portFromFlag !== undefined && Number.isFinite(portFromFlag) ? portFromFlag : undefined;
  const effectiveConfig = await ensureGatewayReady(ctx.configPath, ctx.workspacePath, explicitPort);
  const listenPlan = resolveGatewayListenPlan({
    cfg: effectiveConfig,
    bindOverride: bindFromFlag,
  });
  const bindHost = listenPlan.bindHost;
  const configuredPort = effectiveConfig.gateway.port;
  if (
    explicitPort === undefined
    && (process.env.XOPC_ALLOW_GATEWAY_FALLBACK === '0' || process.env.XOPC_ENV === 'dev')
    && (typeof configuredPort !== 'number' || configuredPort === 18790)
  ) {
    console.error(
      `Gateway refused to start in dev mode: gateway.port in ${ctx.configPath} must be a non-production port. `
      + 'Run `pnpm run dev:init`.',
    );
    process.exit(1);
  }
  const port = explicitPort ?? configuredPort ?? 18790;
  const [{ resolveGatewayAuth, assertGatewayAuthConfigured }, { assertGatewayRuntimeConfig }] = await Promise.all([
    import('../../../gateway/auth.js'),
    import('../../../gateway/runtime-config.js'),
  ]);

  let auth = resolveGatewayAuth({ authConfig: effectiveConfig.gateway?.auth });
  if (typeof options.token === 'string' && options.token.trim().length > 0) {
    auth = { mode: 'token', token: options.token.trim() };
    process.env.XOPC_GATEWAY_TOKEN = auth.token;
  }
  try {
    assertGatewayAuthConfigured(auth);
    assertGatewayRuntimeConfig({
      cfg: effectiveConfig,
      auth,
      bindOverride: bindFromFlag,
      port,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Gateway refused to start: ${message}`);
    process.exit(1);
  }

  if (options.force) {
    try {
      const result = await forceFreePortAndWait(port, {
        timeoutMs: 2000,
        sigtermTimeoutMs: 700,
      });
      if (result.killed.length > 0) {
        console.log(`Force killed ${result.killed.length} process(es) on port ${port}`);
        if (result.escalatedToSigkill) {
          console.log('Escalated to SIGKILL');
        }
      }
    } catch (err) {
      console.error(`Failed to free port ${port}: ${String(err)}`);
      process.exit(1);
    }
  }

  const portAvailable = await checkPortAvailable(port, bindHost);
  if (!portAvailable) {
    console.error(`Port ${port} is already in use. Use --force to kill existing process.`);
    process.exit(1);
  }

  console.log('🚀 Starting xopc gateway...');
  console.log(`   Bind: ${listenPlan.bindMode} (${bindHost})`);
  console.log(`   Port: ${port}`);
  console.log('');
  console.log('Press Ctrl+C to stop');
  console.log('');

  await runGatewayLoop({
    configPath: ctx.configPath || resolveConfigPath(),
    validatedConfig: effectiveConfig,
    port,
    start: async () => {
      const { GatewayServer } = await import('../../../gateway/server.js');
      const server = new GatewayServer({
        bindHost: listenPlan.bindHost,
        bind: listenPlan.bindMode,
        customBindHost: listenPlan.customBindHost,
        port,
        token: options.token || effectiveConfig.gateway.auth?.token,
        verbose: ctx.isVerbose,
        configPath: ctx.configPath,
        enableHotReload: options.hotReload,
      });
      await server.start();

      const displayHost = bindHost === '0.0.0.0' ? 'localhost' : bindHost;
      const token = auth.mode === 'token' ? auth.token : undefined;
      console.log('✅ Gateway started');
      console.log(`   URL: http://${displayHost}:${port}`);
      if (token) {
        console.log(`   Token: ${token.slice(0, 8)}...${token.slice(-8)}`);
      }
      console.log('');

      return server;
    },
  });
}

import { resolveGatewayAuth } from '../../gateway/auth.js';
import { requireTunnelGatewayToken } from '../../tunnel/auth-policy.js';
import { Command } from 'commander';

import { loadConfig, saveConfig } from '../../config/index.js';
import { resolveGatewayLocalClientHost } from '../../config/gateway-bind.js';
import { createLogger } from '../../utils/logger.js';
import {
  hasValidTunnelConsent,
  TUNNEL_RISK_SUMMARY_LINES,
  TunnelConsentError,
} from '../../tunnel/consent.js';
import { ensureFrpcBinary } from '../../tunnel/index.js';
import { applyTunnelConsentToConfig, mergeTunnelConfigPatch } from '../../tunnel/tunnel-config.js';
import { loadTunnelState } from '../../tunnel/tunnel-state.js';
import { formatExamples, register, type CLIContext } from '../registry.js';
import { requireDestructiveConfirmation } from '../utils/agent-cli.js';

const log = createLogger('TunnelCommand');

function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

function resolveGatewayToken(config: ReturnType<typeof loadConfig>): string {
  requireTunnelGatewayToken(resolveGatewayAuth({ authConfig: config.gateway.auth }));
  const fromEnv = process.env.XOPC_GATEWAY_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const token = config.gateway.auth?.token?.trim();
  if (token) return token;
  throw new Error('Gateway token not configured. Set gateway.auth.token or XOPC_GATEWAY_TOKEN.');
}

async function requestTunnelGateway<T>(
  config: ReturnType<typeof loadConfig>, operation: 'status' | 'consent' | 'start' | 'stop', body?: object,
): Promise<T> {
  const host = resolveGatewayLocalClientHost(config);
  const authority = host.includes(':') ? `[${host}]` : host;
  const port = config.gateway.port ?? 18790;
  const token = resolveGatewayToken(config);
  const response = await fetch(`http://${authority}:${port}/api/tunnel/${operation}`, {
    method: operation === 'status' ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: operation === 'status' ? undefined : JSON.stringify(body ?? {}),
    redirect: 'error', signal: AbortSignal.timeout(300_000),
  }).catch((cause) => { throw new Error(`Cannot reach the local Gateway at ${authority}:${port}.`, { cause }); });
  const payload = await response.json() as T & { error?: string | { message?: string } };
  if (!response.ok) {
    const error = typeof payload.error === 'string' ? payload.error : payload.error?.message;
    throw new Error(error ?? `Gateway returned HTTP ${response.status}`);
  }
  return payload;
}

async function ensureCliTunnelConsent(
  ctx: CLIContext,
  opts: { acceptRisk?: boolean; yes?: boolean },
  record = async (config: ReturnType<typeof loadConfig>) => {
    applyTunnelConsentToConfig(config);
    await saveConfig(config, ctx.configPath);
  },
): Promise<void> {
  const config = loadConfig(ctx.configPath);
  if (hasValidTunnelConsent(config)) return;

  if (opts.acceptRisk) {
    await record(config);
    return;
  }

  if (opts.yes) {
    throw new TunnelConsentError(
      'Security consent not recorded. Run without --yes and confirm, or pass --accept-risk after reading the risks.',
    );
  }

  if (!isInteractive()) {
    throw new TunnelConsentError(
      'Security consent required. Run interactively, use --accept-risk, or accept in gateway settings.',
    );
  }

  const { confirm } = await import('@inquirer/prompts');
  console.log('');
  console.log('⚠️  Remote access security notice');
  for (const line of TUNNEL_RISK_SUMMARY_LINES) {
    console.log(`   • ${line}`);
  }
  console.log('');
  const accepted = await confirm({
    message: 'I understand these risks and want to enable remote access',
    default: false,
  });
  if (!accepted) {
    throw new TunnelConsentError('Remote access not started (consent declined).');
  }
  await record(config);
}

async function readTunnelRegistrationSecretFromCli(opts: {
  secretArg?: string;
  stdin?: boolean;
}): Promise<string> {
  const fromArg = opts.secretArg?.trim();
  if (fromArg) return fromArg;

  if (opts.stdin) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
    }
    const value = Buffer.concat(chunks).toString('utf8').trim();
    if (!value) {
      throw new Error('Empty registration secret from stdin.');
    }
    return value;
  }

  if (isInteractive()) {
    const { password } = await import('@inquirer/prompts');
    const value = await password({
      message: 'Tunnel broker registration secret',
      mask: '*',
    });
    if (!value?.trim()) {
      throw new Error('Registration secret is required.');
    }
    return value.trim();
  }

  throw new Error(
    'Provide the secret as an argument, pass --stdin, or run in an interactive terminal.',
  );
}

async function saveTunnelRegistrationSecret(ctx: CLIContext, secret: string): Promise<void> {
  const config = loadConfig(ctx.configPath);
  const result = mergeTunnelConfigPatch(config, { registrationSecret: secret });
  if (result.ok === false) {
    throw new Error(result.message);
  }
  await saveConfig(config, ctx.configPath);
}

function createTunnelCommand(ctx: CLIContext): Command {
  const cmd = new Command('tunnel')
    .description('Manage FRP remote access tunnel')
    .addHelpText(
      'after',
      formatExamples([
        'xopc tunnel start',
        'xopc tunnel start --accept-risk',
        'xopc tunnel stop',
        'xopc tunnel status',
        'xopc tunnel consent',
        'xopc tunnel prefetch',
        'xopc tunnel secret set',
        'xopc tunnel secret set --stdin',
      ]),
    );

  cmd
    .command('prefetch')
    .description('Download frpc to the state bin directory without starting the tunnel')
    .action(async () => {
      try {
        const path = await ensureFrpcBinary({
          onProgress: (progress) => {
            if (!process.stderr.isTTY) return;
            if (progress.phase === 'extracting') {
              process.stderr.write('\rExtracting frpc…   \n');
              return;
            }
            if (progress.percent != null) {
              process.stderr.write(`\rDownloading frpc… ${progress.percent}%`);
            } else if (progress.bytesReceived != null) {
              process.stderr.write(`\rDownloading frpc… ${progress.bytesReceived} bytes`);
            }
          },
        });
        if (process.stderr.isTTY) process.stderr.write('\n');
        console.log(`frpc ready at ${path}`);
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.error({ err }, `frpc prefetch failed: ${em}`);
        process.exit(1);
      }
    });

  cmd
    .command('consent')
    .description('Record acceptance of the remote access security notice')
    .option('--accept-risk', 'Non-interactive: record consent without prompts')
    .action(async (opts: { acceptRisk?: boolean }) => {
      await ensureCliTunnelConsent(ctx, { acceptRisk: opts.acceptRisk, yes: false });
      console.log('Tunnel security consent recorded.');
    });

  const secretCmd = cmd.command('secret').description('Manage tunnel broker registration secret in config');

  secretCmd
    .command('set')
    .description('Save tunnel.registrationSecret to xopc.json')
    .argument('[secret]', 'Registration secret (prompts securely when omitted in a TTY)')
    .option('--stdin', 'Read secret from stdin (single line, trimmed)')
    .action(async (secretArg: string | undefined, opts: { stdin?: boolean }) => {
      try {
        const secret = await readTunnelRegistrationSecretFromCli({
          secretArg,
          stdin: opts.stdin,
        });
        await saveTunnelRegistrationSecret(ctx, secret);
        console.log(`Saved tunnel registration secret to ${ctx.configPath}.`);
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.error({ err, phase: 'tunnel_secret_set' }, `Tunnel secret set failed: ${em}`);
        console.error(em);
        process.exit(1);
      }
    });

  cmd
    .command('start')
    .description('Register tunnel, start frpc, print connection info')
    .option('--yes', 'Skip interactive consent prompt when consent is already recorded')
    .option(
      '--accept-risk',
      'Record security consent and start (non-interactive; read risks in docs/tunnel-security.md first)',
    )
    .action(async (opts: { yes?: boolean; acceptRisk?: boolean }) => {
      const config = loadConfig(ctx.configPath);
      try {
        const running = await requestTunnelGateway<{ consent?: { valid: boolean } }>(config, 'status');
        if (!running.consent?.valid) {
          const record = async () => { await requestTunnelGateway(config, 'consent'); };
          if (hasValidTunnelConsent(config)) await record();
          else await ensureCliTunnelConsent(ctx, opts, record);
        }
        console.log('🚀 Starting tunnel...');
        const status = await requestTunnelGateway<{ publicUrl?: string }>(config, 'start');
        console.log('');
        console.log('✅ Tunnel is active');
        if (status.publicUrl) console.log(`   URL: ${status.publicUrl}`);
        console.log('');
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        log.error({ err }, `Tunnel start failed: ${em}`);
        process.exit(1);
      }
    });

  cmd
    .command('stop')
    .description('Stop frpc (keeps broker registration for stable subdomain)')
    .option(
      '--release',
      'Deregister from broker and clear saved subdomain (next start gets a new public URL)',
    )
    .option('--yes', 'Skip confirmation when using --release')
    .action(async (opts: { release?: boolean; yes?: boolean }) => {
      if (opts.release) {
        const check = await requireDestructiveConfirmation({
          action: 'release tunnel broker registration and revoke public subdomain',
          message:
            'Release will revoke the public URL and subdomain on the broker. Continue?',
          confirmed: opts.yes === true,
          confirmFlag: '--yes',
        });
        if (!check.confirmed) return;
      }
      const { released } = await requestTunnelGateway<{ released: boolean }>(loadConfig(ctx.configPath), 'stop', { release: opts.release === true });
      console.log(released ? 'Tunnel stopped and broker registration released.' : 'Tunnel stopped.');
    });

  cmd
    .command('status')
    .description('Show tunnel status')
    .action(async () => {
      const config = loadConfig(ctx.configPath);
      const status = await requestTunnelGateway<object>(config, 'status');
      const persisted = loadTunnelState();
      console.log(
        JSON.stringify(
          {
            ...status,
            persistedSubdomain: persisted?.subdomain ?? null,
            consentValid: hasValidTunnelConsent(config),
          },
          null,
          2,
        ),
      );
    });

  cmd
    .command('broker')
    .description('Self-hosted FRP broker helpers')
    .addCommand(
      new Command('init')
        .description('Print a starter frps + broker configuration template')
        .option('--domain <domain>', 'Public domain for frps', 'tunnel.example.com')
        .action((opts) => {
          const domain = String(opts.domain ?? 'tunnel.example.com');
          console.log(`# Self-hosted FRP broker sketch for ${domain}`);
          console.log('# 1. Run frps with vhost HTTP/HTTPS and a registration token');
          console.log(`# 2. Point tunnel.brokerUrl to https://${domain}/api`);
          console.log('# 3. Save the broker registration key as tunnel.registrationSecret');
          console.log('');
          console.log(JSON.stringify({
            frps: {
              bindPort: 7000,
              vhostHTTPPort: 8080,
              subdomainHost: domain,
            },
            broker: {
              apiUrl: `https://${domain}/api`,
              registrationSecretConfig: 'tunnel.registrationSecret',
            },
          }, null, 2));
        }),
    );

  return cmd;
}

register({
  id: 'tunnel',
  name: 'tunnel',
  description: 'FRP remote access tunnel',
  factory: createTunnelCommand,
  metadata: {
    category: 'runtime',
    examples: ['xopc tunnel start', 'xopc tunnel status', 'xopc tunnel secret set'],
  },
});

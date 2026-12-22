#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DEV_GATEWAY_PORT,
  PRODUCTION_GATEWAY_PORT,
  assertNotProductionPath,
  buildDevEnvironment,
  isTcpPortFree,
  readDevConfigSnapshot,
  readDevGatewayIdentityFromDb,
  resolveDevGatewayTarget,
  resolveProductionStateDir,
  verifyLiveDevGatewayIdentity,
} from './dev-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function runChild(command, args, env, cwd = repoRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: 'inherit',
    });
    const forwardSignal = (signal) => {
      if (child.exitCode === null && !child.killed) {
        child.kill(signal);
      }
    };
    const onSigInt = () => forwardSignal('SIGINT');
    const onSigTerm = () => forwardSignal('SIGTERM');
    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);
    const cleanup = () => {
      process.off('SIGINT', onSigInt);
      process.off('SIGTERM', onSigTerm);
    };
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('exit', (code, signal) => {
      cleanup();
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      resolve(code ?? 0);
    });
  });
}

function findFlagValue(args, flagName) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === flagName && i + 1 < args.length) return args[i + 1];
    if (arg?.startsWith(`${flagName}=`)) return arg.slice(flagName.length + 1);
  }
  return undefined;
}

function validateCliArgsForDev(args) {
  const explicitConfig = findFlagValue(args, '--config') ?? findFlagValue(args, '-c');
  if (explicitConfig && process.env.XOPC_ALLOW_PROD_STATE !== '1') {
    assertNotProductionPath(explicitConfig, '--config');
  }
  const explicitWorkspace = findFlagValue(args, '--workspace') ?? findFlagValue(args, '-w');
  if (explicitWorkspace && process.env.XOPC_ALLOW_PROD_STATE !== '1') {
    assertNotProductionPath(explicitWorkspace, '--workspace');
  }
}

function printDevBanner(paths, gatewayOrigin, args = []) {
  if (process.env.XOPC_DEV_QUIET === '1') return;
  if (args.includes('--json')) return;
  const target = gatewayOrigin ? ` gateway=${gatewayOrigin}` : '';
  console.error(`[xopc-dev] state=${paths.stateDir}${target}`);
}

function findLiveGatewayLockOwner(lockPath, configPath) {
  if (!fs.existsSync(lockPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (typeof parsed?.pid !== 'number' || parsed?.configPath !== configPath) return null;
    process.kill(parsed.pid, 0);
    return parsed.pid;
  } catch {
    return null;
  }
}

async function handleInit(args) {
  const { env, paths } = buildDevEnvironment(process.env);
  fs.mkdirSync(paths.stateDir, { recursive: true });

  const before = readDevConfigSnapshot(paths.configPath);
  if (before.exists && before.error) {
    console.error(`[xopc-dev] Existing dev config is invalid JSON (${paths.configPath}): ${before.error}`);
    process.exit(1);
  }

  if (before.exists && before.port === PRODUCTION_GATEWAY_PORT) {
    const lockHash = (await import('node:crypto'))
      .createHash('sha256')
      .update(paths.configPath)
      .digest('hex')
      .slice(0, 8);
    const lockCandidates = [
      path.join(paths.stateDir, 'locks', `gateway.${lockHash}.lock`),
      path.join(resolveProductionStateDir(process.env), 'locks', `gateway.${lockHash}.lock`),
    ];
    for (const candidate of lockCandidates) {
      const ownerPid = findLiveGatewayLockOwner(candidate, paths.configPath);
      if (ownerPid !== null) {
        console.error(
          `[xopc-dev] Refusing to migrate port ${PRODUCTION_GATEWAY_PORT} -> ${DEFAULT_DEV_GATEWAY_PORT}: `
          + `dev Gateway process (pid ${ownerPid}) holds lock ${candidate}. Stop it first.`,
        );
        process.exit(1);
      }
    }
    const backupPath = `${paths.configPath}.pre-dev-port-${Date.now()}.bak`;
    fs.copyFileSync(paths.configPath, backupPath);
    const updated = {
      ...before.config,
      gateway: {
        ...before.config?.gateway,
        port: DEFAULT_DEV_GATEWAY_PORT,
      },
    };
    fs.writeFileSync(paths.configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    console.error(
      `[xopc-dev] Migrated dev gateway.port from ${PRODUCTION_GATEWAY_PORT} to ${DEFAULT_DEV_GATEWAY_PORT} `
      + `(backup: ${backupPath})`,
    );
  }

  const exitCode = await runChild(
    process.execPath,
    ['--import', 'tsx/esm', path.join(repoRoot, 'src/cli/bin.ts'), 'init', ...args],
    env,
  );
  if (exitCode !== 0) process.exit(exitCode);

  const after = readDevConfigSnapshot(paths.configPath);
  if (!after.exists || !after.config) {
    console.error(`[xopc-dev] Initialization did not create ${paths.configPath}.`);
    process.exit(1);
  }

  let needsWrite = false;
  const nextConfig = {
    ...after.config,
    gateway: {
      ...after.config.gateway,
    },
  };

  if (!after.port || after.port === PRODUCTION_GATEWAY_PORT) {
    nextConfig.gateway.port = DEFAULT_DEV_GATEWAY_PORT;
    needsWrite = true;
  }

  if (!after.token) {
    const cryptoMod = await import('node:crypto');
    nextConfig.gateway.auth = {
      ...nextConfig.gateway.auth,
      mode: 'token',
      token: cryptoMod.randomBytes(24).toString('hex'),
    };
    needsWrite = true;
  }

  if (needsWrite) {
    if (before.exists && fs.existsSync(paths.configPath)) {
      const backupPath = `${paths.configPath}.bak`;
      try {
        fs.copyFileSync(paths.configPath, backupPath);
      } catch {
        /* best-effort */
      }
    }
    fs.writeFileSync(paths.configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8');
  }

  const target = resolveDevGatewayTarget({ stateDir: paths.stateDir, env });
  const identity = readDevGatewayIdentityFromDb(paths.stateDir);
  console.log('');
  console.log('xopc-dev environment ready:');
  console.log(`  State dir:   ${paths.stateDir}`);
  console.log(`  Config path: ${paths.configPath}`);
  console.log(`  Gateway URL: ${target.origin}`);
  if (identity) {
    console.log(`  Gateway ID:  ${identity.gatewayId}`);
  }
  console.log('  Credentials: stored locally (not printed)');
}

async function handleGateway(args) {
  const { env, paths } = buildDevEnvironment(process.env);
  const target = resolveDevGatewayTarget({ stateDir: paths.stateDir, env });
  const explicitPort = findFlagValue(args, '--port');
  const listenPort = explicitPort ? Number.parseInt(explicitPort, 10) : target.port;

  if (listenPort === PRODUCTION_GATEWAY_PORT) {
    console.error(
      `[xopc-dev] Refusing to start dev Gateway on reserved production port ${PRODUCTION_GATEWAY_PORT}. `
      + `Update gateway.port in ${paths.configPath} or run \`pnpm run dev:init\`.`,
    );
    process.exit(1);
  }

  if (!args.includes('--force')) {
    const free = await isTcpPortFree(listenPort, '127.0.0.1');
    if (!free) {
      console.error(
        `[xopc-dev] Port ${listenPort} is already in use. `
        + `Choose another port in ${paths.configPath} (gateway.port) or stop the conflicting process.`,
      );
      process.exit(1);
    }
  }

  printDevBanner(paths, `http://127.0.0.1:${listenPort}`, args);
  const exitCode = await runChild(
    process.execPath,
    ['--import', 'tsx/esm', path.join(repoRoot, 'src/cli/bin.ts'), 'gateway', ...args],
    env,
  );
  process.exit(exitCode);
}

async function prepareUiDevEnv(baseEnv) {
  const { env, paths } = buildDevEnvironment(baseEnv);
  const target = resolveDevGatewayTarget({ stateDir: paths.stateDir, env });
  const identity = readDevGatewayIdentityFromDb(paths.stateDir);

  if (identity) {
    const verification = await verifyLiveDevGatewayIdentity({
      origin: target.origin,
      token: target.token,
      expectedGatewayId: identity.gatewayId,
      expectedPublicKeyPem: identity.publicKeyPem,
      timeoutMs: 2000,
    });
    if (!verification.ok && verification.reason !== 'unreachable') {
      console.error(
        `[xopc-dev] Refusing to connect UI to ${target.origin}: ${verification.reason} (${verification.detail}).`,
      );
      process.exit(1);
    }
    if (!verification.ok && verification.reason === 'unreachable') {
      console.error(
        `[xopc-dev] Dev Gateway at ${target.origin} is currently unavailable. `
        + 'Start it with `pnpm run dev:gateway`.',
      );
    }
    env.XOPC_DEV_EXPECTED_GATEWAY_ID = identity.gatewayId;
    env.VITE_XOPC_DEV_EXPECTED_GATEWAY_ID = identity.gatewayId;
  }

  env.VITE_XOPC_GATEWAY_TARGET = target.origin;
  return { env, paths, target, identity };
}

async function handleWeb(args) {
  const { env, paths, target } = await prepareUiDevEnv(process.env);
  printDevBanner(paths, target.origin, args);
  const exitCode = await runChild('pnpm', ['-C', 'web', 'run', 'dev', ...args], env);
  process.exit(exitCode);
}

async function handleElectron(args) {
  const { env, paths, target } = await prepareUiDevEnv(process.env);
  printDevBanner(paths, target.origin, args);

  const nativeExit = await runChild('pnpm', ['run', 'electron:native:build'], env);
  if (nativeExit !== 0) process.exit(nativeExit);

  const electronEnv = {
    ...env,
    ELECTRON_ENTRY: 'out/main/index.js',
  };
  const exitCode = await runChild(
    process.execPath,
    [path.join(repoRoot, 'node_modules/electron-vite/bin/electron-vite.js'), 'dev', ...args],
    electronEnv,
  );
  process.exit(exitCode);
}

async function handleCli(args, built = false) {
  validateCliArgsForDev(args);
  const { env, paths } = buildDevEnvironment(process.env);
  const snapshot = readDevConfigSnapshot(paths.configPath);
  const origin = snapshot.port ? `http://127.0.0.1:${snapshot.port}` : undefined;
  printDevBanner(paths, origin, args);

  if (built) {
    const builtEntry = path.join(repoRoot, 'dist/src/cli/bin.js');
    if (!fs.existsSync(builtEntry)) {
      console.error(`[xopc-dev] Built CLI not found at ${builtEntry}. Run \`pnpm run build:node\` first.`);
      process.exit(1);
    }
    const exitCode = await runChild(process.execPath, [builtEntry, ...args], env);
    process.exit(exitCode);
  }

  const exitCode = await runChild(
    process.execPath,
    ['--import', 'tsx/esm', path.join(repoRoot, 'src/cli/bin.ts'), ...args],
    env,
  );
  process.exit(exitCode);
}

async function handleExec(args) {
  if (args.length === 0) {
    console.error('Usage: pnpm run dev:exec -- <script> [args...]');
    process.exit(1);
  }
  const { env, paths } = buildDevEnvironment(process.env);
  const snapshot = readDevConfigSnapshot(paths.configPath);
  printDevBanner(paths, snapshot.port ? `http://127.0.0.1:${snapshot.port}` : undefined, args);
  const exitCode = await runChild(process.execPath, ['--import', 'tsx/esm', ...args], env);
  process.exit(exitCode);
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  const args = rest[0] === '--' ? rest.slice(1) : rest;

  try {
    switch (mode) {
      case 'init':
        await handleInit(args);
        break;
      case 'gateway':
        await handleGateway(args);
        break;
      case 'cli':
        await handleCli(args, false);
        break;
      case 'start':
        await handleCli(args, true);
        break;
      case 'exec':
        await handleExec(args);
        break;
      case 'web':
        await handleWeb(args);
        break;
      case 'electron':
        await handleElectron(args);
        break;
      default:
        console.error(
          `Unknown dev launcher mode "${mode ?? ''}". Use: init | gateway | cli | start | exec | web | electron`,
        );
        process.exit(1);
    }
  } catch (error) {
    console.error(`[xopc-dev] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

await main();

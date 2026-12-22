/**
 * Install Plan Builder - Build gateway installation configuration
 *
 * Aligned with OpenClaw: adds XOPC_SERVICE_VERSION, StandardOut/ErrorPath,
 * supports binary runtime detection, and --foreground arg passing.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfigPath, resolveStateDir } from '../config/paths.js';
import { resolveLogDir as resolveGatewayLogDir } from '../utils/logger/config.js';
import { createLogger } from '../utils/logger.js';
import { SERVICE_VERSION_ENV_KEY, formatGatewayServiceDescription } from './constants.js';
import { PACKAGE_VERSION } from '../package-version.js';
import type { GatewayServiceInstallArgs, GatewayServiceEnv } from './types.js';

const log = createLogger('InstallPlan');

export interface InstallPlan {
  programArguments: string[];
  workingDirectory: string;
  environment: Record<string, string>;
  description: string;
}

// ─── Path Resolution ───

function resolveDefaultConfigPath(): string {
  const envConfig = process.env.XOPC_CONFIG_PATH || process.env.XOPC_CONFIG;
  if (envConfig) return envConfig;
  return resolveConfigPath();
}

function resolveDefaultWorkspace(): string {
  const envWorkspace = process.env.XOPC_WORKSPACE;
  if (envWorkspace) return envWorkspace;
  return path.join(resolveStateDir(), 'workspace');
}

function resolveLogDir(): string {
  return resolveGatewayLogDir();
}

// ─── Binary Detection ───

function isSEABinary(): boolean {
  // Node.js SEA (Single Executable Application) detection
  return !!(process as NodeJS.Process & { pkg?: unknown }).pkg ||
    process.execPath.endsWith('xopc') ||
    process.execPath.endsWith('xopc.exe');
}

function resolveEntryPoint(): string {
  if (isSEABinary()) {
    return process.execPath;
  }
  // Must match package.json "bin" in built packages, while source/dev runs use bin.ts.
  // index.js only exports runCli and exits immediately when executed directly.
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const sourceEntryPoint = path.join(thisDir, '..', 'cli', 'bin.ts');
  if (existsSync(sourceEntryPoint)) {
    return sourceEntryPoint;
  }
  return path.join(thisDir, '..', 'cli', 'bin.js');
}

function resolveServiceNodeArgs(): string[] {
  const serviceNodeArgs: string[] = [];
  const skipValueFlags = new Set(['-e', '--eval', '-p', '--print', '--test-name-pattern']);

  for (let index = 0; index < process.execArgv.length; index += 1) {
    const arg = process.execArgv[index];
    if (!arg) continue;
    if (arg.startsWith('--inspect') || arg.startsWith('--debug')) continue;
    if (skipValueFlags.has(arg)) {
      index += 1;
      continue;
    }
    if ([...skipValueFlags].some((flag) => arg.startsWith(`${flag}=`))) continue;
    serviceNodeArgs.push(arg);
  }

  return serviceNodeArgs;
}

// ─── Plan Builder ───

export function buildGatewayInstallPlan(params: {
  port: number;
  bind?: import('../config/schema.js').GatewayBindMode;
  token?: string;
  env?: GatewayServiceEnv;
  runtime?: 'node' | 'binary';
  version?: string;
}): InstallPlan {
  const configPath = resolveDefaultConfigPath();
  const workspace = resolveDefaultWorkspace();
  const version = params.version || PACKAGE_VERSION;

  // Determine program + arguments
  let programArguments: string[];

  if (params.runtime === 'binary' || isSEABinary()) {
    // SEA binary: direct execution
    const binaryPath = process.execPath;
    programArguments = [binaryPath, 'gateway', '--foreground', '--port', params.port.toString()];
  } else {
    // Node.js runtime
    const nodeArgs = resolveServiceNodeArgs();
    const entryPoint = resolveEntryPoint();
    programArguments = [
      process.execPath,
      ...nodeArgs,
      entryPoint,
      'gateway',
      '--foreground',
      '--port', params.port.toString(),
    ];
  }

  if (params.bind && params.bind !== 'loopback') {
    programArguments.push('--bind', params.bind);
  }

  // Build environment
  const environment: Record<string, string> = {
    XOPC_CONFIG: configPath,
    XOPC_WORKSPACE: workspace,
    XOPC_LOG_LEVEL: process.env.XOPC_LOG_LEVEL || 'info',
    XOPC_LOG_FILE: 'true',
    XOPC_LOG_CONSOLE: 'false',
    XOPC_LOG_DIR: resolveLogDir(),
    [SERVICE_VERSION_ENV_KEY]: version,
    XOPC_SERVICE_MARKER: '1',
  };

  if (params.token) {
    environment.XOPC_GATEWAY_TOKEN = params.token;
  }

  // Copy relevant API key env vars
  const relevantEnvVars = [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GOOGLE_API_KEY',
    'BRAVE_API_KEY',
    'DASHSCOPE_API_KEY',
    'XOPC_LOG_RETENTION_DAYS',
  ];

  for (const key of relevantEnvVars) {
    if (process.env[key]) {
      environment[key] = process.env[key]!;
    }
  }

  // Add custom env from params (non-XOPC keys only; XOPC keys already handled)
  if (params.env) {
    for (const [key, value] of Object.entries(params.env)) {
      if (value !== undefined && !key.startsWith('XOPC_')) {
        environment[key] = value;
      }
    }
  }

  // Service description
  const profile = params.env?.XOPC_PROFILE?.trim() || undefined;
  const description = formatGatewayServiceDescription({ profile, version });

  log.info({
    programArguments: programArguments.slice(0, 3),
    envKeys: Object.keys(environment),
    version,
  }, 'Built gateway install plan');

  return {
    programArguments,
    workingDirectory: path.dirname(configPath),
    environment,
    description,
  };
}

// ─── Install Args Builder ───

export function buildGatewayInstallArgs(params: {
  port: number;
  bind?: import('../config/schema.js').GatewayBindMode;
  token?: string;
  env?: GatewayServiceEnv;
  runtime?: 'node' | 'binary';
  version?: string;
}): GatewayServiceInstallArgs {
  const plan = buildGatewayInstallPlan(params);

  return {
    env: params.env || process.env,
    programArguments: plan.programArguments,
    workingDirectory: plan.workingDirectory,
    environment: plan.environment,
    description: plan.description,
  };
}

// ─── Validation ───

/** Check if the program in an install plan still exists on disk */
export function validateInstallPlanProgram(programArguments: string[]): boolean {
  if (programArguments.length === 0) return false;
  const program = programArguments[0];
  return existsSync(program);
}

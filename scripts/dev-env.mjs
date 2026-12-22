import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_DEV_GATEWAY_PORT = 18791;
export const PRODUCTION_GATEWAY_PORT = 18790;
export const DEV_BROWSER_NATIVE_HOST_NAME = 'ai.xopc.browser.dev';

/** Cross-environment connection and path variables stripped before applying dev values. */
export const CROSS_ENV_STRIP_KEYS = [
  'XOPC_HOME',
  'XOPC_PROFILE',
  'XOPC_STATE_DIR',
  'XOPC_CONFIG',
  'XOPC_CONFIG_PATH',
  'XOPC_WORKSPACE',
  'XOPC_LOG_DIR',
  'XOPC_CREDENTIALS_DIR',
  'PI_CODING_AGENT_DIR',
  'XOPC_ELECTRON_USER_DATA_DIR',
  'XOPC_GATEWAY_URL',
  'XOPC_GATEWAY_TOKEN',
  'XOPC_GATEWAY_PASSWORD',
  'XOPC_GATEWAY_AUTH_MODE',
  'XOPC_GATEWAY_TAILSCALE_MODE',
  'XOPC_GATEWAY_TAILSCALE_RESET_ON_EXIT',
  'XOPC_GATEWAY_DIAGNOSTIC_PATH',
  'XOPC_DEV_EXPECTED_GATEWAY_ID',
  'VITE_XOPC_DEV_EXPECTED_GATEWAY_ID',
  'VITE_XOPC_GATEWAY_TARGET',
];

/** Inherited production channel, push, and release credentials stripped in dev mode. */
export const PROD_CREDENTIAL_STRIP_PATTERNS = [
  /^TELEGRAM_/i,
  /^FEISHU_/i,
  /^LARK_/i,
  /^SLACK_/i,
  /^DISCORD_/i,
  /^DINGTALK_/i,
  /^WECOM_/i,
  /^WEIXIN_/i,
  /^APNS_/i,
  /^FCM_/i,
  /^FIREBASE_/i,
  /^HUAWEI_PUSH_/i,
  /^XOPC_UPLOAD_/i,
  /^CSC_LINK$/i,
  /^CSC_KEY_PASSWORD$/i,
  /^APPLE_ID$/i,
  /^APPLE_APP_SPECIFIC_PASSWORD$/i,
  /^APPLE_TEAM_ID$/i,
  /^NPM_TOKEN$/i,
  /^NODE_AUTH_TOKEN$/i,
];

function resolveCanonicalPath(targetPath) {
  const absolute = path.resolve(targetPath);
  const trailing = [];
  let cursor = absolute;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let realBase = cursor;
  if (fs.existsSync(cursor)) {
    try {
      realBase = fs.realpathSync(cursor);
    } catch {
      realBase = cursor;
    }
  }
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

function isSameOrInside(candidate, root) {
  const normalizedCandidate = path.resolve(candidate);
  const normalizedRoot = path.resolve(root);
  if (normalizedCandidate === normalizedRoot) return true;
  return normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`);
}

export function resolveProductionStateDir(env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return path.resolve(home, '.xopc');
}

export function resolveDevStateDir(env = process.env) {
  const explicit = env.XOPC_DEV_STATE_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return path.resolve(home, '.xopc-dev');
}

/**
 * Refuse any dev state, config, workspace, or credentials path that points to (or symlinks into)
 * the installed production `~/.xopc` directory.
 */
export function assertNotProductionPath(targetPath, label = 'path', env = process.env) {
  const prodLexical = resolveProductionStateDir(env);
  const prodCanonical = resolveCanonicalPath(prodLexical);
  const targetLexical = path.resolve(targetPath);
  const targetCanonical = resolveCanonicalPath(targetLexical);

  if (
    isSameOrInside(targetLexical, prodLexical)
    || isSameOrInside(targetCanonical, prodCanonical)
    || isSameOrInside(targetCanonical, prodLexical)
  ) {
    throw new Error(
      `Refusing to point dev ${label} (${targetPath}) at production state directory (${prodLexical}). `
      + 'Use ~/.xopc-dev or set XOPC_DEV_STATE_DIR to a separate directory.',
    );
  }
}

export function parseSimpleEnvFile(content) {
  const entries = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = withoutExport.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    entries[key] = value;
  }
  return entries;
}

export function loadDevEnvFile(filePath, env = process.env) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  assertNotProductionPath(filePath, 'env file', env);
  const raw = fs.readFileSync(filePath, 'utf8');
  return parseSimpleEnvFile(raw);
}

export function deriveDevPaths(stateDir, env = process.env) {
  const resolvedStateDir = path.resolve(stateDir);
  const paths = {
    stateDir: resolvedStateDir,
    configPath: path.join(resolvedStateDir, 'xopc.json'),
    workspace: path.join(resolvedStateDir, 'workspace'),
    logDir: path.join(resolvedStateDir, 'logs'),
    credentialsDir: path.join(resolvedStateDir, 'credentials'),
    piDir: path.join(resolvedStateDir, 'pi'),
    electronUserDataDir: path.join(resolvedStateDir, 'electron'),
    dbPath: path.join(resolvedStateDir, 'xopc.db'),
    devEnvFile: path.join(resolvedStateDir, '.env.dev'),
  };

  assertNotProductionPath(paths.stateDir, 'stateDir', env);
  assertNotProductionPath(paths.configPath, 'configPath', env);
  assertNotProductionPath(paths.workspace, 'workspace', env);
  assertNotProductionPath(paths.credentialsDir, 'credentialsDir', env);
  assertNotProductionPath(paths.piDir, 'piDir', env);
  assertNotProductionPath(paths.electronUserDataDir, 'electronUserDataDir', env);
  return paths;
}

export function buildDevEnvironment(baseEnv = process.env, options = {}) {
  const stateDir = options.stateDir ? path.resolve(options.stateDir) : resolveDevStateDir(baseEnv);
  const paths = deriveDevPaths(stateDir, baseEnv);

  const nextEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (CROSS_ENV_STRIP_KEYS.includes(key)) continue;
    if (PROD_CREDENTIAL_STRIP_PATTERNS.some((pattern) => pattern.test(key))) continue;
    nextEnv[key] = value;
  }

  const envFilePath = options.devEnvFile ?? baseEnv.XOPC_DEV_ENV_FILE?.trim() ?? paths.devEnvFile;
  if (envFilePath && fs.existsSync(envFilePath)) {
    const devOverrides = loadDevEnvFile(envFilePath, baseEnv);
    for (const [key, value] of Object.entries(devOverrides)) {
      if (CROSS_ENV_STRIP_KEYS.includes(key)) continue;
      nextEnv[key] = value;
    }
  }

  Object.assign(nextEnv, {
    XOPC_ENV: 'dev',
    XOPC_PROFILE: 'dev',
    XOPC_STATE_DIR: paths.stateDir,
    XOPC_CONFIG_PATH: paths.configPath,
    XOPC_CONFIG: paths.configPath,
    XOPC_WORKSPACE: paths.workspace,
    XOPC_LOG_DIR: paths.logDir,
    XOPC_CREDENTIALS_DIR: paths.credentialsDir,
    PI_CODING_AGENT_DIR: paths.piDir,
    XOPC_ELECTRON_USER_DATA_DIR: paths.electronUserDataDir,
    XOPC_LOG_LEVEL: baseEnv.XOPC_LOG_LEVEL || 'info',
    XOPC_DISABLE_DOTENV: '1',
    XOPC_ALLOW_GATEWAY_FALLBACK: '0',
    XOPC_DISABLE_UPDATE_CHECK: '1',
    XOPC_SKIP_CHANNELS: baseEnv.XOPC_DEV_ENABLE_CHANNELS === '1' ? '0' : '1',
    XOPC_DISABLE_AUTOMATIONS: baseEnv.XOPC_DEV_ENABLE_AUTOMATIONS === '1' ? '0' : '1',
    XOPC_DISABLE_EXTERNAL_PUSH: baseEnv.XOPC_DEV_ENABLE_PUSH === '1' ? '0' : '1',
    XOPC_DISABLE_AUTO_TUNNEL: baseEnv.XOPC_DEV_ENABLE_TUNNEL === '1' ? '0' : '1',
    XOPC_SKIP_BROWSER_NATIVE_HOST_INSTALL: baseEnv.XOPC_DEV_ENABLE_BROWSER_NATIVE_HOST === '1' ? '0' : '1',
    XOPC_BROWSER_NATIVE_HOST_NAME: baseEnv.XOPC_BROWSER_NATIVE_HOST_NAME || DEV_BROWSER_NATIVE_HOST_NAME,
    XOPC_ELECTRON_SKIP_PROTOCOL_REGISTRATION: baseEnv.XOPC_DEV_ENABLE_DEEP_LINK === '1' ? '0' : '1',
    XOPC_ELECTRON_DISABLE_GLOBAL_HOTKEYS: baseEnv.XOPC_DEV_ENABLE_HOTKEYS === '1' ? '0' : '1',
    XOPC_ELECTRON_DISABLE_SLEEP_HELPER: baseEnv.XOPC_DEV_ENABLE_SLEEP_HELPER === '1' ? '0' : '1',
  });

  if (options.extraEnv) {
    Object.assign(nextEnv, options.extraEnv);
  }

  return { env: nextEnv, paths };
}

export function isValidTcpPort(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function readDevConfigSnapshot(configPath) {
  if (!fs.existsSync(configPath)) {
    return { exists: false, config: null, port: null, token: null, error: null };
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    const port = parsed?.gateway?.port;
    const token = parsed?.gateway?.auth?.mode === 'token' && typeof parsed?.gateway?.auth?.token === 'string'
      ? parsed.gateway.auth.token
      : null;
    return {
      exists: true,
      config: parsed,
      port: isValidTcpPort(port) ? port : null,
      token,
      error: null,
    };
  } catch (error) {
    return {
      exists: true,
      config: null,
      port: null,
      token: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function resolveDevGatewayTarget(options = {}) {
  const baseEnv = options.env ?? process.env;
  const stateDir = options.stateDir ? path.resolve(options.stateDir) : resolveDevStateDir(baseEnv);
  const paths = deriveDevPaths(stateDir, baseEnv);
  const snapshot = readDevConfigSnapshot(paths.configPath);

  if (!snapshot.exists) {
    throw new Error(
      `Dev config not found at ${paths.configPath}. Run \`pnpm run dev:init\` first.`,
    );
  }
  if (snapshot.error || !snapshot.config) {
    throw new Error(
      `Dev config at ${paths.configPath} is unreadable (${snapshot.error ?? 'invalid JSON'}). Fix it or run \`pnpm run dev:init\`.`,
    );
  }
  if (!isValidTcpPort(snapshot.port)) {
    throw new Error(
      `Dev config at ${paths.configPath} has an invalid gateway.port. Run \`pnpm run dev:init\` to configure port ${DEFAULT_DEV_GATEWAY_PORT}.`,
    );
  }
  if (snapshot.port === PRODUCTION_GATEWAY_PORT && options.allowProductionPort !== true) {
    throw new Error(
      `Dev config at ${paths.configPath} uses reserved production port ${PRODUCTION_GATEWAY_PORT}. `
      + 'Stop any old dev Gateway and run `pnpm run dev:init` to migrate to port '
      + `${DEFAULT_DEV_GATEWAY_PORT} (or configure another non-production port).`,
    );
  }

  return {
    stateDir: paths.stateDir,
    configPath: paths.configPath,
    dbPath: paths.dbPath,
    port: snapshot.port,
    origin: `http://127.0.0.1:${snapshot.port}`,
    token: snapshot.token,
  };
}

export function readDevGatewayIdentityFromDb(stateDir) {
  const dbPath = path.join(path.resolve(stateDir), 'xopc.db');
  if (!fs.existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare('SELECT gateway_id, public_key FROM gateway_identity WHERE singleton_id = 1')
      .get();
    if (!row || typeof row.gateway_id !== 'string' || typeof row.public_key !== 'string') {
      return null;
    }
    return { gatewayId: row.gateway_id, publicKeyPem: row.public_key };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

export async function verifyLiveDevGatewayIdentity(params) {
  const {
    origin,
    token,
    expectedGatewayId,
    expectedPublicKeyPem,
    timeoutMs = 2000,
    fetchImpl = fetch,
  } = params;

  const nonce = crypto.randomBytes(24).toString('base64url');
  let challengeResponse;
  try {
    challengeResponse = await fetchImpl(`${origin}/api/gateway-identity/challenge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return {
      ok: false,
      reason: 'unreachable',
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  if (!challengeResponse.ok) {
    return {
      ok: false,
      reason: 'challenge_failed',
      detail: `HTTP ${challengeResponse.status}`,
    };
  }

  const body = await challengeResponse.json().catch(() => null);
  if (!body || typeof body.signedPayload !== 'string' || typeof body.signature !== 'string') {
    return { ok: false, reason: 'invalid_challenge_payload', detail: 'Missing signedPayload or signature' };
  }

  let parsedPayload;
  try {
    parsedPayload = JSON.parse(Buffer.from(body.signedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_challenge_payload', detail: 'Malformed signedPayload JSON' };
  }

  if (
    parsedPayload?.purpose !== 'gateway-route-v1'
    || parsedPayload?.nonce !== nonce
    || typeof parsedPayload?.gatewayId !== 'string'
    || typeof parsedPayload?.expiresAt !== 'number'
    || parsedPayload.expiresAt <= Date.now()
  ) {
    return { ok: false, reason: 'invalid_challenge_payload', detail: 'Challenge claims mismatch or expired' };
  }

  if (expectedGatewayId && parsedPayload.gatewayId !== expectedGatewayId) {
    return {
      ok: false,
      reason: 'identity_mismatch',
      actualGatewayId: parsedPayload.gatewayId,
      expectedGatewayId,
      detail: `Expected gateway ${expectedGatewayId}, got ${parsedPayload.gatewayId}`,
    };
  }

  if (expectedPublicKeyPem) {
    const validSignature = crypto.verify(
      null,
      Buffer.from(body.signedPayload),
      expectedPublicKeyPem,
      Buffer.from(body.signature, 'base64url'),
    );
    if (!validSignature) {
      return {
        ok: false,
        reason: 'signature_mismatch',
        actualGatewayId: parsedPayload.gatewayId,
        expectedGatewayId,
        detail: 'Gateway challenge signature did not verify against dev database public key',
      };
    }
  }

  if (token) {
    let compatResponse;
    try {
      compatResponse = await fetchImpl(`${origin}/api/endpoint-tools/compatibility`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return {
        ok: false,
        reason: 'auth_check_unreachable',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    if (!compatResponse.ok) {
      return {
        ok: false,
        reason: 'auth_rejected',
        detail: `Authenticated read returned HTTP ${compatResponse.status}`,
      };
    }
    const compatBody = await compatResponse.json().catch(() => null);
    const compatGatewayId = compatBody?.payload?.gatewayId;
    if (expectedGatewayId && compatGatewayId && compatGatewayId !== expectedGatewayId) {
      return {
        ok: false,
        reason: 'identity_mismatch',
        actualGatewayId: compatGatewayId,
        expectedGatewayId,
        detail: `Authenticated compatibility endpoint reported gateway ${compatGatewayId}`,
      };
    }
  }

  return { ok: true, gatewayId: parsedPayload.gatewayId };
}

export async function isTcpPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

#!/usr/bin/env node
/**
 * Local Apple Silicon release builder & direct publisher (Option B / --local-apple).
 *
 * Builds, signs, verifies, and directly publishes macOS Electron (x64 + arm64) and iOS TestFlight
 * from the local Mac without attaching a self-hosted runner to a public GitHub repository.
 *
 * Usage:
 *   pnpm run release:local-apple -- --check
 *   pnpm run release:local-apple -- --prepare [--only macos|ios] [--skip-ios-tests] [--allow-dirty]
 *   pnpm run release:local-apple -- --publish [--only macos|ios] [--allow-dirty]
 *   pnpm run release:local-apple -- --prepare --publish [--only macos|ios]
 */

import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { parse as parseDotenv } from 'dotenv';

import { hasAppleCredentials } from './app-store-release-status.mjs';
import { loadElectronSigningEnv } from './electron-signing-env.mjs';
import { uploadTestFlight } from './upload-testflight.mjs';

const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy'];
const EXTRA_LOCAL_KEYS = [
  'APP_STORE_CONNECT_API_KEY',
  'APP_STORE_CONNECT_API_ISSUER',
  'APP_STORE_CONNECT_PRIVATE_KEY_BASE64',
  'HOMEBREW_TAP_TOKEN',
  'XOPC_IOS_MAIN_PROFILE_UUID',
  'XOPC_IOS_SHARE_PROFILE_UUID',
];
const IOS_BUILD_NUMBER_RE = /^[1-9][0-9]{0,3}(\.(0|[1-9][0-9]?)){1,2}$/;
const execFileAsync = promisify(execFile);

/** Strip local HTTP proxy variables by default so large Apple/GitHub uploads go direct. */
export function sanitizeDirectEnv(env = process.env, { keepProxy = false } = {}) {
  const next = { ...env };
  if (!keepProxy) {
    for (const key of PROXY_KEYS) delete next[key];
  }
  return next;
}

/** Load signing + Apple + Homebrew credentials from env and `.env.local` without printing values. */
export function loadLocalAppleEnv(root, inherited = process.env, { keepProxy = false } = {}) {
  const base = sanitizeDirectEnv(inherited, { keepProxy });
  const env = loadElectronSigningEnv(root, base, 'darwin');
  const localPath = join(root, '.env.local');
  const local = existsSync(localPath) ? parseDotenv(readFileSync(localPath)) : {};
  for (const key of EXTRA_LOCAL_KEYS) {
    const value = base[key] || local[key];
    if (value) env[key] = value;
  }
  return env;
}

/** Compute next strictly monotonic local iOS CFBundleVersion (`2000.<minor>.<patch>`). */
export function nextLocalIosBuildNumber(counterPath, explicit) {
  if (explicit) {
    if (!IOS_BUILD_NUMBER_RE.test(explicit)) {
      throw new Error(`Invalid iOS build number "${explicit}" (expected format like 2000.0.1)`);
    }
    return explicit;
  }
  let seq = 0;
  if (existsSync(counterPath)) {
    try {
      const parsed = JSON.parse(readFileSync(counterPath, 'utf8'));
      if (Number.isSafeInteger(parsed?.seq) && parsed.seq >= 0) seq = parsed.seq;
    } catch {
      seq = 0;
    }
  }
  seq += 1;
  const major = 2000 + Math.floor(seq / 10_000);
  const rem = seq % 10_000;
  const minor = Math.floor(rem / 100);
  const patch = rem % 100;
  const buildNumber = `${major}.${minor}.${patch}`;
  if (!IOS_BUILD_NUMBER_RE.test(buildNumber)) {
    throw new Error(`Generated invalid iOS build number: ${buildNumber}`);
  }
  mkdirSync(dirname(counterPath), { recursive: true });
  writeFileSync(counterPath, `${JSON.stringify({ seq, lastBuildNumber: buildNumber, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  return buildNumber;
}

/** Select the best valid, non-expired App Store distribution provisioning profile. */
export function selectProvisioningProfile(
  profiles,
  { teamId, bundleId, requireAppGroup, preferAppleSignIn = false, preferredUuid, now = Date.now() },
) {
  const expectedAppId = `${teamId}.${bundleId}`;
  const eligible = profiles.filter((profile) => {
    if (!profile?.uuid || profile.applicationIdentifier !== expectedAppId) return false;
    if (Array.isArray(profile.provisionedDevices) && profile.provisionedDevices.length > 0) return false;
    const exp = Date.parse(profile.expirationDate || '');
    if (!Number.isFinite(exp) || exp <= now) return false;
    if (requireAppGroup && !(profile.appGroups || []).includes(requireAppGroup)) return false;
    return true;
  });

  if (preferredUuid) {
    const exact = eligible.find((profile) => profile.uuid === preferredUuid);
    if (!exact) {
      throw new Error(`Configured provisioning profile ${preferredUuid} not found or invalid for ${expectedAppId}`);
    }
    return exact;
  }
  if (eligible.length === 0) {
    throw new Error(
      `No valid non-expired App Store provisioning profile found for ${expectedAppId}` +
      (requireAppGroup ? ` (with App Group ${requireAppGroup})` : ''),
    );
  }
  const sorted = [...eligible].sort((a, b) => {
    if (preferAppleSignIn && Boolean(a.hasAppleSignIn) !== Boolean(b.hasAppleSignIn)) {
      return a.hasAppleSignIn ? -1 : 1;
    }
    return Date.parse(b.expirationDate) - Date.parse(a.expirationDate);
  });
  return sorted[0];
}

export function sha256FileSync(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function writeStagingChecksums(stageDir, files) {
  const lines = files.map((relPath) => `${sha256FileSync(join(stageDir, relPath))}  ${relPath}`);
  writeFileSync(join(stageDir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

export function verifyStagingChecksums(stageDir, { expectedSha, expectedVersion } = {}) {
  const identityPath = join(stageDir, 'identity.json');
  const sumsPath = join(stageDir, 'SHA256SUMS');
  if (!existsSync(identityPath) || !existsSync(sumsPath)) {
    throw new Error(`Missing staged identity.json or SHA256SUMS in ${stageDir}. Run --prepare first.`);
  }
  const identity = JSON.parse(readFileSync(identityPath, 'utf8'));
  if (expectedSha && identity.sha !== expectedSha) {
    throw new Error(`Staged SHA ${identity.sha} does not match current HEAD ${expectedSha}`);
  }
  if (expectedVersion && identity.version !== expectedVersion) {
    throw new Error(`Staged version ${identity.version} does not match manifest version ${expectedVersion}`);
  }
  const lines = readFileSync(sumsPath, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error(`Empty SHA256SUMS in ${stageDir}`);
  for (const line of lines) {
    const match = /^([a-f0-9]{64})\s+(.+)$/.exec(line);
    if (!match) throw new Error(`Malformed SHA256SUMS line in ${stageDir}: ${line}`);
    const [, expectedDigest, relPath] = match;
    const target = join(stageDir, relPath);
    if (!existsSync(target)) throw new Error(`Missing staged file: ${relPath}`);
    const actualDigest = sha256FileSync(target);
    if (actualDigest !== expectedDigest) {
      throw new Error(`SHA-256 mismatch for ${relPath}: expected ${expectedDigest}, got ${actualDigest}`);
    }
  }
  return identity;
}

function readInstalledProvisioningProfiles() {
  const dir = join(homedir(), 'Library', 'MobileDevice', 'Provisioning Profiles');
  if (!existsSync(dir)) return [];
  const pythonScript = `
import glob, json, os, plistlib, subprocess, sys
out = []
for path in sorted(glob.glob(os.path.join(sys.argv[1], '*.mobileprovision'))):
    try:
        raw = subprocess.check_output(['security', 'cms', '-D', '-i', path], stderr=subprocess.DEVNULL)
        d = plistlib.loads(raw)
        ent = d.get('Entitlements', {})
        exp = d.get('ExpirationDate')
        out.append({
            'path': path,
            'uuid': d.get('UUID'),
            'name': d.get('Name'),
            'expirationDate': exp.isoformat() + ('Z' if exp.tzinfo is None else '') if exp else None,
            'provisionedDevices': d.get('ProvisionedDevices') or [],
            'applicationIdentifier': ent.get('application-identifier'),
            'appGroups': ent.get('com.apple.security.application-groups') or [],
            'hasAppleSignIn': bool(ent.get('com.apple.developer.applesignin')),
        })
    except Exception:
        pass
print(json.dumps(out))
`;
  const raw = execFileSync('python3', ['-c', pythonScript, dir], { encoding: 'utf8' });
  return JSON.parse(raw);
}

function redactSecrets(text, env) {
  let out = String(text || '');
  const secretKeys = [
    'APPLE_APP_SPECIFIC_PASSWORD',
    'CSC_KEY_PASSWORD',
    'APP_STORE_CONNECT_PRIVATE_KEY_BASE64',
    'HOMEBREW_TAP_TOKEN',
  ];
  for (const key of secretKeys) {
    if (env[key]) out = out.replaceAll(env[key], '[REDACTED]');
  }
  return out;
}

function runCommand(cmd, args, { cwd, env, stdio = 'inherit' } = {}) {
  const result = spawnSync(cmd, args, { cwd, env, stdio, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    const detail = stdio === 'pipe' ? `\n${redactSecrets(result.stderr || result.stdout, env || {})}` : '';
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(' ')}${detail}`);
  }
  return (result.stdout || '').trim();
}

function runAsyncCommand(cmd, args, { cwd, env } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, { cwd, env, stdio: 'inherit' });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Command failed (${code}): ${cmd} ${args.join(' ')}`));
    });
  });
}

async function waitForLocalTasks(tasks) {
  const results = await Promise.allSettled(tasks);
  const failures = results.flatMap((result) => result.status === 'rejected'
    ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
    : []);
  if (failures.length > 0) throw new Error([...new Set(failures)].join('\n'));
}

export function selectMacKeychainIdentity(identities, teamId) {
  if (!/^[A-Z0-9]{10}$/.test(teamId ?? '')) return undefined;
  const fingerprints = new Set();
  for (const line of identities.split('\n')) {
    const match = /^\s*\d+\) ([A-Fa-f0-9]{40}) "Developer ID Application: .+ \(([A-Z0-9]{10})\)"$/.exec(line.trimEnd());
    if (match?.[2] === teamId) fingerprints.add(match[1].toUpperCase());
  }
  return fingerprints.size === 1 ? fingerprints.values().next().value : undefined;
}

function useInstalledMacIdentity(env) {
  if (!env.CSC_LINK || env.CSC_NAME || env.CSC_KEYCHAIN || process.env.CSC_LINK || process.env.XOPC_CSC_LINK) return;
  const security = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { env, encoding: 'utf8' });
  if (security.status !== 0) return;
  const identity = selectMacKeychainIdentity(security.stdout, env.APPLE_TEAM_ID);
  if (identity) env.XOPC_ELECTRON_MAC_KEYCHAIN_IDENTITY = identity;
}

function resolveRepoSlug(root, env) {
  const origin = runCommand('git', ['remote', 'get-url', 'origin'], { cwd: root, env, stdio: 'pipe' });
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin);
  if (!match) throw new Error(`Cannot determine GitHub repository from origin: ${origin}`);
  return match[1];
}

function readReceipt(receiptPath, sha) {
  if (!existsSync(receiptPath)) return { sha, updatedAt: new Date().toISOString() };
  try {
    const parsed = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (parsed?.sha === sha) return parsed;
  } catch {
    // Recreate on corrupt receipt.
  }
  return { sha, updatedAt: new Date().toISOString() };
}

function writeReceipt(receiptPath, receipt) {
  mkdirSync(dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify({ ...receipt, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
}

function findAvailableIphoneSimulator(env) {
  const raw = runCommand('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { env, stdio: 'pipe' });
  const data = JSON.parse(raw);
  const runtimes = Object.entries(data.devices || {})
    .filter(([runtime]) => runtime.includes('iOS'))
    .sort(([a], [b]) => b.localeCompare(a));
  for (const [runtime, devices] of runtimes) {
    const preferred = devices.find((d) => d.isAvailable && /iPhone \d+ Pro$/.test(d.name))
      || devices.find((d) => d.isAvailable && d.name.includes('iPhone'));
    if (preferred) return { udid: preferred.udid, name: preferred.name, runtime };
  }
  throw new Error('No available iPhone simulator runtime found. Install an iOS Simulator in Xcode.');
}

async function stapleWithRetry(dmgPath, env) {
  for (const retryDelay of [5_000, 15_000, 0]) {
    const result = spawnSync('xcrun', ['stapler', 'staple', dmgPath], { env, encoding: 'utf8' });
    if (result.status === 0) {
      if (result.stdout) process.stdout.write(result.stdout);
      return;
    }
    const output = `${result.stdout || ''}\n${result.stderr || ''}`;
    process.stderr.write(output);
    if (!retryDelay || !/CloudKit query .* failed/i.test(output)) {
      throw new Error(`xcrun stapler staple failed for ${dmgPath}`);
    }
    await delay(retryDelay);
  }
}

export function isExpectedMacosUploadFile(rel, version) {
  return (
    rel === 'latest-mac.yml' ||
    /^dependency-inventory-darwin-(?:arm64|x64)\.json$/.test(rel) ||
    rel.includes(`-${version}-`)
  );
}

async function prepareMacosElectron({ root, env, cacheDir, stageDir, sha, npmVersion }) {
  console.log(`\n==> [macOS Electron] Building & notarizing v${npmVersion} (${sha.slice(0, 10)})...`);
  const electronCache = join(cacheDir, 'electron-cache');
  const builderCache = join(cacheDir, 'electron-builder-cache');
  const reportsDir = join(stageDir, 'notary-reports');
  mkdirSync(electronCache, { recursive: true });
  mkdirSync(builderCache, { recursive: true });
  mkdirSync(reportsDir, { recursive: true });

  const buildEnv = {
    ...env,
    ELECTRON_CACHE: electronCache,
    ELECTRON_BUILDER_CACHE: builderCache,
    USE_HARD_LINKS: 'false',
    XOPC_LINK_DAEMON_TARGETS: 'x86_64-apple-darwin,aarch64-apple-darwin',
  };

  const releaseDir = join(root, 'dist/release');
  for (const script of ['build:ci', 'electron:vite:build:package', 'electron:server:build',
    'electron:extensions:build', 'electron:native:build']) {
    await runAsyncCommand('pnpm', ['run', script], { cwd: root, env: buildEnv });
  }
  runCommand(process.execPath, ['scripts/verify-electron-gateway-compatibility.mjs'], { cwd: root, env: buildEnv });

  for (const requiredPath of [
    'dist/gateway/static/root/index.html',
    'dist/browser-ext/dist/background.js',
    'out/main/index.js',
    'out/server/schema.sql',
    'dist/electron/extensions',
  ]) {
    if (!existsSync(join(root, requiredPath))) {
      throw new Error(`Missing required Electron build output: ${requiredPath}`);
    }
  }

  const packRoot = mkdtempSync(join(root, 'dist/release-macos-'));
  const arches = ['x64', 'arm64'];
  const archDir = (arch) => join(packRoot, arch);
  const dmgName = (arch) => `xopc-${npmVersion}-${arch}.dmg`;
  try {
    const packageArch = async (arch) => {
      console.log(`--> Packaging macOS ${arch}...`);
      await runAsyncCommand('bash', ['scripts/build-electron-with-retry.sh', '--mac', `--${arch}`], {
        cwd: root,
        env: {
          ...buildEnv,
          XOPC_ELECTRON_RELEASE_OUTPUT: archDir(arch),
          XOPC_ELECTRON_SKIP_COMPAT_CHECK: '1',
        },
      });
    };
    const notarizeDmg = async (arch) => {
      const dmg = join(archDir(arch), dmgName(arch));
      console.log(`--> Submitting macOS ${arch} DMG for notarization...`);
      runCommand('codesign', ['--verify', '--strict', dmg], { cwd: root, env: buildEnv });
      await runAsyncCommand(process.execPath, [
        'scripts/notarize-electron-artifact.mjs', 'submit', dmg,
        join(reportsDir, `xopc-notary-${arch}.json`), '--wait',
      ], { cwd: root, env: buildEnv });
      await stapleWithRetry(dmg, buildEnv);
    };

    const x64Package = packageArch('x64');
    // Electron Builder can modify the user keychain search list when importing a P12.
    const arm64Package = buildEnv.CSC_LINK && !buildEnv.XOPC_ELECTRON_MAC_KEYCHAIN_IDENTITY
      ? x64Package.then(() => packageArch('arm64'))
      : packageArch('arm64');
    await waitForLocalTasks([
      x64Package.then(() => notarizeDmg('x64')),
      arm64Package.then(() => notarizeDmg('arm64')),
    ]);

    rmSync(releaseDir, { recursive: true, force: true });
    mkdirSync(releaseDir);
    for (const arch of arches) {
      const zip = `xopc-${npmVersion}-${arch}.zip`;
      for (const file of [dmgName(arch), zip, `dependency-inventory-darwin-${arch}.json`]) {
        renameSync(join(archDir(arch), file), join(releaseDir, file));
      }
      const appDir = arch === 'x64' ? 'mac' : 'mac-arm64';
      renameSync(join(archDir(arch), appDir), join(releaseDir, appDir));
    }
    runCommand(process.execPath, [
      'scripts/merge-macos-electron-latest-yml.mjs',
      join(archDir('x64'), 'latest-mac.yml'),
      join(archDir('arm64'), 'latest-mac.yml'),
      join(releaseDir, 'latest-mac.yml'),
    ], { cwd: root, env: buildEnv });
  } finally {
    rmSync(packRoot, { recursive: true, force: true });
  }

  runCommand(process.execPath, ['scripts/refresh-electron-mac-artifacts.mjs', releaseDir], { cwd: root, env: buildEnv });

  for (const arch of arches) {
    const dmg = join(releaseDir, dmgName(arch));
    const mountDir = mkdtempSync(join(tmpdir(), `xopc-local-verify-${arch}-`));
    try {
      runCommand('hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-mountpoint', mountDir, '-quiet'], { env: buildEnv });
      const appPath = join(mountDir, 'xopc.app');
      const daemonPath = join(appPath, 'Contents/Resources/bin/xopc-link-daemon');
      const expectedArch = arch === 'x64' ? 'x86_64' : 'arm64';
      const appArch = runCommand('lipo', ['-archs', join(appPath, 'Contents/MacOS/xopc')], { env: buildEnv, stdio: 'pipe' });
      const daemonArch = runCommand('lipo', ['-archs', daemonPath], { env: buildEnv, stdio: 'pipe' });
      if (appArch !== expectedArch || daemonArch !== expectedArch) {
        throw new Error(`Mach-O arch mismatch for ${arch}: app=${appArch}, daemon=${daemonArch}`);
      }
      runCommand('codesign', ['--verify', '--strict', daemonPath], { env: buildEnv });
      runCommand(process.execPath, [
        'scripts/verify-notarized-mac-artifact.mjs',
        dmg,
        appPath,
        join(reportsDir, `xopc-notary-verification-${arch}.json`),
      ], { cwd: root, env: buildEnv });
    } finally {
      spawnSync('hdiutil', ['detach', mountDir, '-quiet'], { env: buildEnv });
      rmSync(mountDir, { recursive: true, force: true });
    }
  }

  const macStageDir = join(stageDir, 'electron-macos');
  rmSync(macStageDir, { recursive: true, force: true });
  mkdirSync(macStageDir, { recursive: true });
  const uploadFiles = runCommand('bash', ['scripts/list-electron-release-upload-files.sh', 'dist/release'], {
    cwd: root,
    env: buildEnv,
    stdio: 'pipe',
  }).split('\n').filter(Boolean);
  if (uploadFiles.length === 0) throw new Error('No Electron macOS upload files found in dist/release');

  const stagedRelative = [];
  for (const file of uploadFiles) {
    const rel = relative(join(root, 'dist/release'), resolve(root, file));
    if (!isExpectedMacosUploadFile(rel, npmVersion)) {
      throw new Error(`Unexpected Electron artifact version in dist/release: ${rel} (expected version ${npmVersion})`);
    }
    const dest = join(macStageDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(resolve(root, file), dest);
    stagedRelative.push(rel);
  }
  const identity = { sha, version: npmVersion, tag: `v${npmVersion}`, files: stagedRelative.sort(), preparedAt: new Date().toISOString() };
  writeFileSync(join(macStageDir, 'identity.json'), `${JSON.stringify(identity, null, 2)}\n`);
  writeStagingChecksums(macStageDir, [...stagedRelative.sort(), 'identity.json']);
  console.log(`✓ [macOS Electron] Staged ${stagedRelative.length} notarized files in ${macStageDir}`);
}

function verifyLocalSignedIpa({ ipaPath, teamId, iosVersion, buildNumber, env }) {
  runCommand('unzip', ['-tq', ipaPath], { env, stdio: 'pipe' });
  const verifyDir = mkdtempSync(join(tmpdir(), 'xopc-local-ios-verify-'));
  try {
    runCommand('ditto', ['-x', '-k', ipaPath, verifyDir], { env });
    const payloadDir = join(verifyDir, 'Payload');
    const appName = readdirSync(payloadDir).find((name) => name.endsWith('.app'));
    if (!appName) throw new Error('Signed IPA is missing Payload/*.app');
    const appPath = join(payloadDir, appName);
    runCommand('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { env });
    const codesignInfo = spawnSync('codesign', ['-dv', appPath], { env, encoding: 'utf8' });
    const combinedCodesign = `${codesignInfo.stdout || ''}\n${codesignInfo.stderr || ''}`;
    if (!combinedCodesign.includes(`TeamIdentifier=${teamId}`)) {
      throw new Error(`Signed IPA TeamIdentifier mismatch (expected ${teamId})`);
    }
    const infoPath = join(appPath, 'Info.plist');
    const readPlist = (key) => runCommand('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, infoPath], { env, stdio: 'pipe' });
    const sdkName = runCommand('plutil', ['-extract', 'DTSDKName', 'raw', infoPath], { env, stdio: 'pipe' });
    const sdkMatch = /^iphoneos(\d+)\.(\d+)$/.exec(sdkName);
    if (!sdkMatch || Number(sdkMatch[1]) < 27 || (Number(sdkMatch[1]) === 27 && Number(sdkMatch[2]) < 2)) {
      throw new Error(`Unexpected iOS SDK in IPA Info.plist: ${sdkName} (expected >= iphoneos27.2)`);
    }
    if (readPlist('MinimumOSVersion') !== '17.0') throw new Error(`Unexpected MinimumOSVersion: ${readPlist('MinimumOSVersion')}`);
    if (readPlist('CFBundleIdentifier') !== 'ai.xopc.xopc') throw new Error('Unexpected CFBundleIdentifier');
    if (readPlist('CFBundleShortVersionString') !== iosVersion) throw new Error('CFBundleShortVersionString mismatch');
    if (readPlist('CFBundleVersion') !== buildNumber) throw new Error('CFBundleVersion mismatch');
    if (readPlist('UISupportedInterfaceOrientations:0') !== 'UIInterfaceOrientationPortrait') {
      throw new Error('iPhone primary orientation must be UIInterfaceOrientationPortrait');
    }
    const ipadOrientations = readPlist('UISupportedInterfaceOrientations~ipad');
    for (const orientation of [
      'UIInterfaceOrientationPortrait',
      'UIInterfaceOrientationPortraitUpsideDown',
      'UIInterfaceOrientationLandscapeLeft',
      'UIInterfaceOrientationLandscapeRight',
    ]) {
      if (!ipadOrientations.includes(orientation)) {
        throw new Error(`Missing iPad orientation in IPA Info.plist: ${orientation}`);
      }
    }
    const privacyJson = JSON.parse(
      runCommand('plutil', ['-convert', 'json', '-o', '-', join(appPath, 'PrivacyInfo.xcprivacy')], { env, stdio: 'pipe' }),
    );
    if (privacyJson.NSPrivacyTracking !== false) throw new Error('PrivacyInfo.xcprivacy NSPrivacyTracking must be false');
    const apiEntries = privacyJson.NSPrivacyAccessedAPITypes;
    if (!Array.isArray(apiEntries)) throw new Error('PrivacyInfo.xcprivacy must declare NSPrivacyAccessedAPITypes');
    const apiReasons = new Map(
      apiEntries.map((entry) => [entry?.NSPrivacyAccessedAPIType, entry?.NSPrivacyAccessedAPITypeReasons || []]),
    );
    for (const [category, reason] of [
      ['NSPrivacyAccessedAPICategoryUserDefaults', 'CA92.1'],
      ['NSPrivacyAccessedAPICategorySystemBootTime', '35F9.1'],
      ['NSPrivacyAccessedAPICategoryFileTimestamp', 'C617.1'],
    ]) {
      if (!(apiReasons.get(category) || []).includes(reason)) {
        throw new Error(`PrivacyInfo.xcprivacy missing ${reason} for ${category}`);
      }
    }
    console.log(`✓ Verified signed IPA (${iosVersion} build ${buildNumber}, SDK ${sdkName}, Team ${teamId})`);
  } finally {
    rmSync(verifyDir, { recursive: true, force: true });
  }
}

async function prepareIos({ root, env, cacheDir, stageDir, sha, iosVersion, explicitBuildNumber, skipTests }) {
  console.log(`\n==> [iOS] Building & archiving v${iosVersion} (${sha.slice(0, 10)})...`);
  const teamId = env.APPLE_TEAM_ID;
  if (!teamId) throw new Error('APPLE_TEAM_ID (or XOPC_APPLE_TEAM_ID in .env.local) is required for iOS signing');

  const profiles = readInstalledProvisioningProfiles();
  const mainProfile = selectProvisioningProfile(profiles, {
    teamId,
    bundleId: 'ai.xopc.xopc',
    preferAppleSignIn: true,
    preferredUuid: env.XOPC_IOS_MAIN_PROFILE_UUID,
  });
  const shareProfile = selectProvisioningProfile(profiles, {
    teamId,
    bundleId: 'ai.xopc.xopc.share',
    requireAppGroup: 'group.ai.xopc.xopc',
    preferredUuid: env.XOPC_IOS_SHARE_PROFILE_UUID,
  });
  console.log(`--> Using main profile:  ${mainProfile.uuid} (${mainProfile.name})`);
  console.log(`--> Using share profile: ${shareProfile.uuid} (${shareProfile.name})`);

  const iosDir = join(root, 'apps/mobile-ios');
  runCommand('swiftformat', ['XopcMobile', 'XopcMobileTests', 'XopcMobileUITests', '--lint'], { cwd: iosDir, env });
  runCommand('swiftlint', ['lint', '--strict', '--config', '.swiftlint.yml'], { cwd: iosDir, env });
  await runAsyncCommand('pnpm', ['run', 'mobile:ios:generate'], {
    cwd: root,
    env: { ...env, XOPC_IOS_XCFRAMEWORK: skipTests ? 'device' : 'arm64' },
  });
  runCommand('git', ['diff', '--exit-code', '--', 'apps/mobile-ios/XopcMobile.xcodeproj/project.pbxproj'], { cwd: root, env });

  const swiftPackagesDir = join(cacheDir, 'ios-swift-packages');
  const simDerivedData = join(cacheDir, 'ios-derived-data-sim');
  const releaseDerivedData = join(cacheDir, 'ios-derived-data-release');
  mkdirSync(swiftPackagesDir, { recursive: true });
  mkdirSync(simDerivedData, { recursive: true });
  mkdirSync(releaseDerivedData, { recursive: true });

  if (!skipTests) {
    const sim = findAvailableIphoneSimulator(env);
    console.log(`--> Running XopcMobileTests on local simulator: ${sim.name} (${sim.udid})...`);
    await runAsyncCommand('xcodebuild', [
      '-skipPackagePluginValidation',
      '-onlyUsePackageVersionsFromResolvedFile',
      '-clonedSourcePackagesDirPath', swiftPackagesDir,
      '-derivedDataPath', simDerivedData,
      '-project', 'XopcMobile.xcodeproj',
      '-scheme', 'XopcMobile',
      '-destination', `id=${sim.udid}`,
      '-only-testing:XopcMobileTests',
      'test',
    ], { cwd: iosDir, env });
  } else {
    console.log('--> Skipping iOS simulator tests (--skip-ios-tests).');
  }

  const buildNumber = nextLocalIosBuildNumber(join(cacheDir, 'ios-build-counter.json'), explicitBuildNumber);
  console.log(`--> Archiving & exporting signed IPA: ${iosVersion} (build ${buildNumber})...`);

  const workDir = mkdtempSync(join(tmpdir(), 'xopc-local-ios-archive-'));
  try {
    const archivePath = join(workDir, 'XopcMobile.xcarchive');
    const exportPath = join(workDir, 'export');
    const exportOptionsJson = join(workDir, 'ExportOptions.json');
    const exportOptionsPlist = join(workDir, 'ExportOptions.plist');

    await runAsyncCommand('xcodebuild', [
      '-skipPackagePluginValidation',
      '-onlyUsePackageVersionsFromResolvedFile',
      '-clonedSourcePackagesDirPath', swiftPackagesDir,
      '-derivedDataPath', releaseDerivedData,
      '-project', 'XopcMobile.xcodeproj',
      '-scheme', 'XopcMobile',
      '-configuration', 'Release',
      '-destination', 'generic/platform=iOS',
      '-archivePath', archivePath,
      `MARKETING_VERSION=${iosVersion}`,
      `CURRENT_PROJECT_VERSION=${buildNumber}`,
      `XOPC_IOS_DEVELOPMENT_TEAM=${teamId}`,
      'XOPC_IOS_CODE_SIGN_STYLE=Manual',
      `XOPC_MAIN_PROFILE_UUID=${mainProfile.uuid}`,
      `XOPC_SHARE_PROFILE_UUID=${shareProfile.uuid}`,
      'XOPC_IOS_CODE_SIGN_IDENTITY=Apple Distribution',
      'archive',
    ], { cwd: iosDir, env });

    writeFileSync(exportOptionsJson, JSON.stringify({
      method: 'app-store-connect',
      signingStyle: 'manual',
      teamID: teamId,
      signingCertificate: 'Apple Distribution',
      provisioningProfiles: {
        'ai.xopc.xopc': mainProfile.uuid,
        'ai.xopc.xopc.share': shareProfile.uuid,
      },
      stripSwiftSymbols: true,
      manageAppVersionAndBuildNumber: false,
    }, null, 2));
    runCommand('plutil', ['-convert', 'xml1', '-o', exportOptionsPlist, exportOptionsJson], { env });
    await runAsyncCommand('xcodebuild', [
      '-exportArchive',
      '-archivePath', archivePath,
      '-exportPath', exportPath,
      '-exportOptionsPlist', exportOptionsPlist,
    ], { cwd: iosDir, env });

    const ipaName = readdirSync(exportPath).find((name) => name.endsWith('.ipa'));
    if (!ipaName) throw new Error('xcodebuild -exportArchive did not produce an .ipa file');
    const exportedIpa = join(exportPath, ipaName);

    const iosStageDir = join(stageDir, 'ios');
    rmSync(iosStageDir, { recursive: true, force: true });
    mkdirSync(iosStageDir, { recursive: true });
    const stagedIpa = join(iosStageDir, 'xopc-ios.ipa');
    copyFileSync(exportedIpa, stagedIpa);

    verifyLocalSignedIpa({ ipaPath: stagedIpa, teamId, iosVersion, buildNumber, env });

    const identity = {
      sha,
      version: iosVersion,
      buildNumber,
      mainProfileUuid: mainProfile.uuid,
      shareProfileUuid: shareProfile.uuid,
      preparedAt: new Date().toISOString(),
    };
    writeFileSync(join(iosStageDir, 'identity.json'), `${JSON.stringify(identity, null, 2)}\n`);
    writeStagingChecksums(iosStageDir, ['xopc-ios.ipa', 'identity.json']);
    console.log(`✓ [iOS] Staged verified signed IPA in ${iosStageDir}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function publishMacosElectron({ root, env, stageDir, sha, npmVersion, receiptPath }) {
  const macStageDir = join(stageDir, 'electron-macos');
  const identity = verifyStagingChecksums(macStageDir, { expectedSha: sha, expectedVersion: npmVersion });
  const repo = resolveRepoSlug(root, env);
  const tag = `v${npmVersion}`;
  const remoteTag = runCommand('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], {
    cwd: root,
    env,
    stdio: 'pipe',
  });
  if (!remoteTag) {
    throw new Error(
      `Release tag ${tag} is not pushed to origin yet. ` +
      'Run `node scripts/release-batch.mjs --candidate <RUN_ID> --local-apple --execute` first.',
    );
  }
  console.log(`\n==> [macOS Electron] Uploading ${identity.files.length} verified assets to ${repo} release ${tag} (direct network)...`);
  await runAsyncCommand('bash', ['scripts/upload-electron-release-assets.sh', repo, tag, macStageDir], { cwd: root, env });

  let homebrewUpdated = false;
  if (env.HOMEBREW_TAP_TOKEN) {
    console.log(`--> Updating Homebrew tap cask for ${tag}...`);
    await runAsyncCommand(process.execPath, ['scripts/update-homebrew-cask.mjs', '--tag', tag, '--release-dir', macStageDir, '--push'], {
      cwd: root,
      env,
    });
    homebrewUpdated = true;
  } else {
    console.log(`ℹ HOMEBREW_TAP_TOKEN not set; run manually if needed: node scripts/update-homebrew-cask.mjs --tag ${tag} --release-dir "${macStageDir}" --push`);
  }

  const receipt = readReceipt(receiptPath, sha);
  receipt.macos = {
    version: npmVersion,
    tag,
    repo,
    assetCount: identity.files.length,
    homebrewUpdated,
    publishedAt: new Date().toISOString(),
  };
  writeReceipt(receiptPath, receipt);
  console.log(`✓ [macOS Electron] Published ${identity.files.length} assets to https://github.com/${repo}/releases/tag/${tag}`);
}

async function publishIos({ stageDir, env, sha, iosVersion, receiptPath }) {
  const iosStageDir = join(stageDir, 'ios');
  const identity = verifyStagingChecksums(iosStageDir, { expectedSha: sha, expectedVersion: iosVersion });
  const ipaPath = join(iosStageDir, 'xopc-ios.ipa');
  console.log(`\n==> [iOS TestFlight] Uploading ${identity.version} (build ${identity.buildNumber}) directly to Apple...`);

  let method;
  let appleReceipt;
  if (hasAppleCredentials(env)) {
    method = 'app-store-connect-api';
    appleReceipt = await uploadTestFlight(readFileSync(ipaPath), identity, { env });
  } else if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD) {
    method = 'altool';
    let output;
    try {
      const { stdout } = await execFileAsync('xcrun', [
        'altool', '--upload-app', '--type', 'ios', '-f', ipaPath,
        '-u', env.APPLE_ID, '-p', '@env:APPLE_APP_SPECIFIC_PASSWORD', '--output-format', 'json',
      ], { env, maxBuffer: 16 * 1024 * 1024 });
      output = stdout;
    } catch (error) {
      throw new Error(`xcrun altool upload failed:\n${redactSecrets(error.stderr || error.stdout || error.code, env)}`);
    }
    try {
      appleReceipt = JSON.parse(output);
      if (Array.isArray(appleReceipt?.['product-errors']) && appleReceipt['product-errors'].length > 0) {
        throw new Error(`altool reported product-errors: ${JSON.stringify(appleReceipt['product-errors'])}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('altool reported product-errors:')) throw error;
      appleReceipt = { rawOutput: redactSecrets(output, env).slice(0, 500) };
    }
  } else {
    throw new Error(
      'Missing Apple TestFlight upload credentials. Configure either APP_STORE_CONNECT_API_KEY/ISSUER/PRIVATE_KEY_BASE64 ' +
      'or APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD (or XOPC_APPLE_*) in .env.local.',
    );
  }

  const receipt = readReceipt(receiptPath, sha);
  receipt.ios = {
    version: identity.version,
    buildNumber: identity.buildNumber,
    state: 'accepted',
    method,
    submittedAt: appleReceipt?.uploadedAt || new Date().toISOString(),
    apple: appleReceipt,
  };
  writeReceipt(receiptPath, receipt);
  console.log(`✓ [iOS TestFlight] Submitted ${identity.version} (build ${identity.buildNumber}) via ${method}`);
}

function runEnvironmentCheck({ root, env, npmVersion, iosVersion }) {
  console.log('Checking local Apple Silicon release environment...');
  if (process.platform !== 'darwin') throw new Error('release-local-apple requires macOS');
  const xcode = runCommand('xcodebuild', ['-version'], { env, stdio: 'pipe' }).replace(/\n/g, ' / ');
  const sdk = runCommand('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version'], { env, stdio: 'pipe' });
  const identities = runCommand('security', ['find-identity', '-v', '-p', 'codesigning'], { env, stdio: 'pipe' });
  const hasDevId = identities.includes('Developer ID Application:') || Boolean(env.CSC_LINK && env.CSC_KEY_PASSWORD);
  const hasAppleDist = identities.includes('Apple Distribution:');
  const hasNotary = Boolean(
    env.APPLE_KEYCHAIN_PROFILE ||
    (env.APPLE_API_KEY && env.APPLE_API_KEY_ID) ||
    (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID),
  );
  const hasTestFlightApi = hasAppleCredentials(env);
  const hasAltoolAuth = Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD);
  const profiles = readInstalledProvisioningProfiles();
  const teamId = env.APPLE_TEAM_ID || '';
  let mainProfile = null;
  let shareProfile = null;
  let profileError = null;
  if (teamId) {
    try {
      mainProfile = selectProvisioningProfile(profiles, {
        teamId,
        bundleId: 'ai.xopc.xopc',
        preferAppleSignIn: true,
        preferredUuid: env.XOPC_IOS_MAIN_PROFILE_UUID,
      });
      shareProfile = selectProvisioningProfile(profiles, {
        teamId,
        bundleId: 'ai.xopc.xopc.share',
        requireAppGroup: 'group.ai.xopc.xopc',
        preferredUuid: env.XOPC_IOS_SHARE_PROFILE_UUID,
      });
    } catch (error) {
      profileError = error.message;
    }
  }
  const sim = findAvailableIphoneSimulator(env);
  const ghAuth = spawnSync('gh', ['auth', 'status'], { env, stdio: 'pipe' }).status === 0;

  const summary = {
    platform: `${process.platform}/${process.arch}`,
    xcode,
    iosSdk: sdk,
    versions: { electron: npmVersion, ios: iosVersion },
    simulator: `${sim.name} (${sim.udid})`,
    signing: {
      electronDeveloperId: hasDevId,
      electronNotarization: hasNotary,
      iosAppleDistribution: hasAppleDist,
      iosTeamIdSet: Boolean(teamId),
      iosMainProfile: mainProfile ? `${mainProfile.uuid} (${mainProfile.name})` : null,
      iosShareProfile: shareProfile ? `${shareProfile.uuid} (${shareProfile.name})` : null,
      profileError,
    },
    upload: {
      githubCliAuthenticated: ghAuth,
      testflightMethod: hasTestFlightApi ? 'app-store-connect-api' : hasAltoolAuth ? 'altool' : 'missing',
      homebrewTapTokenSet: Boolean(env.HOMEBREW_TAP_TOKEN),
      directNetworkProxyStripped: !env.HTTP_PROXY && !env.HTTPS_PROXY,
    },
  };
  console.log(JSON.stringify(summary, null, 2));

  const missing = [];
  if (!hasDevId) missing.push('macOS Developer ID signing certificate / CSC_LINK');
  if (!hasNotary) missing.push('Apple notarization credentials (.env.local XOPC_APPLE_*)');
  if (!hasAppleDist) missing.push('Apple Distribution signing certificate in Keychain');
  if (!mainProfile || !shareProfile) missing.push(profileError || 'iOS App Store provisioning profiles');
  if (!hasTestFlightApi && !hasAltoolAuth) missing.push('TestFlight upload credentials');
  if (!ghAuth) missing.push('gh CLI authentication');
  if (missing.length > 0) {
    throw new Error(`Local Apple release check failed:\n- ${missing.join('\n- ')}`);
  }
  console.log('\n✓ Local Apple Silicon release environment is READY.');
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const normalizedArgv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const { values: args } = parseArgs({
    args: normalizedArgv,
    options: {
      check: { type: 'boolean' },
      prepare: { type: 'boolean' },
      publish: { type: 'boolean' },
      only: { type: 'string' },
      'skip-ios-tests': { type: 'boolean' },
      'ios-build-number': { type: 'string' },
      'allow-dirty': { type: 'boolean' },
      'keep-proxy': { type: 'boolean' },
    },
  });

  if (!args.check && !args.prepare && !args.publish) {
    console.log('Usage: pnpm run release:local-apple -- [--check] [--prepare] [--publish] [--only macos|ios] [--skip-ios-tests] [--ios-build-number X.Y.Z] [--allow-dirty] [--keep-proxy]');
    process.exit(1);
  }
  if (args.only && !['macos', 'ios'].includes(args.only)) {
    throw new Error(`Invalid --only value "${args.only}" (expected macos or ios)`);
  }

  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const env = loadLocalAppleEnv(root, process.env, { keepProxy: Boolean(args['keep-proxy']) });
  const sha = runCommand('git', ['rev-parse', 'HEAD'], { cwd: root, env, stdio: 'pipe' });
  const { version: npmVersion } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const iosVersion = runCommand(process.execPath, ['scripts/apps/mobile-native/bump-patch-version.mjs', '--print-current'], {
    cwd: root,
    env,
    stdio: 'pipe',
  });

  if (args.check) {
    runEnvironmentCheck({ root, env, npmVersion, iosVersion });
    if (!args.prepare && !args.publish) return;
  }

  if (process.platform !== 'darwin') {
    throw new Error('release-local-apple must run on macOS');
  }
  if (!args['allow-dirty'] && runCommand('git', ['status', '--porcelain'], { cwd: root, env, stdio: 'pipe' })) {
    throw new Error('Working tree is dirty. Commit changes or pass --allow-dirty (recommended: run from a clean checkout at the candidate commit).');
  }

  const cacheDir = env.XOPC_LOCAL_APPLE_CACHE_DIR || join(homedir(), '.cache', 'xopc-release-local');
  const stageDir = join(cacheDir, 'staging', sha);
  const receiptPath = join(stageDir, 'local-apple-receipt.json');
  mkdirSync(stageDir, { recursive: true });

  const runMacos = !args.only || args.only === 'macos';
  const runIos = !args.only || args.only === 'ios';

  if (args.prepare) {
    if (runMacos) useInstalledMacIdentity(env);
    const tasks = [];
    if (runIos) {
      tasks.push(prepareIos({
        root,
        env,
        cacheDir,
        stageDir,
        sha,
        iosVersion,
        explicitBuildNumber: args['ios-build-number'],
        skipTests: Boolean(args['skip-ios-tests']),
      }));
    }
    if (runMacos) {
      const prepare = () => prepareMacosElectron({ root, env, cacheDir, stageDir, sha, npmVersion });
      const importsCertificate = env.CSC_LINK && !env.XOPC_ELECTRON_MAC_KEYCHAIN_IDENTITY;
      tasks.push(importsCertificate && tasks[0] ? tasks[0].then(prepare, prepare) : prepare());
    }
    await waitForLocalTasks(tasks);
  }

  if (args.publish) {
    const tasks = [];
    if (runIos) tasks.push(publishIos({ stageDir, env, sha, iosVersion, receiptPath }));
    if (runMacos) tasks.push(publishMacosElectron({ root, env, stageDir, sha, npmVersion, receiptPath }));
    await waitForLocalTasks(tasks);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

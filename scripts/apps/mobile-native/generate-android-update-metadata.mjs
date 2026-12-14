#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_PACKAGES = {
  stable: 'ai.xopc.xopc',
  beta: 'ai.xopc.xopc.beta',
};

const EXPECTED_ASSETS = {
  stable: 'xopc-android.apk',
  beta: 'xopc-android-beta.apk',
};

async function sha256File(filePath) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

function parsePositiveInt(value, label) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return parsed;
}

export async function buildChannelMetadata(channel, input) {
  if (!(channel in EXPECTED_PACKAGES)) {
    throw new Error(`Unsupported channel: ${channel}`);
  }
  const packageName = String(input.packageName ?? '').trim();
  if (packageName !== EXPECTED_PACKAGES[channel]) {
    throw new Error(`Unexpected ${channel} packageName "${packageName}", expected "${EXPECTED_PACKAGES[channel]}"`);
  }
  const assetName = String(input.assetName ?? EXPECTED_ASSETS[channel]).trim();
  if (assetName !== EXPECTED_ASSETS[channel]) {
    throw new Error(`Unexpected ${channel} assetName "${assetName}", expected "${EXPECTED_ASSETS[channel]}"`);
  }
  const versionName = String(input.versionName ?? '').trim();
  if (!versionName) {
    throw new Error(`Missing ${channel} versionName`);
  }
  const versionCode = parsePositiveInt(input.versionCode, `${channel} versionCode`);
  const minSdk = parsePositiveInt(input.minSdk, `${channel} minSdk`);
  const apkPath = String(input.apkPath ?? '').trim();
  if (!apkPath) {
    throw new Error(`Missing ${channel} apkPath`);
  }

  const info = await stat(apkPath);
  if (!info.isFile() || info.size < 1) {
    throw new Error(`APK file is missing or empty: ${apkPath}`);
  }
  const sha256 = await sha256File(apkPath);
  return {
    assetName,
    packageName,
    versionCode,
    versionName,
    minSdk,
    sizeBytes: info.size,
    sha256,
  };
}

export async function generateAndroidUpdateManifest({ stable, beta }) {
  const [stableMeta, betaMeta] = await Promise.all([
    buildChannelMetadata('stable', stable),
    buildChannelMetadata('beta', beta),
  ]);
  return {
    schemaVersion: 1,
    stable: stableMeta,
    beta: betaMeta,
  };
}

function parseCliArgs(argv) {
  const map = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid CLI argument near "${key ?? ''}"`);
    }
    map.set(key.slice(2), value);
  }
  return map;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const outPath = args.get('out');
  if (!outPath) {
    throw new Error('Missing required --out path');
  }
  const manifest = await generateAndroidUpdateManifest({
    stable: {
      apkPath: args.get('stable-apk'),
      assetName: args.get('stable-asset-name') ?? EXPECTED_ASSETS.stable,
      packageName: args.get('stable-package'),
      versionCode: args.get('stable-version-code'),
      versionName: args.get('stable-version-name'),
      minSdk: args.get('stable-min-sdk'),
    },
    beta: {
      apkPath: args.get('beta-apk'),
      assetName: args.get('beta-asset-name') ?? EXPECTED_ASSETS.beta,
      packageName: args.get('beta-package'),
      versionCode: args.get('beta-version-code'),
      versionName: args.get('beta-version-name'),
      minSdk: args.get('beta-min-sdk'),
    },
  });
  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

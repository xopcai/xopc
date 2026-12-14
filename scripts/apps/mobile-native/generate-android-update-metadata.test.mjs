import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { generateAndroidUpdateManifest } from './generate-android-update-metadata.mjs';

test('generateAndroidUpdateManifest produces xopc-website compatible schema with accurate hashes', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'xopc-android-meta-'));
  try {
    const stableApk = path.join(dir, 'xopc-android.apk');
    const betaApk = path.join(dir, 'xopc-android-beta.apk');
    writeFileSync(stableApk, Buffer.from('stable-apk-payload'));
    writeFileSync(betaApk, Buffer.from('beta-apk-payload-longer'));

    const manifest = await generateAndroidUpdateManifest({
      stable: {
        apkPath: stableApk,
        packageName: 'ai.xopc.xopc',
        versionCode: 210,
        versionName: '0.0.210',
        minSdk: 26,
      },
      beta: {
        apkPath: betaApk,
        packageName: 'ai.xopc.xopc.beta',
        versionCode: 210,
        versionName: '0.0.210-beta',
        minSdk: 26,
      },
    });

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.stable.assetName, 'xopc-android.apk');
    assert.equal(manifest.stable.packageName, 'ai.xopc.xopc');
    assert.equal(manifest.stable.versionCode, 210);
    assert.equal(manifest.stable.versionName, '0.0.210');
    assert.equal(manifest.stable.minSdk, 26);
    assert.equal(manifest.stable.sizeBytes, Buffer.byteLength('stable-apk-payload'));
    assert.equal(manifest.stable.sha256, createHash('sha256').update('stable-apk-payload').digest('hex'));

    assert.equal(manifest.beta.assetName, 'xopc-android-beta.apk');
    assert.equal(manifest.beta.packageName, 'ai.xopc.xopc.beta');
    assert.equal(manifest.beta.versionCode, 210);
    assert.equal(manifest.beta.versionName, '0.0.210-beta');
    assert.equal(manifest.beta.sizeBytes, Buffer.byteLength('beta-apk-payload-longer'));
    assert.equal(manifest.beta.sha256, createHash('sha256').update('beta-apk-payload-longer').digest('hex'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generateAndroidUpdateManifest rejects mismatched package names', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'xopc-android-meta-bad-'));
  try {
    const apk = path.join(dir, 'apk.apk');
    writeFileSync(apk, Buffer.from('x'));
    await assert.rejects(
      generateAndroidUpdateManifest({
        stable: { apkPath: apk, packageName: 'ai.xopc.xopc', versionCode: 210, versionName: '0.0.210', minSdk: 26 },
        beta: { apkPath: apk, packageName: 'ai.xopc.xopc', versionCode: 210, versionName: '0.0.210-beta', minSdk: 26 },
      }),
      /Unexpected beta packageName/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

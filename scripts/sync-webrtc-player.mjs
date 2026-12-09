#!/usr/bin/env node
/**
 * Syncs the canonical WebRTC player assets from packages/browser-control-contract/webrtc-player/
 * into Android, iOS, and HarmonyOS mobile app bundles. Pass --check to verify parity in CI.
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(repoRoot, 'packages', 'browser-control-contract', 'webrtc-player');
const files = ['managed-browser-rtc.js', 'managed-browser-rtc.html'];
const targetDirs = [
  join(repoRoot, 'apps', 'mobile-android', 'app', 'src', 'main', 'assets'),
  join(repoRoot, 'apps', 'mobile-ios', 'XopcMobile', 'Resources', 'BrowserLive'),
  join(repoRoot, 'apps', 'mobile-harmony', 'entry', 'src', 'main', 'resources', 'rawfile'),
];

const checkOnly = process.argv.includes('--check');
let drifted = false;

for (const file of files) {
  const srcPath = join(sourceDir, file);
  const expected = readFileSync(srcPath);
  for (const dir of targetDirs) {
    const destPath = join(dir, file);
    let current;
    try {
      current = readFileSync(destPath);
    } catch {
      current = null;
    }
    if (current && expected.equals(current)) continue;
    if (checkOnly) {
      console.error(`[sync-webrtc-player] Drift detected: ${destPath}`);
      drifted = true;
    } else {
      copyFileSync(srcPath, destPath);
      console.log(`[sync-webrtc-player] Synced ${destPath}`);
    }
  }
}

if (checkOnly && drifted) {
  process.exit(1);
}

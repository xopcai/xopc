import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = resolve(root, 'packages/browser-control-contract/webrtc-player');
const files = ['managed-browser-rtc.html', 'managed-browser-rtc.js'];

const targets = [
  resolve(root, 'apps/mobile-android/app/src/main/assets'),
  resolve(root, 'apps/mobile-ios/XopcMobile/Resources/BrowserLive'),
  resolve(root, 'apps/mobile-harmony/entry/src/main/resources/rawfile'),
];

for (const targetDir of targets) {
  mkdirSync(targetDir, { recursive: true });
  for (const file of files) {
    copyFileSync(resolve(sourceDir, file), resolve(targetDir, file));
  }
}

console.log(`Synced managed-browser-rtc assets to ${targets.length} mobile targets.`);

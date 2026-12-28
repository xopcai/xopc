import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scopeScript = fileURLToPath(new URL('native-ci-scope.mjs', import.meta.url));
const iosProject = 'apps/mobile-ios/project.yml';
const iosGenerated = 'apps/mobile-ios/XopcMobile.xcodeproj/project.pbxproj';
const harmonyApp = 'apps/mobile-harmony/AppScope/app.json5';
const javascriptRelease = (version, echarts = '6.1.0') =>
  `{\n  "version": "${version}",\n  "dependencies": { "echarts": "${echarts}" }\n}\n`;
const harmonyRelease = (version, versionCode, bundleName = 'ai.xopc.xopc') =>
  `{\n  "app": {\n    "versionName": "${version}",\n    "versionCode": ${versionCode},\n    "bundleName": "${bundleName}"\n  }\n}\n`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'native-ci-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(root, 'init', '-q');
  const commit = (files) => {
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    git(root, 'add', '.');
    git(root, '-c', 'user.name=CI Scope', '-c', 'user.email=ci@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture');
    return git(root, 'rev-parse', 'HEAD').trim();
  };
  return {
    root,
    git,
    commit,
    scope: (platform, base, head, cwd = root) => execFileSync(process.execPath, [scopeScript, platform, base, head], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim(),
    reuseIos: (base, head) => execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { canReuseIosTests } from ${JSON.stringify(pathToFileURL(scopeScript).href)};
      console.log(canReuseIosTests(...process.argv.slice(1)));
    `, base, head], { cwd: root, encoding: 'utf8' }).trim(),
  };
}

test('version bumps and backend changes skip both native builds', (t) => {
  const { commit, scope, reuseIos } = fixture(t);
  const base = commit({
    'package.json': javascriptRelease('1.0.0'),
    'web/package.json': javascriptRelease('1.0.0'),
    [iosProject]: '    MARKETING_VERSION: 1.0.0\n',
    [iosGenerated]: '\tMARKETING_VERSION = 1.0.0;\n',
    [harmonyApp]: harmonyRelease('1.0.0', 10),
  });
  const release = commit({
    'package.json': javascriptRelease('1.0.1'),
    'web/package.json': javascriptRelease('1.0.1'),
    [iosProject]: '    MARKETING_VERSION: 1.0.1\n',
    [iosGenerated]: '\tMARKETING_VERSION = 1.0.1;\n',
    [harmonyApp]: harmonyRelease('1.0.1', 11),
    'src/gateway/index.ts': 'export {};\n',
    'apps/mobile-android/app/build.gradle.kts': 'versionCode = 11\n',
  });
  assert.equal(scope('ios', base, release), 'false');
  assert.equal(scope('harmony', base, release), 'false');
  assert.equal(reuseIos(base, release), 'true');

  const iosChange = commit({ 'apps/mobile-ios/XopcMobile/App.swift': 'import SwiftUI\n' });
  assert.equal(scope('ios', base, iosChange), 'true');
  assert.equal(scope('harmony', base, iosChange), 'false');
  assert.equal(reuseIos(base, iosChange), 'false');
  const mixed = commit({ [harmonyApp]: harmonyRelease('1.0.2', 12, 'ai.xopc.other') });
  assert.equal(scope('harmony', release, mixed), 'true');
});

test('candidate test reuse requires a trusted comparison of all other build inputs', (t) => {
  const { commit, git, root, reuseIos, scope } = fixture(t);
  const base = commit({ 'README.md': 'Source\n' });
  const changedTests = commit({ '.github/actions/ios-simulator-tests/action.yml': 'Tests changed\n' });
  assert.equal(scope('ios', base, changedTests), 'true');
  assert.equal(reuseIos(base, changedTests), 'false');
  git(root, 'checkout', '--detach', base);
  const sibling = commit({ 'docs/note.md': 'Different branch\n' });
  assert.equal(reuseIos(changedTests, sibling), 'false');
});

test('project drift and shared dependency changes require native checks', (t) => {
  const { commit, scope } = fixture(t);
  const base = commit({
    'web/package.json': javascriptRelease('1.0.0'),
    [iosProject]: '    MARKETING_VERSION: 1.0.0\n',
    [iosGenerated]: '\tMARKETING_VERSION = 1.0.0;\n',
  });
  const drift = commit({ [iosProject]: '    MARKETING_VERSION: 1.0.1\n' });
  assert.equal(scope('ios', base, drift), 'true');
  const dependency = commit({ 'web/package.json': javascriptRelease('1.0.1', '6.1.1') });
  assert.equal(scope('ios', drift, dependency), 'true');
  assert.equal(scope('harmony', drift, dependency), 'true');
  assert.equal(scope('ios', '0'.repeat(40), dependency), 'true');
});

test('fetches the comparison base in a shallow checkout and checks the entire push', (t) => {
  const { root, git, commit, scope } = fixture(t);
  const base = commit({ 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
  commit({ 'native/xopc-link/src/lib.rs': 'pub fn version() {}\n' });
  const head = commit({ 'src/gateway/index.ts': 'export {};\n' });
  const shallow = join(root, 'runner');
  git(root, 'clone', '-q', '--depth=1', pathToFileURL(root).href, shallow);
  assert.equal(scope('ios', base, head, shallow), 'true');
  assert.equal(scope('harmony', base, head, shallow), 'true');
});

test('another platform workflow can change without invalidating iOS test evidence', (t) => {
  const { commit, reuseIos } = fixture(t);
  const base = commit({ 'README.md': 'Source\n' });
  const harmony = commit({ '.github/workflows/mobile-harmony-ci.yml': 'HarmonyOS builder changed\n' });
  assert.equal(reuseIos(base, harmony), 'true');
  const webAndElectron = commit({
    'web/src/app.tsx': 'export const app = 1;\n',
    'electron/main.ts': 'export const main = 1;\n',
    '.github/workflows/release-candidate.yml': 'updated\n',
  });
  assert.equal(reuseIos(base, webAndElectron), 'true');
  const ios = commit({ '.github/workflows/mobile-ios-testflight.yml': 'TestFlight builder changed\n' });
  assert.equal(reuseIos(base, ios), 'false');
});

test('an Android version-only commit does not build debug packages again', (t) => {
  const { commit, scope } = fixture(t);
  const manifest = 'apps/mobile-android/app/build.gradle.kts';
  const gradle = (code, version, sdk) => `    compileSdk = ${sdk}\n        versionCode = ${code}\n        versionName = "${version}"\n`;
  const base = commit({ [manifest]: gradle(10, '1.0.0', 36) });
  const release = commit({ [manifest]: gradle(11, '1.0.1', 36) });
  assert.equal(scope('android', base, release), 'false');
  const sdk = commit({ [manifest]: gradle(11, '1.0.1', 37) });
  assert.equal(scope('android', release, sdk), 'true');
});

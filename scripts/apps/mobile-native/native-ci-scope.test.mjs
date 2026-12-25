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
  };
}

test('version bumps and backend changes skip both native builds', (t) => {
  const { commit, scope } = fixture(t);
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

  const iosChange = commit({ 'apps/mobile-ios/XopcMobile/App.swift': 'import SwiftUI\n' });
  assert.equal(scope('ios', base, iosChange), 'true');
  assert.equal(scope('harmony', base, iosChange), 'false');
  const mixed = commit({ [harmonyApp]: harmonyRelease('1.0.2', 12, 'ai.xopc.other') });
  assert.equal(scope('harmony', release, mixed), 'true');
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

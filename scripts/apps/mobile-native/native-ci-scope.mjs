import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const packageVersion = /^(  "version": ")\d+\.\d+\.\d+(?=",$)/m;
const metadata = {
  'package.json': [packageVersion],
  'web/package.json': [packageVersion],
  'apps/mobile-harmony/AppScope/app.json5': [
    /^(    "versionName": ")\d+\.\d+\.\d+(?=",$)/m,
    /^(    "versionCode": )[1-9]\d*(?=,$)/m,
  ],
  'apps/mobile-android/app/build.gradle.kts': [
    /^( +versionName = ")\d+\.\d+\.\d+(?="$)/m,
    /^( +versionCode = )[1-9]\d*$/m,
  ],
  'apps/mobile-ios/project.yml': [/^( +MARKETING_VERSION: )(\d+\.\d+\.\d+)$/gm],
  'apps/mobile-ios/XopcMobile.xcodeproj/project.pbxproj': [/^(\t+MARKETING_VERSION = )(\d+\.\d+\.\d+)(?=;$)/gm],
};

const sharedInputs = [
  'native/xopc-link', 'packages/chart-spec', 'packages/markdown-math',
  'package.json', 'web/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs',
  'patches',
  'scripts/apps/mobile-native/native-ci-scope.mjs',
];

const nativeInputs = {
  android: ['apps/mobile-android', 'scripts/apps/mobile-native', '.github/workflows/mobile-android-ci.yml'],
  ios: ['apps/mobile-ios', '.github/workflows/mobile-ios-ci.yml', '.github/actions/ios-simulator-tests'],
  harmony: [
    'apps/mobile-harmony', 'packages/gateway-contract', 'scripts/encrypted-release-file.mjs',
    '.github/workflows/mobile-harmony-ci.yml',
  ],
};

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function onlyVersionChanged(base, head, path) {
  if (git('diff', '--summary', base, head, '--', path)) return false;
  const normalize = (source) => metadata[path].reduce(
    (result, pattern) => result.replace(pattern, '$1VERSION'),
    source,
  );
  return normalize(git('show', `${base}:${path}`)) === normalize(git('show', `${head}:${path}`));
}

function iosVersionsAgree(head) {
  const versions = Object.keys(metadata).filter((path) => path.startsWith('apps/mobile-ios/')).map((path) =>
    [...git('show', `${head}:${path}`).matchAll(metadata[path][0])].map((match) => match[2]),
  );
  return versions.every((values) => values.length > 0) && new Set(versions.flat()).size === 1;
}

function requiresNative(platform, base, head) {
  const isCommit = (sha) => /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha);
  if (!Object.hasOwn(nativeInputs, platform) || !isCommit(base) || !isCommit(head)) return true;

  try {
    git('cat-file', '-e', `${base}^{commit}`);
  } catch {
    git('fetch', '--no-tags', '--depth=1', 'origin', base);
  }

  const changes = git(
    'diff', '--no-renames', '--name-status', '-z', base, head, '--', ...sharedInputs, ...nativeInputs[platform],
  ).split('\0');
  for (let index = 0; index < changes.length - 1; index += 2) {
    const [status, path] = changes.slice(index, index + 2);
    if (status !== 'M' || !Object.hasOwn(metadata, path) || !onlyVersionChanged(base, head, path)) {
      console.error(`Native ${platform} check required by ${JSON.stringify(path)}`);
      return true;
    }
  }
  return platform === 'ios' && changes.some((path) => path.startsWith('apps/mobile-ios/')) && !iosVersionsAgree(head);
}

export function canReuseIosTests(base, head) {
  if (requiresNative('ios', base, head)) return false;
  try {
    git('merge-base', '--is-ancestor', base, head);
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
  // Ignore assets and implementations outside the iOS build. Unknown paths
  // require a new test, including changes to iOS workflow or test tooling.
  const unrelated = [
    'docs', 'src', 'web/src', 'web/public', 'electron', 'evals', 'skills', 'test', 'reports',
    'apps/mobile-android', 'apps/mobile-harmony', 'extensions',
    'packages/browser-ext', 'packages/extension-ui-sdk', 'packages/browser-control-contract',
    'packages/composer-core', 'packages/design-tokens', 'packages/endpoint-tools-client',
    'packages/endpoint-tools-protocol', 'packages/gateway-contract', 'packages/image-providers',
    'packages/realtime-client', 'packages/realtime-protocol',
    'README.md', 'README.zh-CN.md', 'AGENTS.md', 'DESIGN.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md',
    'Dockerfile', 'Dockerfile.cloud-cell', 'docker-compose.yml', 'docker-compose.dev.yml',
    'electron.vite.config.ts', 'vitest.config.ts', 'tsdown.config.ts', 'eslint.config.mjs', '.dependency-cruiser.cjs',
    '.github/workflows/ci.yml', '.github/workflows/dependency-audit.yml', '.github/workflows/docs.yml',
    '.github/workflows/electron-build.yml', '.github/workflows/mobile-android-ci.yml',
    '.github/workflows/mobile-android-release.yml', '.github/workflows/mobile-harmony-ci.yml',
    '.github/workflows/npm-publish.yml',
    '.github/workflows/npm-publish-extension-ui-sdk.yml', '.github/workflows/release-candidate.yml',
    '.github/workflows/release-candidate-recover.yml',
    '.github/workflows/skills-test.yml', '.github/workflows/test-suite.yml',
    '.github/workflows/cloud-cell-image.yml', '.github/workflows/coder-evals.yml',
    '.github/workflows/coder-evals-live.yml', '.github/workflows/windows-signpath-readiness.yml',
    '.github/actions/cloud-cell-smoke', 'scripts/plan-pr-checks.mjs', 'scripts/__tests__/plan-pr-checks.test.ts',
  ];
  const other = git('diff', '--no-renames', '--name-only', '-z', base, head, '--', '.',
    ...Object.keys(metadata).map((path) => `:(exclude)${path}`),
    ...unrelated.map((path) => `:(exclude)${path}`));
  return other === '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(requiresNative(...process.argv.slice(2)));
  } catch (error) {
    console.error(`Unable to determine native CI scope. Running the native check. ${error.message}`);
    console.log(true);
  }
}

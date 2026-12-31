import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const coreIgnored = [
  'docs/design/**', 'docs/adr/**', 'docs/articles/**', 'docs/mobile-reference/**', 'reports/**',
];

const dependencyConfig = [
  'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', 'patches/**',
];

const mobileShared = [
  ...dependencyConfig, 'native/xopc-link/**', 'packages/markdown-math/**', 'packages/chart-spec/**',
  'package.json', 'web/package.json',
];

export function planPrChecks(paths, baseRef) {
  const matches = (path, patterns) => patterns.some((pattern) => {
    // Node's globstar skips dotfiles and hidden directories in the Git diff.
    if (pattern.endsWith('/**')) return path.startsWith(pattern.slice(0, -2));
    return posix.matchesGlob(path, pattern);
  });
  const touches = (patterns) => paths.some((path) => matches(path, patterns));

  return {
    core: paths.some((path) => !matches(path, coreIgnored)),
    dependencies: paths.some((path) => posix.basename(path) === 'package.json') || touches([
      ...dependencyConfig, '.pnpmfile.mjs', '.github/workflows/ci.yml',
    ]),
    android: touches([
      ...mobileShared, 'apps/mobile-android/**', 'scripts/apps/mobile-native/**',
      '.github/workflows/mobile-android-ci.yml',
    ]),
    ios: touches([
      ...mobileShared, 'apps/mobile-ios/**', '.github/actions/ios-simulator-tests/**',
      '.github/workflows/mobile-ios-ci.yml', 'scripts/apps/mobile-native/native-ci-scope.mjs',
      'scripts/apps/mobile-native/native-ci-scope.test.mjs', 'scripts/apps/mobile-native/find-ios-test-evidence.mjs',
      'scripts/apps/mobile-native/find-ios-test-evidence.test.mjs',
    ]),
    harmony: touches([
      ...mobileShared, 'apps/mobile-harmony/**', 'packages/gateway-contract/**', 'packages/realtime-protocol/**',
      'packages/endpoint-tools-protocol/**', 'src/gateway/**', 'src/realtime/**', 'src/storage/**',
      'src/notifications/**', 'scripts/generate-brand-assets.mjs', 'scripts/encrypted-release-file.mjs',
      'scripts/apps/mobile-native/native-ci-scope.mjs', '.github/workflows/mobile-harmony-ci.yml',
    ]),
    cloud: baseRef === 'main' && touches([
      'Dockerfile.cloud-cell', '.dockerignore', '.github/actions/cloud-cell-smoke/**',
      '.github/workflows/ci.yml', '.github/workflows/cloud-cell-image.yml', 'scripts/cloud-cell-persistence-smoke.sh',
      'scripts/build-gateway-bundle.mjs', 'scripts/prepare-cloud-cell-runtime.mjs', 'src/gateway/cloud-cell-*',
      'src/storage/state-sync-exclusions.ts', 'src/extensions/install.ts', 'src/extensions/loader.ts',
      'src/agent/sandbox/sanitize-env-vars.ts',
    ]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Compare the result that Actions will test with the base used to create that merge commit.
  execFileSync('git', ['rev-parse', '--verify', 'HEAD^2'], { stdio: 'ignore' });
  const changedPaths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD', '--'], {
    encoding: 'utf8',
  }).split('\0').filter(Boolean);
  const checks = planPrChecks(changedPaths, process.env.GITHUB_BASE_REF);
  for (const [check, enabled] of Object.entries(checks)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${check}=${enabled}\n`);
  }
}

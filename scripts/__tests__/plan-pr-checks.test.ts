import { describe, expect, it } from 'vitest';

import { planPrChecks } from '../plan-pr-checks.mjs';

describe('planPrChecks', () => {
  it('allows an ignored docs-only PR to report a result without running the builds', () => {
    expect(planPrChecks(['docs/design/plan.md', 'reports/sample.md'], 'main')).toEqual({
      core: false, dependencies: false, android: false, ios: false, harmony: false, cloud: false,
    });
    expect(planPrChecks(['docs/design/plan.md', 'src/cli/index.ts'], 'main').core).toBe(true);
  });

  it.each(['pnpm-lock.yaml', 'web/package.json', 'patches/example.patch'])('preflights shared dependency input %s', (path) => {
    expect(planPrChecks([path], 'main')).toEqual({
      core: true, dependencies: true, android: true, ios: true, harmony: true, cloud: false,
    });
  });

  it('preflights workspace manifests outside the mobile build inputs', () => {
    expect(planPrChecks(['packages/extension-ui-sdk/package.json'], 'main')).toEqual({
      core: true, dependencies: true, android: false, ios: false, harmony: false, cloud: false,
    });
  });

  it.each(['.swiftlint.yml', '.swiftformat', '.swift-version', '.ci/config.yml'])(
    'runs iOS checks for hidden build input %s',
    (path) => {
      expect(planPrChecks([`apps/mobile-ios/${path}`], 'main')).toMatchObject({
        core: true, android: false, ios: true, harmony: false,
      });
    },
  );

  it('matches hidden paths within the selected directories only', () => {
    expect(planPrChecks(['apps/mobile-ios-old/.swiftformat'], 'main').ios).toBe(false);
    expect(planPrChecks(['docs/design/.draft/notes.md'], 'main').core).toBe(false);
    expect(planPrChecks(['packages/.internal/package.json'], 'main').dependencies).toBe(true);
    expect(planPrChecks(['patches/.hidden.patch'], 'main')).toMatchObject({
      dependencies: true, android: true, ios: true, harmony: true,
    });
  });

  it('routes platform-specific paths independently', () => {
    expect(planPrChecks(['apps/mobile-android/app/build.gradle.kts'], 'main')).toMatchObject({
      android: true, ios: false, harmony: false,
    });
    expect(planPrChecks(['.github/actions/ios-simulator-tests/action.yml'], 'main')).toMatchObject({
      android: false, ios: true, harmony: false,
    });
    expect(planPrChecks(['src/gateway/index.ts'], 'main')).toMatchObject({
      android: false, ios: false, harmony: true, cloud: false,
    });
  });

  it.each([
    'src/gateway/cloud-cell-state.ts',
    'src/storage/state-sync-exclusions.ts',
    '.github/actions/cloud-cell-smoke/action.yml',
    '.github/workflows/ci.yml',
  ])('routes Cloud smoke input %s only for PRs into main', (path) => {
    expect(planPrChecks([path], 'main').cloud).toBe(true);
    expect(planPrChecks([path], 'master').cloud).toBe(false);
  });
});

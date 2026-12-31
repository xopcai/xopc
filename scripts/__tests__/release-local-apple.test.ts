import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  isExpectedMacosUploadFile,
  nextLocalIosBuildNumber,
  sanitizeDirectEnv,
  selectMacKeychainIdentity,
  selectProvisioningProfile,
  verifyStagingChecksums,
  writeStagingChecksums,
} from '../release-local-apple.mjs';

const tempDirs: string[] = [];
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-local-apple-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('release-local-apple helpers', () => {
  it('selects the unique installed Developer ID for the release team', () => {
    const fingerprint = 'A'.repeat(40);
    const other = 'B'.repeat(40);
    const identity = `1) ${fingerprint} "Developer ID Application: Example (TEAM123456)"`;
    const identities = [
      identity,
      identity,
      `2) ${other} "Apple Distribution: Example (TEAM123456)"`,
      `3) ${other} "Developer ID Application: Other (TEAM000000)"`,
    ].join('\n');
    expect(selectMacKeychainIdentity(identities, 'TEAM123456')).toBe(fingerprint);
    expect(selectMacKeychainIdentity(identities, '')).toBeUndefined();
    expect(selectMacKeychainIdentity(
      identities + `\n4) ${other} "Developer ID Application: Another (TEAM123456)"`,
      'TEAM123456',
    )).toBeUndefined();
  });

  it('strips proxy variables by default and preserves them with keepProxy', () => {
    const input = {
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://127.0.0.1:7897/',
      HTTPS_PROXY: 'http://127.0.0.1:7897/',
      all_proxy: 'socks5://127.0.0.1:7897',
    };
    const direct = sanitizeDirectEnv(input);
    expect(direct.PATH).toBe('/usr/bin');
    expect(direct.HTTP_PROXY).toBeUndefined();
    expect(direct.HTTPS_PROXY).toBeUndefined();
    expect(direct.all_proxy).toBeUndefined();

    const kept = sanitizeDirectEnv(input, { keepProxy: true });
    expect(kept.HTTPS_PROXY).toBe('http://127.0.0.1:7897/');
  });

  it('generates strictly monotonic Apple-valid local iOS build numbers', () => {
    const dir = makeTempDir();
    const counter = join(dir, 'ios-build-counter.json');
    expect(nextLocalIosBuildNumber(counter)).toBe('2000.0.1');
    expect(nextLocalIosBuildNumber(counter)).toBe('2000.0.2');
    expect(nextLocalIosBuildNumber(counter, '2005.1.3')).toBe('2005.1.3');
    expect(() => nextLocalIosBuildNumber(counter, 'bad-ver')).toThrow('Invalid iOS build number');
  });

  it('selects the newest valid non-expired App Store provisioning profile', () => {
    const now = Date.parse('2026-12-31T00:00:00Z');
    const profiles = [
      {
        uuid: 'dev-profile',
        applicationIdentifier: 'TEAM123.ai.xopc.xopc',
        expirationDate: '2028-01-01T00:00:00Z',
        provisionedDevices: ['UDID1'],
        hasAppleSignIn: true,
      },
      {
        uuid: 'expired-profile',
        applicationIdentifier: 'TEAM123.ai.xopc.xopc',
        expirationDate: '2026-01-01T00:00:00Z',
        provisionedDevices: [],
        hasAppleSignIn: true,
      },
      {
        uuid: 'old-appstore',
        applicationIdentifier: 'TEAM123.ai.xopc.xopc',
        expirationDate: '2027-05-01T00:00:00Z',
        provisionedDevices: [],
        hasAppleSignIn: false,
      },
      {
        uuid: 'new-appstore-siwa',
        applicationIdentifier: 'TEAM123.ai.xopc.xopc',
        expirationDate: '2027-12-26T00:00:00Z',
        provisionedDevices: [],
        hasAppleSignIn: true,
      },
      {
        uuid: 'share-with-group',
        applicationIdentifier: 'TEAM123.ai.xopc.xopc.share',
        expirationDate: '2027-12-26T00:00:00Z',
        provisionedDevices: [],
        appGroups: ['group.ai.xopc.xopc'],
      },
    ];

    expect(selectProvisioningProfile(profiles, {
      teamId: 'TEAM123',
      bundleId: 'ai.xopc.xopc',
      preferAppleSignIn: true,
      now,
    }).uuid).toBe('new-appstore-siwa');

    expect(selectProvisioningProfile(profiles, {
      teamId: 'TEAM123',
      bundleId: 'ai.xopc.xopc.share',
      requireAppGroup: 'group.ai.xopc.xopc',
      now,
    }).uuid).toBe('share-with-group');

    expect(() => selectProvisioningProfile(profiles, {
      teamId: 'TEAM123',
      bundleId: 'ai.xopc.xopc.share',
      requireAppGroup: 'group.missing',
      now,
    })).toThrow('No valid non-expired App Store provisioning profile');
  });

  it('writes and strictly verifies staged SHA-256 checksums and identity', () => {
    const dir = makeTempDir();
    const sha = 'a'.repeat(40);
    writeFileSync(join(dir, 'xopc-ios.ipa'), 'ipa-bytes');
    writeFileSync(join(dir, 'identity.json'), JSON.stringify({ sha, version: '0.0.248', buildNumber: '2000.0.1' }));
    writeStagingChecksums(dir, ['xopc-ios.ipa', 'identity.json']);

    expect(verifyStagingChecksums(dir, { expectedSha: sha, expectedVersion: '0.0.248' })).toMatchObject({
      sha,
      version: '0.0.248',
      buildNumber: '2000.0.1',
    });

    expect(() => verifyStagingChecksums(dir, { expectedSha: 'b'.repeat(40) })).toThrow('does not match current HEAD');
    writeFileSync(join(dir, 'xopc-ios.ipa'), 'tampered');
    expect(() => verifyStagingChecksums(dir, { expectedSha: sha })).toThrow('SHA-256 mismatch');
  });

  it('allows versioned macOS artifacts, latest-mac.yml, and darwin dependency inventories', () => {
    expect(isExpectedMacosUploadFile('latest-mac.yml', '0.0.613')).toBe(true);
    expect(isExpectedMacosUploadFile('dependency-inventory-darwin-arm64.json', '0.0.613')).toBe(true);
    expect(isExpectedMacosUploadFile('dependency-inventory-darwin-x64.json', '0.0.613')).toBe(true);
    expect(isExpectedMacosUploadFile('xopc-0.0.613-arm64.dmg', '0.0.613')).toBe(true);
    expect(isExpectedMacosUploadFile('xopc-0.0.612-arm64.dmg', '0.0.613')).toBe(false);
    expect(isExpectedMacosUploadFile('dependency-inventory-linux-x64.json', '0.0.613')).toBe(false);
  });
});

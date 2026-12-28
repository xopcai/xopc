import { describe, expect, it } from 'vitest';

import {
  CLIENT_BUILD_HEADER,
  CLIENT_KIND_HEADER,
  CLIENT_PLATFORM_HEADER,
  CLIENT_VERSION_HEADER,
  buildClientMetadataHeaders,
  buildClientUserAgent,
  compareSemver,
  isDesktopClientKind,
  isMobileClientKind,
  parseClientMetadataFromHeaders,
  parseRequiredClientMetadataFromHeaders,
} from './client-metadata.js';

describe('client-metadata contract', () => {
  it('builds canonical headers and RFC 9110 User-Agent', () => {
    const meta = {
      kind: 'ios' as const,
      version: '0.1.37',
      build: '42',
      platform: 'ios' as const,
    };
    expect(buildClientMetadataHeaders(meta)).toEqual({
      [CLIENT_KIND_HEADER]: 'ios',
      [CLIENT_VERSION_HEADER]: '0.1.37',
      [CLIENT_BUILD_HEADER]: '42',
      [CLIENT_PLATFORM_HEADER]: 'ios',
    });
    expect(buildClientUserAgent(meta, { osVersion: '18.2' })).toBe(
      'xopc-ios/0.1.37 (ios; 18.2; build/42)',
    );
  });

  it('parses valid headers case-insensitively and drops malformed values', () => {
    const headers: Record<string, string> = {
      'x-xopc-client-kind': 'Android',
      'x-xopc-client-version': '0.0.241-beta',
      'x-xopc-client-build': '241',
      'x-xopc-client-platform': 'ANDROID',
    };
    const get = (name: string) => headers[name.toLowerCase()];
    expect(parseClientMetadataFromHeaders(get)).toEqual({
      kind: 'android',
      version: '0.0.241-beta',
      build: '241',
      platform: 'android',
    });
    expect(parseRequiredClientMetadataFromHeaders(get)).toEqual({
      kind: 'android',
      version: '0.0.241-beta',
      build: '241',
      platform: 'android',
    });

    const malformed: Record<string, string> = {
      'x-xopc-client-kind': 'mobile', // legacy coarse kind rejected
      'x-xopc-client-version': '1.0', // non-SemVer rejected
      'x-xopc-client-build': 'bad build with spaces',
      'x-xopc-client-platform': 'unknown-os',
    };
    expect(parseClientMetadataFromHeaders((name) => malformed[name.toLowerCase()])).toEqual({});
    expect(parseRequiredClientMetadataFromHeaders((name) => malformed[name.toLowerCase()])).toBeNull();
  });

  it('classifies mobile and desktop client kinds', () => {
    expect(isMobileClientKind('ios')).toBe(true);
    expect(isMobileClientKind('android')).toBe(true);
    expect(isMobileClientKind('harmony')).toBe(true);
    expect(isMobileClientKind('electron')).toBe(false);
    expect(isDesktopClientKind('electron')).toBe(true);
    expect(isDesktopClientKind('web')).toBe(false);
  });

  it('compares SemVer versions including prereleases', () => {
    expect(compareSemver('0.0.241', '0.0.241')).toBe(0);
    expect(compareSemver('0.0.241-beta', '0.0.241')).toBe(-1);
    expect(compareSemver('0.0.241-alpha.1', '0.0.241-beta.1')).toBe(-1);
    expect(compareSemver('0.1.0', '0.0.999')).toBe(1);
    expect(compareSemver('1.2.3+build.1', '1.2.3+build.2')).toBe(0);
  });
});

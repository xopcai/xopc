// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import {
  clearHistoryTraversal,
  isIosTouchPlatform,
  isRecentHistoryTraversal,
  markHistoryTraversal,
} from '@/lib/ios-history-traversal';

describe('ios-history-traversal', () => {
  afterEach(() => {
    clearHistoryTraversal();
  });

  it('detects iPhone, iPad, and iPadOS desktop-UA touch devices while excluding desktop macOS', () => {
    expect(isIosTouchPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)', 5)).toBe(true);
    expect(isIosTouchPlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5)).toBe(true);
    expect(isIosTouchPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIosTouchPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isIosTouchPlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5)).toBe(false);
  });

  it('tracks a finite suppression window after history traversal', () => {
    expect(isRecentHistoryTraversal(1000)).toBe(false);
    markHistoryTraversal(1000);
    expect(isRecentHistoryTraversal(1500)).toBe(true);
    expect(isRecentHistoryTraversal(3500)).toBe(true);
    expect(isRecentHistoryTraversal(3501)).toBe(false);
  });
});

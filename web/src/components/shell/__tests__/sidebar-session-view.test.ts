// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import {
  readSessionView,
  readSessionViewOrder,
  SESSION_VIEW_ORDER_STORAGE_KEY,
  SESSION_VIEW_STORAGE_KEY,
  SESSION_VIEWS,
} from '@/components/shell/sidebar-task-list/sidebar-task-list-shared';

afterEach(() => {
  localStorage.clear();
});

describe('sidebar session view preferences', () => {
  it('exposes only recent and projects views', () => {
    expect(SESSION_VIEWS).toEqual(['recent', 'projects']);
  });

  it('falls back to recent when legacy experts view was persisted', () => {
    localStorage.setItem(SESSION_VIEW_STORAGE_KEY, 'experts');
    expect(readSessionView()).toBe('recent');

    localStorage.setItem(SESSION_VIEW_STORAGE_KEY, 'projects');
    expect(readSessionView()).toBe('projects');
  });

  it('strips legacy experts from persisted view order while preserving user preference', () => {
    localStorage.setItem(SESSION_VIEW_ORDER_STORAGE_KEY, JSON.stringify(['experts', 'projects', 'recent']));
    expect(readSessionViewOrder()).toEqual(['projects', 'recent']);
  });
});

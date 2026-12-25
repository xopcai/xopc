import { describe, expect, it } from 'vitest';

import {
  APP_STARTER_TEMPLATES,
  deriveAppName,
  formatPermissionLabel,
} from '../app-templates';

describe('app-templates helpers', () => {
  it('derives clean short app names from Chinese and English prompts', () => {
    expect(deriveAppName('帮我做一个每日饮水与运动打卡小应用，支持离线记录', true)).toBe('每日饮水与运动打卡小应用');
    expect(deriveAppName('Build a Habit Tracker with daily streaks and charts', false)).toBe('Habit Tracker with d');
    expect(deriveAppName('   ', true)).toBe('我的应用');
    expect(deriveAppName('   ', false)).toBe('My App');
  });

  it('translates technical capability identifiers into human-readable labels', () => {
    expect(formatPermissionLabel('capability:xopc.records.write', true).label).toBe('写入应用数据表');
    expect(formatPermissionLabel('capability:xopc.notes.list', false).label).toBe('List your notes');
    expect(formatPermissionLabel('theme', true).label).toBe('界面外观与暗色模式');
    expect(formatPermissionLabel('capability:xopc.custom.foo', true).label).toBe('访问能力（custom.foo）');
  });

  it('provides self-contained interactive demo HTML for every starter template', () => {
    expect(APP_STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const tpl of APP_STARTER_TEMPLATES) {
      expect(tpl.titleZh.length).toBeGreaterThan(0);
      expect(tpl.ideaZh.length).toBeGreaterThan(10);
      expect(tpl.previewHtml).toContain('<!doctype html>');
      expect(tpl.previewHtml).toContain('<script>');
    }
  });
});

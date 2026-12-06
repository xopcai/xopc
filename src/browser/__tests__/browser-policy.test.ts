import { describe, expect, it } from 'vitest';

import type { BrowserNode } from '@xopcai/browser-control-contract';

import { classifyBrowserRisk } from '../policy/browser-policy.js';

const node = (states: string[]): BrowserNode => ({
  ref: 'e1',
  role: 'textbox',
  name: 'Field',
  states,
});

describe('browser action risk policy', () => {
  it('classifies submit actions as external effects', () => {
    expect(classifyBrowserRisk({ action: 'fill', revision: 1, ref: 'e1', value: 'hello', submit: true }, node([])))
      .toBe('external_effect');
    expect(classifyBrowserRisk({ action: 'click', revision: 1, ref: 'e1' }, node(['submit'])))
      .toBe('external_effect');
    expect(classifyBrowserRisk({ action: 'press', revision: 1, key: 'Enter' }, node(['submit'])))
      .toBe('external_effect');
  });

  it('classifies protected fields as sensitive', () => {
    expect(classifyBrowserRisk({ action: 'fill', revision: 1, ref: 'e1', value: '123' }, node(['sensitive'])))
      .toBe('sensitive');
  });

  it('requires the action policy for a coordinate click without a semantic target', () => {
    expect(classifyBrowserRisk({ action: 'click_at', x: 50, y: 50 })).toBe('external_effect');
  });

  it('avoids false positives on article links and read-only search submit buttons', () => {
    expect(classifyBrowserRisk(
      { action: 'click', revision: 1, ref: 'e1' },
      { ref: 'e1', role: 'link', name: 'First post', states: [] },
    )).toBe('read');
    expect(classifyBrowserRisk(
      { action: 'click', revision: 1, ref: 'e1' },
      { ref: 'e1', role: 'button', name: 'Search', states: ['submit', 'get-form'] },
    )).toBe('draft');
    expect(classifyBrowserRisk(
      { action: 'click', revision: 1, ref: 'e1' },
      { ref: 'e1', role: 'button', name: 'Search', states: ['submit'] },
    )).toBe('external_effect');
    expect(classifyBrowserRisk(
      { action: 'click', revision: 1, ref: 'e1' },
      { ref: 'e1', role: 'button', name: 'Publish', states: ['submit'] },
    )).toBe('external_effect');
    expect(classifyBrowserRisk(
      { action: 'click', revision: 1, ref: 'e1' },
      { ref: 'e1', role: 'link', name: 'Delete account', states: [] },
    )).toBe('destructive');
  });
});

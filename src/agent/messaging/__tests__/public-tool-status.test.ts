import { describe, expect, it } from 'vitest';

import {
  formatChannelAmbientToolStatus,
  formatCliToolLine,
  formatHumanToolTarget,
} from '../public-tool-status.js';

describe('public-tool-status', () => {
  it('extracts concise redacted human targets for files, URLs, queries, and commands', () => {
    expect(formatHumanToolTarget('read_file', { path: '/Users/demo/repo/src/config/schema.ts' }))
      .toBe('schema.ts');
    expect(formatHumanToolTarget('read_file', { path: '/Users/demo/repo/src/config/index.ts' }))
      .toBe('config/index.ts');
    expect(formatHumanToolTarget('web_fetch', { url: 'https://www.docs.xopc.ai/guide?api_key=secret' }))
      .toBe('docs.xopc.ai/guide');
    expect(formatHumanToolTarget('web_search', { query: 'Meta Muse UX 2026' }))
      .toBe('Meta Muse UX 2026');
    expect(formatHumanToolTarget('exec_command', { command: 'OPENAI_API_KEY=sk-1234567890abcdef1234 pnpm test' }))
      .not.toContain('sk-1234567890abcdef1234');
  });

  it('produces calm Muse Layer-1 channel statuses and suppresses preparation tools', () => {
    expect(formatChannelAmbientToolStatus('tool_search')).toBeNull();
    expect(formatChannelAmbientToolStatus('skill_view')).toBeNull();
    expect(formatChannelAmbientToolStatus('web_search')).toBe('Searching the web…');
    expect(formatChannelAmbientToolStatus('read_file')).toBe('Reading files…');
    expect(formatChannelAmbientToolStatus('computer_use')).toBe('Working on your computer…');
    expect(formatChannelAmbientToolStatus('browser_use')).toBe('Browsing the web…');
  });

  it('formats readable CLI start, done, and error lines with targets and timing', () => {
    expect(formatCliToolLine('read_file', { path: 'src/agent/service.ts' }, 'start'))
      .toBe('📄 Reading · service.ts…');
    expect(formatCliToolLine('read_file', { path: 'src/agent/service.ts' }, 'done', 240))
      .toBe('✓ Read · service.ts (240ms)');
    expect(formatCliToolLine('exec_command', { command: 'pnpm test' }, 'error', 1500))
      .toBe('✗ Command failed · pnpm test (1.5s)');
  });
});

import { describe, expect, it } from 'vitest';

import { NO_REPLY } from '../../messaging/no-reply.js';
import { buildSubagentContextSection, buildSubagentSystemPrompt } from '../subagent-context.js';

describe('buildSubagentContextSection', () => {
  it('includes task and parent-agent rules', () => {
    const section = buildSubagentContextSection({
      goal: 'Fix the bug in auth.ts',
      context: 'See tests/auth.test.ts',
      workspace: '/workspace/main',
      requesterConversationId: 'agent:main:webchat:direct:u1',
      childConversationId: 'subagent:task-1',
    });
    expect(section).toContain('# Subagent Context');
    expect(section).toContain('Fix the bug in auth.ts');
    expect(section).toContain('parent agent');
    expect(section).toContain('See tests/auth.test.ts');
    expect(section).toContain(NO_REPLY);
  });
});

describe('buildSubagentSystemPrompt', () => {
  it('builds minimal prompt with tooling and subagent context below boundary', () => {
    const prompt = buildSubagentSystemPrompt({
      goal: 'Summarize README',
      workspace: '/workspace/main',
      toolNames: ['read_file', 'grep'],
      responseLanguage: 'zh-CN',
    });
    expect(prompt).toContain('## Tooling');
    expect(prompt).toContain('- read_file:');
    expect(prompt).not.toContain('## Memory Recall');
    expect(prompt).toContain('## Subagent Context');
    expect(prompt).toContain('Summarize README');
    expect(prompt).toContain('Write all user-facing prose in Simplified Chinese.');
  });

  it('keeps browser goals out of the reusable system message without dropping context', () => {
    const common = { mode: 'browser', context: 'Existing tab' };
    const prompt = buildSubagentSystemPrompt({ ...common, goal: 'Search for cats' });
    expect(prompt).toContain('Existing tab');
    const alternate = buildSubagentSystemPrompt({ ...common, context: 'Another tab', goal: 'Find a bird' });
    expect(prompt.split('## Context')[0]).toEqual(alternate.split('## Context')[0]);
    expect(prompt.indexOf('## Efficient Browsing Rules')).toBeLessThan(prompt.indexOf('Existing tab'));
    expect(prompt).not.toContain('Search for cats');
    expect(prompt).toEqual(buildSubagentSystemPrompt({ ...common, goal: 'Search for dogs' }));
  });

  it('keeps read-only Chrome guidance scoped to the attached document', () => {
    const prompt = buildSubagentSystemPrompt({
      mode: 'browser', goal: 'Read the current document',
      browserProfile: {
        driver: 'chrome_attached_tab', label: 'Chrome', capabilities: ['dom', 'query_dom', 'extract', 'visual'],
        constraints: ['read_only', 'no_tabs', 'same_origin_only', 'no_takeover'],
      },
    });
    expect(prompt).toContain('read-only');
    expect(prompt).toContain('ariaSnapshot');
    expect(prompt).not.toMatch(/read_pages|click_at|request_user/);
  });

  it('adapts browser subagent prompt to active browser runtime profile', () => {
    const attachedPrompt = buildSubagentSystemPrompt({
      goal: 'Check the attached Chrome tab',
      mode: 'browser',
      browserProfile: {
        driver: 'chrome_attached_tab',
        label: 'Chrome extension (attached user tab)',
        capabilities: ['dom', 'extract', 'query_dom', 'visual', 'takeover'],
        constraints: ['same_origin_only', 'no_tabs', 'no_uploads'],
        origin: 'https://example.com',
      },
    });
    expect(attachedPrompt).toContain('## Active Browser Runtime');
    expect(attachedPrompt).toContain('chrome_attached_tab');
    expect(attachedPrompt).toContain('constraints=[same_origin_only');

    const managedPrompt = buildSubagentSystemPrompt({
      goal: 'Compare flight prices',
      mode: 'browser',
      toolNames: ['browser'],
      modelSupportsVision: true,
      browserProfile: {
        driver: 'electron_managed',
        label: 'Electron built-in browser',
        capabilities: ['dom', 'extract', 'query_dom', 'history', 'network', 'visual', 'tabs', 'upload', 'takeover'],
        constraints: [],
      },
    });
    expect(managedPrompt).toContain('electron_managed');
    expect(managedPrompt).toContain('browser({ code })');
    expect(managedPrompt).toContain('ariaSnapshot');
    expect(managedPrompt).toContain('vault.list()');
    expect(managedPrompt).toContain('user.takeover');
  });
});

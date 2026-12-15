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
    expect(prompt).toContain('query_dom');
    expect(prompt).not.toMatch(/navigate|read_pages|click_at|request_user|sequence/);
  });

  it('does not suggest selectors on extraction-only drivers', () => {
    const prompt = buildSubagentSystemPrompt({
      goal: 'Compare schedules', mode: 'browser',
      browserProfile: { driver: 'playwright', label: 'Limited', capabilities: ['dom', 'extract'], constraints: [] },
    });
    expect(prompt).toContain('`read_pages`');
    expect(prompt).not.toMatch(/query_dom|a\[href\]|run_script/);
  });

  it('adapts browser subagent prompt to active browser runtime capabilities', () => {
    const embeddedPrompt = buildSubagentSystemPrompt({
      goal: 'Check the active side tab',
      mode: 'browser',
      browserProfile: {
        driver: 'electron_embedded_tab',
        label: 'Electron built-in side tab (granted)',
        capabilities: ['dom', 'takeover'],
        constraints: ['same_origin_only', 'no_screenshots', 'no_uploads', 'no_tabs', 'consequential_denied'],
        origin: 'https://example.com',
      },
    });
    expect(embeddedPrompt).toContain('## Active Browser Runtime');
    expect(embeddedPrompt).toContain('electron_embedded_tab');
    expect(embeddedPrompt).toContain('constraints=[same_origin_only');
    expect(embeddedPrompt).not.toContain('action="webmcp_call"');
    expect(embeddedPrompt).not.toContain('click(target=');
    expect(embeddedPrompt).not.toContain('`run_script`');
    expect(embeddedPrompt).not.toContain('`read_pages`');

    const managedPrompt = buildSubagentSystemPrompt({
      goal: 'Compare flight prices',
      mode: 'browser',
      browserProfile: {
        driver: 'electron_managed',
        label: 'Electron built-in browser',
        capabilities: ['dom', 'extract', 'query_dom', 'history', 'script', 'network', 'visual', 'visual_grounding', 'tabs', 'upload', 'webmcp', 'takeover'],
        constraints: [],
      },
    });
    expect(managedPrompt).toContain('electron_managed');
    expect(managedPrompt).toContain('2–12 observed same-origin paths');
    expect(managedPrompt).toContain('Never repeat a write');
    expect(managedPrompt).toContain('`query_dom');
    expect(managedPrompt).toContain('`network');
    expect(managedPrompt).toContain('click(target=..., zoom=true)');
    expect(managedPrompt).toContain('action="webmcp_call"');
  });
});

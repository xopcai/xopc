import { describe, expect, it } from 'vitest';

import { NO_REPLY } from '../../messaging/no-reply.js';
import { splitPromptCacheBoundary } from '../cache-boundary.js';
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
  it('places static subagent rules before PROMPT_CACHE_BOUNDARY and dynamic goal/context after', () => {
    const promptA = buildSubagentSystemPrompt({
      goal: 'Summarize README',
      context: 'Focus on installation steps',
      workspace: '/workspace/main',
      requesterConversationId: 'conv-req-1',
      childConversationId: 'conv-child-1',
      toolNames: ['read_file', 'grep'],
      responseLanguage: 'zh-CN',
    });
    const promptB = buildSubagentSystemPrompt({
      goal: 'Audit authentication middleware',
      context: 'Check session expiration handling',
      workspace: '/workspace/main',
      requesterConversationId: 'conv-req-2',
      childConversationId: 'conv-child-2',
      toolNames: ['read_file', 'grep'],
      responseLanguage: 'zh-CN',
    });

    const splitA = splitPromptCacheBoundary(promptA);
    const splitB = splitPromptCacheBoundary(promptB);
    expect(splitA).toBeDefined();
    expect(splitB).toBeDefined();

    // Stable prefix must be byte-for-byte identical across different delegations.
    expect(splitA!.stablePrefix).toBe(splitB!.stablePrefix);

    // Static sections live before the boundary.
    expect(splitA!.stablePrefix).toContain('## Tooling');
    expect(splitA!.stablePrefix).toContain('- read_file:');
    expect(splitA!.stablePrefix).not.toContain('## Memory Recall');
    expect(splitA!.stablePrefix).toContain('Write all user-facing prose in Simplified Chinese.');
    expect(splitA!.stablePrefix).toContain('## Subagent Rules');
    expect(splitA!.stablePrefix).toContain('### Rules');
    expect(splitA!.stablePrefix).toContain('### Output Format');
    expect(splitA!.stablePrefix).toContain("### What You DON'T Do");
    expect(splitA!.stablePrefix).toContain('### Sub-Agent Spawning');
    expect(splitA!.stablePrefix).toContain(NO_REPLY);

    // Dynamic fields must not leak into the cached stable prefix.
    expect(splitA!.stablePrefix).not.toContain('Summarize README');
    expect(splitA!.stablePrefix).not.toContain('Focus on installation steps');
    expect(splitA!.stablePrefix).not.toContain('conv-req-1');

    // Only dynamic goal/context/session info lives after the boundary.
    expect(splitA!.dynamicSuffix).toContain('## Subagent Context');
    expect(splitA!.dynamicSuffix).toContain('Summarize README');
    expect(splitA!.dynamicSuffix).toContain('Focus on installation steps');
    expect(splitA!.dynamicSuffix).toContain('conv-req-1');
    expect(splitA!.dynamicSuffix).toContain('conv-child-1');
    expect(splitA!.dynamicSuffix).not.toContain('## Subagent Rules');
    expect(splitA!.dynamicSuffix).not.toContain("### What You DON'T Do");
    expect(splitA!.dynamicSuffix).not.toContain('## Current Agent profile');
    expect(splitA!.dynamicSuffix).not.toContain(NO_REPLY);
  });

  it('keeps browser goals out of the reusable system message and splits dynamic context at cache boundary', () => {
    const common = { mode: 'browser', context: 'Existing tab' };
    const prompt = buildSubagentSystemPrompt({ ...common, goal: 'Search for cats' });
    expect(prompt).toContain('Existing tab');
    const alternate = buildSubagentSystemPrompt({ ...common, context: 'Another tab', goal: 'Find a bird' });
    expect(prompt.split('## Context')[0]).toEqual(alternate.split('## Context')[0]);
    expect(prompt.indexOf('## Efficient Browsing Rules')).toBeLessThan(prompt.indexOf('Existing tab'));
    expect(prompt).not.toContain('Search for cats');
    expect(prompt).toEqual(buildSubagentSystemPrompt({ ...common, goal: 'Search for dogs' }));

    const splitA = splitPromptCacheBoundary(prompt);
    const splitB = splitPromptCacheBoundary(alternate);
    expect(splitA).toBeDefined();
    expect(splitB).toBeDefined();
    expect(splitA!.stablePrefix).toBe(splitB!.stablePrefix);
    expect(splitA!.stablePrefix).toContain('## Security & Grounding Rules');
    expect(splitA!.stablePrefix).toContain('## Efficient Browsing Rules');
    expect(splitA!.stablePrefix).toContain(NO_REPLY);
    expect(splitA!.stablePrefix).not.toContain('Existing tab');
    expect(splitA!.dynamicSuffix).toContain('## Context');
    expect(splitA!.dynamicSuffix).toContain('Existing tab');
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

  it('adapts browser subagent prompt to active browser runtime profile and keeps origin dynamic', () => {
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
    const attachedOtherOrigin = buildSubagentSystemPrompt({
      goal: 'Check another tab',
      mode: 'browser',
      browserProfile: {
        driver: 'chrome_attached_tab',
        label: 'Chrome extension (attached user tab)',
        capabilities: ['dom', 'extract', 'query_dom', 'visual', 'takeover'],
        constraints: ['same_origin_only', 'no_tabs', 'no_uploads'],
        origin: 'https://other.example.org',
      },
    });
    expect(attachedPrompt).toContain('## Active Browser Runtime');
    expect(attachedPrompt).toContain('chrome_attached_tab');
    expect(attachedPrompt).toContain('constraints=[same_origin_only');

    const splitOne = splitPromptCacheBoundary(attachedPrompt);
    const splitTwo = splitPromptCacheBoundary(attachedOtherOrigin);
    expect(splitOne).toBeDefined();
    expect(splitTwo).toBeDefined();
    expect(splitOne!.stablePrefix).toBe(splitTwo!.stablePrefix);
    expect(splitOne!.dynamicSuffix).toContain('## Active Browser Runtime');
    expect(splitOne!.dynamicSuffix).toContain('https://example.com');
    expect(splitOne!.stablePrefix).not.toContain('https://example.com');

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
    expect(managedPrompt).toContain('page.observe()');
    expect(managedPrompt).toContain('browser_request_input');
    expect(managedPrompt).toContain('browser_takeover');
  });
});

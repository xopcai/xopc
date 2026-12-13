import { describe, expect, it } from 'vitest';

import { getConversationalConfigurationGuide } from '../conversational-configuration-guide.js';
import { buildProactiveDataAccessGuide } from '../proactive-data-access.js';
import { buildToolingSection } from '../sections/tooling.js';

describe('browser subagent routing guidance', () => {
  it('steers interactive web and localhost UI tasks to delegate_subagent(mode="browser") when both tools are registered', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'exec_command', 'web_search', 'web_fetch', 'browser_use', 'delegate_subagent'],
    });
    expect(section).toContain('delegate_subagent(mode="browser"');
    expect(section).toContain('resumeId');
    expect(section).toContain('localhost');
    expect(section).toContain('Reserve `web_search`/`web_fetch` for static documentation');
  });

  it('omits browser delegation routing when browser_use is not registered', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'exec_command', 'web_search', 'web_fetch', 'delegate_subagent'],
    });
    expect(section).not.toContain('Live web & browser UI tasks');
    expect(section).not.toContain('delegate_subagent(mode="browser"');
  });

  it('falls back to direct browser_use guidance when delegate_subagent is unavailable', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'web_search', 'browser_use'],
    });
    expect(section).toContain('Live web & browser UI tasks');
    expect(section).toContain('use `browser_use` directly');
    expect(section).not.toContain('delegate_subagent(mode="browser"');
  });

  it('aligns proactive data access and conversational configuration guides with mode="browser" delegation', () => {
    const proactive = buildProactiveDataAccessGuide({
      agentId: 'main',
      toolNames: ['tool_search', 'browser_use', 'delegate_subagent'],
    });
    expect(proactive).toContain('delegate_subagent(mode="browser"');
    expect(proactive).toContain('resumeId');
    expect(proactive).toContain('browser_use(action="request_user")');

    const configGuide = getConversationalConfigurationGuide(['xopc_use', 'browser_use', 'delegate_subagent']);
    expect(configGuide).toContain('`delegate_subagent(mode="browser")`');
    expect(configGuide).toContain('resumeId');
  });

  it('aligns Personal Agent browser delegation with delegate_task instead of conflicting delegate_subagent instructions', () => {
    const section = buildToolingSection({
      promptRole: 'personal',
      toolNames: ['read_file', 'browser_use', 'delegate_task', 'delegate_subagent'],
    });
    expect(section).toContain('delegate_task(command="submit")');
    expect(section).not.toContain('call `delegate_subagent(mode="browser"');

    const proactive = buildProactiveDataAccessGuide({
      agentId: 'personal-1',
      promptRole: 'personal',
      toolNames: ['tool_search', 'browser_use', 'delegate_task', 'delegate_subagent'],
    });
    expect(proactive).toContain('delegate_task(command="submit")');
    expect(proactive).not.toContain('call `delegate_subagent(mode="browser"');
  });
});

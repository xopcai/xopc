import { describe, expect, it } from 'vitest';

import { getConversationalConfigurationGuide } from '../conversational-configuration-guide.js';
import { buildProactiveDataAccessGuide } from '../proactive-data-access.js';
import { buildToolingSection } from '../sections/tooling.js';

describe('browser subagent routing guidance', () => {
  it('steers interactive web and localhost UI tasks to delegate_subagent(mode="browser") when both tools are registered', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'exec_command', 'web_search', 'web_fetch', 'browser', 'delegate_subagent'],
    });
    expect(section).toContain('delegate_subagent(mode="browser"');
    expect(section).toContain('resumeId');
    expect(section).toContain('localhost');
    expect(section).toContain('Reserve `web_search`/`web_fetch` for static documentation');
  });

  it('omits browser delegation routing when browser is not registered', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'exec_command', 'web_search', 'web_fetch', 'delegate_subagent'],
    });
    expect(section).not.toContain('Live web & browser UI tasks');
    expect(section).not.toContain('delegate_subagent(mode="browser"');
  });

  it('falls back to direct browser guidance when delegate_subagent is unavailable', () => {
    const section = buildToolingSection({
      toolNames: ['read_file', 'web_search', 'browser'],
    });
    expect(section).toContain('Live web & browser UI tasks');
    expect(section).toContain('use `browser({ code })`');
    expect(section).not.toContain('delegate_subagent(mode="browser"');
  });

  it('aligns proactive data access and conversational configuration guides with mode="browser" delegation', () => {
    const proactive = buildProactiveDataAccessGuide({
      agentId: 'main',
      toolNames: ['tool_search', 'browser', 'delegate_subagent'],
    });
    expect(proactive).toContain('per Tooling');
    expect(proactive).toContain('browser_request_input');
    expect(proactive).toContain('browser_takeover');

    const configGuide = getConversationalConfigurationGuide(['xopc_use', 'browser', 'delegate_subagent']);
    expect(configGuide).toContain('browser route in Tooling');
  });

  it('keeps live browsing with the same owner for the resident assistant', () => {
    const section = buildToolingSection({
      promptRole: 'personal',
      toolNames: ['read_file', 'browser', 'delegate_task', 'delegate_subagent'],
    });
    expect(section).toContain('delegate_subagent(mode="browser"');
    expect(section).not.toContain('delegate_task(command="submit")');

    const proactive = buildProactiveDataAccessGuide({
      agentId: 'personal-1',
      promptRole: 'personal',
      toolNames: ['tool_search', 'browser', 'delegate_task', 'delegate_subagent'],
    });
    expect(proactive).not.toContain('delegate_task(command="submit")');
    expect(proactive).not.toContain('call `delegate_subagent(mode="browser"');
  });
});

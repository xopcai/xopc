import { describe, expect, it } from 'vitest';

import { buildPersonalAssistantSection } from '../prompts.js';
import { buildSystemPrompt } from '../../agent/prompt/system-prompt.js';

describe('unified personal assistant prompt section', () => {
  it('only includes guidance for registered personal tools', () => {
    const bare = buildPersonalAssistantSection(['read_file', 'exec_command']);
    expect(bare).toContain('## Personal Assistant');
    expect(bare).toContain('Handle requests directly by default using your full standard capabilities');
    for (const tool of ['personal_task', 'personal_result', 'personal_attention', 'personal_inbox']) {
      expect(bare).not.toContain(tool);
    }

    const withAll = buildPersonalAssistantSection([
      'personal_task',
      'personal_result',
      'personal_attention',
      'personal_inbox',
    ]);
    for (const tool of ['personal_task', 'personal_result', 'personal_attention', 'personal_inbox']) {
      expect(withAll).toContain(tool);
    }
    for (const retired of [
      'personal_request',
      'personal_read',
      'personal_note',
      'personal_calendar',
      'personal_schedule',
      'personal_self_config',
      'personal_memory',
      'personal_capability',
    ]) {
      expect(withAll).not.toContain(retired);
    }
  });

  it('appends Personal Assistant onto the full unified agent prompt and preserves custom instructions', () => {
    const custom = 'My exact convention stays: answer in Chinese without headings.';
    const prompt = buildSystemPrompt('/workspace', {
      promptRole: 'personal',
      customInstructions: custom,
      toolNames: ['read_file', 'exec_command', 'personal_task'],
    });
    expect(prompt).toContain('## Safety');
    expect(prompt).toContain('## Personal Assistant');
    expect(prompt).toContain('personal_task(command="submit")');
    expect(prompt).toContain(custom);
    expect(prompt).not.toContain('personal_result');
    expect(prompt).not.toContain('personal_attention');
    expect(prompt).not.toContain('personal_inbox');
  });

  it('omits Personal Assistant section for standard agent prompts', () => {
    const prompt = buildSystemPrompt('/workspace', {
      toolNames: ['read_file', 'exec_command'],
    });
    expect(prompt).toContain('## Safety');
    expect(prompt).not.toContain('## Personal Assistant');
  });
});

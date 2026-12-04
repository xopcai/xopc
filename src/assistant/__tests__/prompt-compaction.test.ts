import { describe, expect, it } from 'vitest';

import { buildAssistantPromptSection } from '../prompts.js';
import { buildSystemPrompt } from '../../agent/prompt/system-prompt.js';

describe('unified personal assistant prompt section', () => {
  it('only includes guidance for registered personal tools', () => {
    const bare = buildAssistantPromptSection(['read_file', 'exec_command']);
    expect(bare).toContain('## Personal Assistant');
    expect(bare).toContain('Handle requests directly by default using your full standard capabilities');
    for (const tool of ['delegate_task', 'read_task_result', 'follow_up', 'inbox']) {
      expect(bare).not.toContain(tool);
    }

    const withAll = buildAssistantPromptSection([
      'delegate_task',
      'read_task_result',
      'follow_up',
      'inbox',
    ]);
    for (const tool of ['delegate_task', 'read_task_result', 'follow_up', 'inbox']) {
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
      toolNames: ['read_file', 'exec_command', 'delegate_task'],
    });
    expect(prompt).toContain('## Safety');
    expect(prompt).toContain('## Personal Assistant');
    expect(prompt).toContain('delegate_task(command="submit")');
    expect(prompt).toContain(custom);
    expect(prompt).not.toContain('read_task_result');
    expect(prompt).not.toContain('`follow_up(');
    expect(prompt).not.toContain('`inbox(');
  });

  it('omits Personal Assistant section for standard agent prompts', () => {
    const prompt = buildSystemPrompt('/workspace', {
      toolNames: ['read_file', 'exec_command'],
    });
    expect(prompt).toContain('## Safety');
    expect(prompt).not.toContain('## Personal Assistant');
  });
});

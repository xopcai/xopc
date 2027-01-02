import { describe, expect, it, vi } from 'vitest';

import {
  assistantAgentCreatePrompt,
  assistantAutomationCreatePrompt,
  assistantFindSkillsPrompt,
  navigateToAssistantCreation,
  resolveAssistantCreationSeed,
} from '@/features/chat/composer/assistant-chat-handoff';

describe('assistant creation handoff', () => {
  it('combines skill token and places caret inside empty quote placeholders', () => {
    const prompt = assistantAgentCreatePrompt(true);
    const seed = resolveAssistantCreationSeed({ skill: 'design-agent', text: prompt });
    expect(seed.text).toBe(`/skill:design-agent ${prompt}`);
    expect(seed.caretOffset).toBe(seed.text.indexOf('「」') + 1);
  });

  it('scopes automation prompts to a project when provided', () => {
    expect(assistantAutomationCreatePrompt({ projectId: 'proj-1', projectName: 'Alpha', zh: true }))
      .toBe('在项目「Alpha」下，帮我设一个自动化：每');
    expect(assistantAutomationCreatePrompt({ prompt: 'Summarize blockers every Friday', projectId: 'proj-1', zh: false }))
      .toBe('For project "proj-1", Summarize blockers every Friday');
  });

  it('formats find-skills prompts for both empty and populated search queries', () => {
    expect(assistantFindSkillsPrompt('', true)).toContain('「」');
    expect(assistantFindSkillsPrompt('calendar sync', false)).toContain('"calendar sync"');
  });

  it('navigates to /assistant with router handoff state', () => {
    const navigate = vi.fn();
    navigateToAssistantCreation(navigate, {
      skill: 'define-task',
      text: 'Refine task',
      autoSend: false,
    });
    expect(navigate).toHaveBeenCalledWith('/assistant', {
      state: {
        assistantHandoff: {
          skill: 'define-task',
          text: 'Refine task',
          autoSend: false,
        },
      },
    });
  });
});

import { describe, expect, it } from 'vitest';

import { SystemPromptBuilder } from '../service-prompt-builder.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { requireXopcDatabase } from '../../../storage/sqlite/connection.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { applyUserProfilePatch } from '../../../user-model/profile.js';
import { PROMPT_CACHE_BOUNDARY } from '../cache-boundary.js';

describe('SystemPromptBuilder project scope', () => {
  it('keeps the base prompt and project context with custom instructions', () => {
    const builder = new SystemPromptBuilder({
      workspace: '/workspace/default',
      config: {} as never,
      skillManager: {
        getPromptForSkillAllowlist: () => '',
      } as never,
    });

    const prompt = builder.build([], {
      customInstructions: 'You are a focused specialist.',
      activeProjectContext: '# Active Project\n\nProject: xopc',
    });

    expect(prompt).toContain('You are a focused specialist.');
    expect(prompt).toContain('## Safety');
    expect(prompt).toContain('## Response Language');
    expect(prompt).toContain('# Active Project');
    expect(prompt).toContain('Project: xopc');
  });
});

describe('SystemPromptBuilder cache stability', () => {
  it('places the skill catalog in the stable prefix', () => {
    const builder = new SystemPromptBuilder({
      workspace: '/workspace/default',
      config: {} as never,
      skillManager: {
        getPromptForSkillAllowlist: () => '<available_skills>demo</available_skills>',
      } as never,
    });

    const prompt = builder.build([], { activeProjectContext: '# Active Project\n\nvolatile' });
    const boundary = prompt.indexOf(PROMPT_CACHE_BOUNDARY);
    expect(boundary).toBeGreaterThan(0);
    expect(prompt.indexOf('<available_skills>')).toBeLessThan(boundary);
    expect(prompt.indexOf('# Active Project')).toBeGreaterThan(boundary);
  });
});

describe('SystemPromptBuilder runtime responsibility', () => {
  it('appends Personal Assistant guidance onto the unified agent prompt only for the actual personal conversation', () => {
    requireXopcDatabase();
    const agentId = assistantAgentId('local-owner');
    const personal = createConversation({ agentId, customData: { assistant: true },
      routing: { agentId, source: 'webchat', accountId: 'default', peerKind: 'direct', peerId: 'owner' } }).key;
    const worker = createConversation({ agentId,
      routing: { agentId, source: 'subagent', accountId: 'default', peerKind: 'direct', peerId: 'worker' } }).key;
    const builder = new SystemPromptBuilder({ workspace: '/workspace', config: {} as never,
      skillManager: { getPromptForSkillAllowlist: () => '' } as never });
    const prompt = builder.build([], { conversationId: personal, customInstructions: 'USER_CUSTOM_RULE',
      registeredToolNames: ['delegate_task', 'read_file', 'read_task_result'],
      agentProfile: { name: 'Ada' } });
    expect(prompt).toContain('## Personal Assistant');
    expect(prompt).toContain('USER_CUSTOM_RULE');
    expect(prompt).toContain('Handle requests directly by default using your full standard capabilities');
    expect(prompt).toContain('delegate_task(command="submit")');
    expect(prompt).toContain('## Safety');
    expect(prompt).toContain('## Action Trust Boundary');
    expect(prompt).toContain('## Response Language');
    expect(prompt).toContain('## Execution Bias');
    expect(prompt).toContain('## Problem Solving');
    expect(prompt).toContain('## Human Collaboration');

    const workerPrompt = builder.build([], { conversationId: worker, registeredToolNames: ['read_file'] });
    expect(workerPrompt).not.toContain('## Personal Assistant');
    const fullWorkerPrompt = builder.build([], { conversationId: worker, promptMode: 'full', registeredToolNames: ['read_file'] });
    expect(fullWorkerPrompt).toContain('## Execution Bias');
    expect(fullWorkerPrompt).toContain('## Problem Solving');
    expect(fullWorkerPrompt).toContain('## Human Collaboration');
    expect(fullWorkerPrompt).toContain('### Task Contract');
    expect(fullWorkerPrompt).toContain('Read named inputs directly. Search only if missing');
    expect(fullWorkerPrompt).not.toContain('## Personal Assistant');
  });

  it('passes synced UI locale into response language fallback for attachment-only turns', () => {
    requireXopcDatabase();
    applyUserProfilePatch({ locale: 'zh-CN' });
    const builder = new SystemPromptBuilder({ workspace: '/workspace', config: {} as never,
      skillManager: { getPromptForSkillAllowlist: () => '' } as never });

    const prompt = builder.build([], {
      agentProfile: { name: 'Smart Assistant', language: 'en' },
    });

    expect(prompt).toContain(
      'On system triggers or attachment-only messages with no identifiable language, ignore runtime metadata and follow the latest actual user message (or Simplified Chinese).',
    );
    expect(prompt).toContain(
      'Only when neither the current nor any earlier user message has an identifiable language, fall back to the user locale (Simplified Chinese), or else the Agent primary language (English).',
    );
  });
});

import { describe, expect, it } from 'vitest';

import { buildAssistantPromptSection } from '../../../assistant/prompts.js';
import { buildSubagentSystemPrompt } from '../subagent-context.js';
import { buildSystemPrompt } from '../system-prompt.js';

/**
 * Known built-in tool names whose unguarded mention in a system prompt should
 * always match the mounted/deferred tool set for that role.
 */
const KNOWN_BUILTIN_TOOLS = new Set([
  'read_file',
  'write_file',
  'apply_patch',
  'grep',
  'find',
  'list_dir',
  'exec_command',
  'data_batch',
  'update_plan',
  'web_search',
  'web_fetch',
  'web_extract',
  'browser_use',
  'send_message',
  'send_media',
  'publish_artifacts',
  'publish_task_result',
  'task_collaboration',
  'user_context_search',
  'user_context_get',
  'user_context_update',
  'knowledge_search',
  'knowledge_get',
  'knowledge_write',
  'session_recall',
  'session_search',
  'session_status',
  'product_search',
  'tool_manual',
  'tool_search',
  'delegate_task',
  'delegate_subagent',
  'wait_async',
  'automation',
  'skills_list',
  'skill_view',
  'skill_manage',
  'skills_marketplace_search',
  'skill_install',
  'todo',
  'clarify',
  'request_secret',
  'text_to_speech',
  'image',
  'image_generation',
  'image_generate',
  'video_draft',
  'music_generation',
  'create_share',
  'read_task_result',
  'follow_up',
  'inbox',
  'device_use',
  'xopc_settings',
  'xopc_agent',
]);

/**
 * Extracts backticked built-in tool names from a prompt while ignoring lines
 * that explicitly state a negative prohibition ("Do NOT ...", "never ...").
 */
function extractMentionedBuiltinTools(prompt: string): string[] {
  const found = new Set<string>();
  for (const line of prompt.split('\n')) {
    if (/\b(?:do not|don't|never|no|without)\b/i.test(line) && /unless\s+`[a-z0-9_]+`\s+is\s+explicitly\s+available/i.test(line)) {
      continue;
    }
    for (const match of line.matchAll(/`([a-z][a-z0-9_]+)(?:\([^`]*\))?`/g)) {
      const name = match[1]!;
      if (KNOWN_BUILTIN_TOOLS.has(name)) {
        found.add(name);
      }
    }
  }
  return [...found].sort();
}

describe('Prompt-Tool Parity across RunRoles', () => {
  it('personal_main prompt mentions only mounted/deferred tools and never blocked tools', () => {
    const mounted = [
      'read_file',
      'grep',
      'find',
      'list_dir',
      'web_search',
      'web_fetch',
      'delegate_task',
      'read_task_result',
      'clarify',
      'tool_search',
    ];
    const blocked = new Set(['exec_command', 'browser_use', 'device_use', 'send_message', 'follow_up', 'inbox']);
    const prompt = buildSystemPrompt('/tmp/workspace', {
      promptRole: 'personal',
      promptMode: 'full',
      toolNames: mounted,
    });
    const mentioned = extractMentionedBuiltinTools(prompt);
    for (const tool of mentioned) {
      expect(mounted, `Unexpected unmounted tool \`${tool}\` mentioned in personal_main prompt`).toContain(tool);
      expect(blocked.has(tool), `Blocked tool \`${tool}\` mentioned in personal_main prompt`).toBe(false);
    }
  });

  it('standard_chat prompt omits delegate_task and unmounted tools', () => {
    const mounted = ['read_file', 'write_file', 'apply_patch', 'grep', 'find', 'list_dir', 'exec_command'];
    const blocked = new Set(['delegate_task', 'browser_use', 'web_search', 'send_message', 'image_generate']);
    const prompt = buildSystemPrompt('/tmp/workspace', {
      promptRole: 'executor',
      promptMode: 'full',
      toolNames: mounted,
    });
    const mentioned = extractMentionedBuiltinTools(prompt);
    for (const tool of mentioned) {
      expect(mounted, `Unexpected unmounted tool \`${tool}\` mentioned in standard_chat prompt`).toContain(tool);
      expect(blocked.has(tool), `Blocked tool \`${tool}\` mentioned in standard_chat prompt`).toBe(false);
    }
  });

  it('assistant prompt section gates personal-only and publish tools strictly on toolNames', () => {
    const minimal = buildAssistantPromptSection(['read_file']);
    expect(extractMentionedBuiltinTools(minimal)).toEqual([]);

    const withDelegation = buildAssistantPromptSection(['delegate_task', 'read_task_result', 'tool_search']);
    const mentioned = extractMentionedBuiltinTools(withDelegation);
    expect(mentioned).toContain('delegate_task');
    expect(mentioned).toContain('read_task_result');
    expect(mentioned).not.toContain('device_use');
    expect(mentioned).not.toContain('follow_up');
    expect(mentioned).not.toContain('inbox');
    expect(mentioned).not.toContain('write_file');
    expect(mentioned).not.toContain('publish_artifacts');

    const withHtmlPublish = buildAssistantPromptSection(['write_file', 'publish_artifacts']);
    const publishMentioned = extractMentionedBuiltinTools(withHtmlPublish);
    expect(publishMentioned).toContain('write_file');
    expect(publishMentioned).toContain('publish_artifacts');
  });

  it('reply_composer style rules never mention mounted tools', async () => {
    const { buildPersonalReplyStyleRules } = await import('../../../assistant/reply-style.js');
    const prompt = buildPersonalReplyStyleRules().join('\n');
    expect(extractMentionedBuiltinTools(prompt)).toEqual([]);
  });

  it('subagent_research prompt only mentions granted read-only tools', () => {
    const mounted = ['read_file', 'grep', 'find', 'list_dir', 'web_search'];
    const blocked = new Set(['write_file', 'apply_patch', 'exec_command', 'browser_use', 'delegate_task', 'send_message']);
    const prompt = buildSubagentSystemPrompt({
      goal: 'Investigate pricing docs',
      workspace: '/tmp/workspace',
      mode: 'research',
      toolNames: mounted,
    });
    const mentioned = extractMentionedBuiltinTools(prompt);
    for (const tool of mentioned) {
      expect(mounted, `Unexpected unmounted tool \`${tool}\` mentioned in subagent_research prompt`).toContain(tool);
      expect(blocked.has(tool), `Blocked tool \`${tool}\` mentioned in subagent_research prompt`).toBe(false);
    }
  });

  it('subagent_browser prompt only mentions browser_use and never workspace/shell tools', () => {
    const mounted = ['browser_use'];
    const blocked = new Set(['read_file', 'write_file', 'exec_command', 'delegate_task', 'delegate_subagent', 'send_message']);
    const prompt = buildSubagentSystemPrompt({
      goal: 'Check pricing page',
      workspace: '/tmp/workspace',
      mode: 'browser',
      toolNames: mounted,
    });
    const mentioned = extractMentionedBuiltinTools(prompt);
    for (const tool of mentioned) {
      expect(mounted, `Unexpected unmounted tool \`${tool}\` mentioned in subagent_browser prompt`).toContain(tool);
      expect(blocked.has(tool), `Blocked tool \`${tool}\` mentioned in subagent_browser prompt`).toBe(false);
    }
  });
});

import { describe, expect, it } from 'vitest';

import { buildSystemPrompt } from '../system-prompt.js';

const optionalTools = ['exec_command', 'data_batch', 'tool_search', 'skills_list', 'skill_view',
  'publish_artifacts', 'review_workspace', 'session_status', 'send_message'] as const;

describe('prompt tool capability boundaries', () => {
  it.each([
    [], ['read_file'], ['write_file'], ['skills_list'], ['skill_view'], ['publish_artifacts'],
    ['exec_command', 'review_workspace'], ['review_workspace'], ['data_batch'], ['tool_search'],
    ['session_status'], ['send_message'],
  ])('does not instruct unavailable tools for %j', (...toolNames: string[]) => {
    const prompt = buildSystemPrompt('/ws', { toolNames, channels: ['webchat'], userTimezone: 'Asia/Shanghai' });
    for (const name of optionalTools) {
      if (!toolNames.includes(name)) expect(prompt).not.toContain(name);
    }
    if (!toolNames.includes('apply_patch')) expect(prompt).not.toContain('apply_patch');
  });

  it('requires skill loading only when the loader is available', () => {
    expect(buildSystemPrompt('/ws', { toolNames: ['skills_list'] })).not.toContain('## Skills (mandatory)');
    const prompt = buildSystemPrompt('/ws', { toolNames: ['skill_view'] });
    expect(prompt).toContain('## Skills (mandatory)');
    expect(prompt).toContain('skill_view(name)');
    expect(prompt).not.toContain('skills_list');

    const withList = buildSystemPrompt('/ws', { toolNames: ['skill_view', 'skills_list'] });
    expect(withList).toContain('skills_list(query)');
  });

  it('retains exact tool names in capability-specific instructions', () => {
    const prompt = buildSystemPrompt('/ws', { toolNames: [' SKILL_VIEW ', 'EXEC_COMMAND', 'SESSION_STATUS'], userTimezone: 'Asia/Shanghai' });
    expect(prompt).toContain('SKILL_VIEW(name)');
    expect(prompt).toContain('use `EXEC_COMMAND` with a sufficient timeout');
    expect(prompt).toContain('use `SESSION_STATUS`');
    expect(prompt).not.toContain('skill_view');
  });

  it('publishes files without inventing a shell capability', () => {
    const prompt = buildSystemPrompt('/ws', { toolNames: ['publish_artifacts'] });
    expect(prompt).toContain('Publish completed user-facing files with `publish_artifacts`');
    expect(prompt).not.toContain('exec_command.outputs');
    expect(prompt).toContain('report the blocker without publishing the original');
    expect(prompt).toContain('This tool cannot create, edit, or verify content');
  });

  it('chooses proportionate verification without requiring scripts for prose', () => {
    const prompt = buildSystemPrompt('/ws', { toolNames: ['read_file', 'write_file', 'exec_command', 'review_workspace'] });
    expect(prompt).toContain('tests for executable behavior, content or layout inspection for documents');
    expect(prompt).toContain('do not create assertion scripts for simple prose edits');
    expect(prompt).toContain('After code changes, use `review_workspace`');
    expect(prompt).not.toContain('verify.test.cjs');
    expect(prompt).not.toContain('run the smallest meaningful assertion test');
  });

  it.each(['webchat', 'telegram'])('omits inline reply tags from the %s prompt when Telegram is configured', (channel) => {
    const prompt = buildSystemPrompt('/ws', {
      toolNames: ['send_message'],
      runtime: { channel },
      channels: ['webchat', 'telegram'],
    });
    expect(prompt).not.toMatch(/\[\[reply_to(?:_current\]\]|:)/);
  });

  it('uses send_media instead of xopc:// workspace links in external messaging channels', () => {
    const external = buildSystemPrompt('/ws', {
      toolNames: ['write_file', 'send_media', 'image_generate'],
      runtime: { channel: 'dingtalk' },
      channels: ['dingtalk', 'webchat'],
    });
    expect(external).toContain('external messaging channel (`dingtalk`)');
    expect(external).toContain('send it directly with `send_media`');
    expect(external).not.toContain('xopc://workspace/file?path=');

    const webchat = buildSystemPrompt('/ws', {
      toolNames: ['write_file', 'send_media'],
      runtime: { channel: 'webchat' },
      channels: ['webchat'],
    });
    expect(webchat).toContain('xopc://workspace/file?path=<workspace-relative-path>');
  });

  it('guides parallel/background delegation and wait_async only when those tools are registered', () => {
    const withoutAsync = buildSystemPrompt('/ws', { toolNames: ['read_file', 'exec_command'] });
    expect(withoutAsync).not.toContain('wait_async');
    expect(withoutAsync).not.toContain('delegate_subagent');

    const withAsync = buildSystemPrompt('/ws', {
      toolNames: ['read_file', 'exec_command', 'managed_job', 'delegate_subagent', 'wait_async'],
    });
    expect(withAsync).toContain('Run independent calls in parallel');
    expect(withAsync).toContain('`background: true`');
    expect(withAsync).toContain('call `wait_async`');
    expect(withAsync).toContain('`wakeOn="any"|"all"`');
    expect(withAsync).toContain('interrupted post-restart handles');
  });
});

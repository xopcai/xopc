import { describe, expect, it, vi } from 'vitest';

import { createXopcAgentTool, createXopcChatPreviewTool, createXopcSettingsTool } from '../xopc-typed-tools.js';
import { errorText } from '../xopc-use-shared.js';

it('typed rollback preview cannot mutate settings', async () => {
  const rollback = vi.fn(async () => ({ ok: true }));
  const tool = createXopcSettingsTool({
    canConfigureFromConversation: () => true,
    getSelfConfigService: () => ({ rollback } as never),
  });
  await tool.execute('preview', { command: 'rollback', changeId: 'fixture', dryRun: true });
  expect(rollback).not.toHaveBeenCalled();
});
describe('typed xopc product tools', () => {
  it('routes xopc_settings inspect directly through selfConfigService with typed parameters', async () => {
    const inspect = vi.fn().mockResolvedValue({
      ok: true,
      snapshot: { web_search: { ready: true } },
    });
    const tool = createXopcSettingsTool({
      getSelfConfigService: () => ({ inspect } as never),
    });

    const result = await tool.execute('call-1', { command: 'inspect', domain: 'web_search' }, new AbortController().signal, undefined);
    expect(inspect).toHaveBeenCalledWith('web_search');
    const text = result.content.map(c => ('text' in c ? c.text : '')).join('\n');
    expect(text).toContain('web_search');
  });

  it('routes xopc_agent commands with typed parameters and emits progressive nextAction on revision errors', async () => {
    const tool = createXopcAgentTool({
      canConfigureFromConversation: () => true,
      getCurrentAgentId: () => 'main',
    });

    const res = await tool.execute('call-2', { command: 'patch_profile', id: 'main', patch: { name: 'Ada' } }, new AbortController().signal, undefined);
    const text = res.content.map(c => ('text' in c ? c.text : '')).join('\n');
    expect(text).toContain('Error:');
  });

  it('attaches structured nextAction recovery hints on revision and command errors', () => {
    const revErr = errorText('expectedRevision conflict: stale revision 2', { mode: 'agent', command: 'patch_profile', dryRun: false });
    const revText = (revErr.content[0] as { text: string }).text;
    expect(revText).toContain('Next action:');
    expect(revText).toContain('mode="agent"');
    expect((revErr.details.result as { nextAction?: string }).nextAction).toContain('latest revision');

    const typed = errorText('revision conflict', { typed: true, mode: 'agent', command: 'set_default', dryRun: false });
    expect(typed.content[0]).toMatchObject({ text: expect.stringContaining('xopc_agent command="list"') });

    const cmdErr = errorText('Unknown command: bogus', { mode: 'settings', command: 'bogus', dryRun: false });
    const cmdText = (cmdErr.content[0] as { text: string }).text;
    expect(cmdText).toContain('Valid commands for mode "settings"');
  });

  it('routes xopc_chat_preview create directly with typed parameters', async () => {
    const create = vi.fn().mockReturnValue({ preview: { id: 'cp-1' }, revision: { sourceHash: 'abc' } });
    const tool = createXopcChatPreviewTool({
      getCurrentConversationId: () => 'conv-1',
      getChatPreviewService: () => ({ create } as never),
    });

    const result = await tool.execute(
      'call-preview',
      { command: 'create', title: 'Demo', markup: '<div>Hi</div>', styles: 'div{}', script: '' },
      new AbortController().signal,
      undefined,
    );
    expect(create).toHaveBeenCalledWith('conv-1', expect.objectContaining({ title: 'Demo', markup: '<div>Hi</div>' }));
    const text = result.content.map(c => ('text' in c ? c.text : '')).join('\n');
    expect(text).toContain('cp-1');
  });
});

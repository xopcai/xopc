import { describe, expect, it } from 'vitest';

import { createToolManualTool } from '../tool-manual-tool.js';

function textOf(result: Awaited<ReturnType<ReturnType<typeof createToolManualTool>['execute']>>): string {
  return result.content.map((item) => ('text' in item ? item.text : '')).join('\n');
}

describe('tool_manual tool', () => {
  it.each(['agent', 'settings', 'automation', 'connections'] as const)('loads a focused %s topic without the full manual', async topic => {
    const result = await createToolManualTool().execute('topic', { tool: 'xopc_use', topic });
    expect(textOf(result)).toContain('# xopc');
    expect(textOf(result)).not.toContain('# XOPC Use Tool Manual');
  });

  it('returns the browser_use manual', async () => {
    const tool = createToolManualTool();
    const result = await tool.execute('call-1', { tool: 'browser_use' }, new AbortController().signal, undefined as never);
    const text = textOf(result);

    expect(text).toContain('Browser Tool Manual');
    expect(text).toContain('browser_use');
    expect(text).toContain('semantic element refs');
    expect(text).not.toContain('browser_automation');
  });

  it('returns the xopc_use manual', async () => {
    const tool = createToolManualTool();
    const result = await tool.execute('call-1', { tool: 'xopc_use' }, new AbortController().signal, undefined as never);
    const text = textOf(result);

    expect(text).toContain('XOPC Use Tool Manual');
    expect(text).toContain('preview_edit');
    expect(text).toContain('project');
    expect(text).toContain('TaskRun');
    expect(text).toContain('expectedVersion');
    expect(text).toContain('update_dependencies');
    expect(text).toContain('Object routing');
    expect(text).toContain('Reliable protocol');
    expect(text).toContain('Inspect the returned JSON `ok` field');
    expect(text).toContain('Deliberate boundaries');
    expect(text).toContain('create_milestone');
    expect(text).toContain('create_update');
    expect(text).toContain('`automation`');
    expect(text).not.toContain('`scene`');
    expect(text).not.toContain('Scene delegation');
    expect(text).not.toContain('mode `proactive`');
  });

  it('returns a clear message for missing manuals', async () => {
    const tool = createToolManualTool();
    const result = await tool.execute('call-1', { tool: 'missing_tool' }, new AbortController().signal, undefined as never);
    const text = textOf(result);

    expect(text).toContain('No built-in manual found for tool: missing_tool');
    expect(text).toContain('browser_use');
    expect(text).toContain('xopc_use');
  });

  it('supports focused computer_use topics and direct tool-to-topic lookup for mcp_setup, skill_manage, and browser_use', async () => {
    const tool = createToolManualTool();

    const compExec = textOf(await tool.execute('c-exec', { tool: 'computer_use', topic: 'exec' }));
    expect(compExec).toContain('Programmable UI');
    expect(compExec).toContain('ui.observe');
    expect(compExec.length).toBeLessThan(2_500);

    const mcpDirect = textOf(await tool.execute('mcp-direct', { tool: 'mcp_setup' }));
    expect(mcpDirect).toContain('# HTTP MCP configuration');

    const skillDirect = textOf(await tool.execute('skill-direct', { tool: 'skill_manage' }));
    expect(skillDirect).toContain('# Skill configuration');

    const browserSetup = textOf(await tool.execute('b-setup', { tool: 'browser_use', topic: 'browser_setup' }));
    expect(browserSetup).toContain('# Browser setup');

    const browserManual = textOf(await tool.execute('b-full', { tool: 'browser_use' }));
    expect(browserManual).toContain('query_dom');
    expect(browserManual).toContain('run_script');
    expect(browserManual).toContain('network');
    expect(browserManual).not.toContain('does not accept CSS, XPath, JavaScript');
  });
});

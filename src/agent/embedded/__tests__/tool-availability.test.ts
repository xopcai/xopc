import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from '@sinclair/typebox';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import {
  promptToolNames,
  resolveConfiguredMcpAvailability,
  resolveLoadedMcpAvailability,
} from '../tool-availability.js';
import { setXopcToolMetadata } from '../tool-metadata.js';

describe('tool availability and MCP prompt alignment', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('surfaces tool_search and codemode when configured MCP servers use codemode exposure', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'xopc-mcp-avail-'));
    dirs.push(workspace);
    const config = ConfigSchema.parse({
      mcp: {
        servers: {
          github: { type: 'http', url: 'https://example.com/mcp' },
        },
      },
    });
    const mcp = resolveConfiguredMcpAvailability({ config, workspaceDir: workspace, agentId: 'main', enabled: true });
    expect(mcp).toEqual({ hasMcp: true, usesMcpCodemode: true });

    const eagerTool = {
      name: 'read_file',
      label: 'Read',
      description: 'Read a file',
      parameters: Type.Object({}),
      execute: vi.fn(),
    };
    const names = promptToolNames(
      [eagerTool],
      ['read_file'],
      { discovery: true, codemode: true },
      { enabled: false },
      mcp,
    );
    expect(names).toContain('tool_search');
    expect(names).toContain('codemode');
  });

  it('surfaces tool_search without codemode when MCP servers only use direct exposure', () => {
    const mcp = resolveLoadedMcpAvailability([
      { config: { enabled: true, exposure: 'direct' } },
    ]);
    expect(mcp).toEqual({ hasMcp: true, usesMcpCodemode: false });

    const names = promptToolNames([], [], { discovery: true, codemode: true }, { enabled: false }, mcp);
    expect(names).toContain('tool_search');
    expect(names).not.toContain('codemode');
  });

  it('hides deferred browser_use and disables MCP availability when execution policy restricts tools', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'xopc-mcp-disabled-'));
    dirs.push(workspace);
    const config = ConfigSchema.parse({
      mcp: {
        servers: {
          github: { type: 'http', url: 'https://example.com/mcp' },
        },
      },
    });
    const mcp = resolveConfiguredMcpAvailability({ config, workspaceDir: workspace, agentId: 'main', enabled: false });
    expect(mcp).toEqual({ hasMcp: false, usesMcpCodemode: false });

    const deferredBrowser = setXopcToolMetadata({
      name: 'browser_use',
      label: 'Browser',
      description: 'Operate browser',
      parameters: Type.Object({}),
      execute: vi.fn(),
    }, { exposure: 'deferred' });
    const names = promptToolNames(
      [deferredBrowser],
      ['browser_use'],
      { discovery: false, codemode: false },
      { enabled: true },
      mcp,
    );
    expect(names).not.toContain('browser_use');
    expect(names).not.toContain('tool_search');
    expect(names).not.toContain('codemode');
  });
});

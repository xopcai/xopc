import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../../config/schema.js';
import { openXopcDatabase, closeXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { listIndexedDocs, resetMemoryFileStoreForTest } from '../../memory-store/index.js';
import { ProjectService } from '../../projects/project-service.js';
import { createRuntimeImportService } from '../runtime.js';
import { scanProduct, previewInventoryItem } from '../inventory.js';
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'import-inventory-'));
  vi.stubEnv('HOME', home); vi.stubEnv('XOPC_STATE_DIR', join(home, 'xopc'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude')); vi.stubEnv('CODEX_HOME', join(home, '.codex'));
  resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: join(home, 'test.db') });
  mkdirSync(join(home, '.claude/skills/reports'), { recursive: true });
  writeFileSync(join(home, '.claude/skills/reports/SKILL.md'), '---\nname: reports\ndescription: Reporting\n---\nMake reports');
  writeFileSync(join(home, '.claude/CLAUDE.md'), 'Prefer concise answers');
});
afterEach(() => { resetMemoryFileStoreForTest(); closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });
it.each([
  { source: 'codex', rule: 'AGENTS.md', mcpConfig: '.codex/config.toml', mcp: '[mcp_servers.docs]\ncommand = "node"' },
  { source: 'claude-code', rule: 'CLAUDE.md', mcpConfig: '.mcp.json', mcp: '{"mcpServers":{"docs":{"command":"node"}}}' },
] as const)('lists only $source projects with importable content', async ({ source, rule, mcpConfig, mcp }) => {
  const project = join(home, 'ba');
  const connectionProject = join(home, 'connection-only');
  const paths = [...Array.from({ length: 101 }, (_, i) => join(home, `temporary-${i}`)), project, connectionProject];
  paths.forEach(path => mkdirSync(path));
  writeFileSync(join(project, rule), 'Project working rules');
  if (source === 'codex') {
    mkdirSync(join(home, '.codex'));
    mkdirSync(join(connectionProject, '.codex'));
    writeFileSync(join(home, '.codex/config.toml'), paths.map(path => `[projects.${JSON.stringify(path)}]\ntrust_level = "trusted"`).join('\n'));
  } else {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: Object.fromEntries(paths.map(path => [path, {}])) }));
  }
  writeFileSync(join(connectionProject, mcpConfig), mcp);
  const service = createRuntimeImportService('owner');
  const inventory = await scanProduct(service, source, 'owner');
  const projects = inventory.candidates.filter(c => c.kind === 'project');
  expect(projects.map(c => c.displayPath)).toEqual([project]);
  expect(inventory.candidates.find(c => c.parentId === projects[0].id)).toMatchObject({ kind: 'context', name: rule, status: 'ready' });
  expect(inventory.candidates.find(c => c.kind === 'connection')).toMatchObject({ name: 'docs', parentId: undefined, scope: 'project' });
  expect(new ProjectService().list().items).toEqual([]);
  expect(listIndexedDocs({ kinds: ['project', 'topic'] })).toEqual([]);
  expect(JSON.stringify(inventory)).not.toContain('Project working rules');
  const context = inventory.candidates.find(c => c.parentId === projects[0].id)!;
  expect(previewInventoryItem(service, 'owner', inventory.id, context.id).text).toBe('Project working rules');
  expect(() => previewInventoryItem(service, 'other', inventory.id, context.id)).toThrow('not found');
}, 30_000); // Scans more than 100 real directories on shared CI disks.

it('returns sanitized MCP connections as setup-only inventory items', async () => {
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { docs: { command: 'node', args: ['server.js'], env: { API_KEY: 'secret' } } } }));
  const service = createRuntimeImportService('owner');
  const inventory = await scanProduct(service, 'claude-code', 'owner');
  const connection = inventory.candidates.find(item => item.kind === 'connection')!;
  expect(connection).toMatchObject({ name: 'docs', status: 'requires_setup', suggested: false });
  const preview = previewInventoryItem(service, 'owner', inventory.id, connection.id).text;
  expect(preview).toContain('server.js');
  expect(preview).not.toContain('secret');
});

it('skips natively read ~/.agents/skills from import candidates and summarizes them as already available', async () => {
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(join(home, '.agents/skills/ctx'), { recursive: true });
  writeFileSync(join(home, '.agents/skills/ctx/SKILL.md'), '---\nname: ctx\ndescription: Shared skill\n---\nUse ctx');
  // Even a skill with non-portable metadata inside ~/.agents/skills should not trigger scan errors when natively read.
  mkdirSync(join(home, '.agents/skills/custom'), { recursive: true });
  writeFileSync(join(home, '.agents/skills/custom/SKILL.md'), '---\nname: custom\ndescription: Custom\ncontext: fork\n---\nBody');

  const service = createRuntimeImportService('owner');
  const inventory = await scanProduct(service, 'codex', 'owner');
  expect(inventory.candidates.filter(item => item.kind === 'skill')).toEqual([]);
  expect(inventory.complete).toBe(true);
  expect(inventory.alreadyAvailable?.skills).toEqual([{ path: join(home, '.agents/skills'), count: 2 }]);

  // If agentsGlobal is explicitly disabled in skills.json, ~/.agents/skills becomes importable again.
  mkdirSync(join(home, 'xopc'), { recursive: true });
  writeFileSync(join(home, 'xopc/skills.json'), JSON.stringify({ load: { sources: { agentsGlobal: { enabled: false } } } }));
  const rescanned = await scanProduct(createRuntimeImportService('owner'), 'codex', 'owner');
  expect(rescanned.candidates.some(item => item.kind === 'skill' && item.name === 'ctx' && item.status === 'ready')).toBe(true);
  expect(rescanned.alreadyAvailable).toBeUndefined();
});

it('deduplicates MCP servers already configured in xopc by name, URL, or stdio command', async () => {
  writeFileSync(join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      'docs-api': { command: 'node', args: ['docs.js'] },
      'remote-alias': { type: 'http', url: 'https://mcp.example.com/v1/' },
      'stdio-alias': { command: 'npx', args: ['-y', '@acme/mcp-tool'] },
      'fresh-mcp': { type: 'http', url: 'https://new.example.com/mcp' },
    },
  }));
  const cfg = ConfigSchema.parse({
    mcp: {
      servers: {
        docs_api: { command: 'node', args: ['other.js'] },
        existingRemote: { type: 'http', url: 'https://mcp.example.com/v1' },
        existingStdio: { command: 'npx', args: ['-y', '@acme/mcp-tool'] },
      },
    },
  });
  const service = createRuntimeImportService('owner', undefined, undefined, () => cfg);
  const inventory = await scanProduct(service, 'claude-code', 'owner');
  expect(inventory.candidates.filter(item => item.kind === 'connection').map(item => item.name)).toEqual(['fresh-mcp']);
  expect(inventory.alreadyAvailable?.connections).toEqual(['docs-api', 'remote-alias', 'stdio-alias']);
});

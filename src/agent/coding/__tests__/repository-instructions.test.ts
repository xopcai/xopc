import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ProjectTrustStore } from '../../../project-trust/trust-store.js';
import { RepositoryInstructions } from '../repository-instructions.js';

it('delivers scoped rules before edits and only acknowledges them at the next model request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'repo-instructions-'));
  try {
    await mkdir(join(root, 'src/deep'), { recursive: true });
    await writeFile(join(root, 'AGENTS.md'), 'root rule');
    await writeFile(join(root, 'src/AGENTS.md'), 'source rule');
    const loader = await RepositoryInstructions.open(root, { isWorkspaceTrusted: () => true });
    expect(await loader.load('.', true)).toContain('root rule'); loader.acknowledge();
    const patch = { patch: '*** Begin Patch\n*** Add File: src/deep/a.ts\n+x\n*** End Patch' };
    expect(await loader.forTool('apply_patch', patch)).toContain('source rule');
    expect(await loader.forTool('apply_patch', patch)).toContain('source rule');
    loader.acknowledge();
    expect(await loader.forTool('apply_patch', patch)).toBe('');
    await writeFile(join(root, 'src/AGENTS.md'), 'changed rule');
    expect(await loader.forTool('read_file', { path: 'src/deep/a.ts' })).toContain('changed rule');
    expect(await loader.forTool('read_file', { path: '../outside/a.ts' })).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('loads batch paths and surfaces newly discovered nested search instructions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'batch-instructions-'));
  try {
    await mkdir(join(root, 'notes'));
    await writeFile(join(root, 'AGENTS.md'), 'root rule');
    await writeFile(join(root, 'notes/AGENTS.md'), 'Use the documented index before broad searches.');
    await writeFile(join(root, 'notes/a.md'), 'evidence');
    const loader = await RepositoryInstructions.open(root, { isWorkspaceTrusted: () => true });
    expect(await loader.forTool('data_batch', { operations: [{ id: 's', kind: 'file_search', paths: ['.'], patterns: ['evidence'] }] })).toContain('root rule');
    loader.acknowledge();
    const result = [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, operations: [], fragments: [{
      source: { kind: 'file', resource: join(root, 'notes/a.md') }, text: 'evidence', operationIds: ['s'],
    }] }) }];
    expect(await loader.forDataResult(result)).toContain('documented index');
    loader.acknowledge();
    expect(await loader.forDataResult(result)).toBe('');
    expect(await loader.forTool('data_batch', { operations: [{ id: 'r', kind: 'file_read', path: 'notes/a.md' }] })).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('allows explicit reads of oversized instructions and reloads notices when they change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'large-instructions-'));
  try {
    await mkdir(join(root, 'src'));
    const file = join(root, 'AGENTS.md');
    const content = 'Large repository rule.\n'.repeat(2_000);
    await writeFile(file, content);
    await writeFile(join(root, 'src/AGENTS.md'), 'nested rule');
    const loader = await RepositoryInstructions.open(root, { isWorkspaceTrusted: () => true });
    const notice = await loader.forTool('exec_command', { cwd: '.' });
    expect(notice).toContain('32 KiB automatic inclusion limit');
    expect(notice).toContain(file);
    expect(notice).not.toContain(content);
    // Reading the file must not throw, even before the notice is acknowledged.
    expect(await loader.forTool('read_file', { path: file })).toContain('Read');
    loader.acknowledge();
    expect(await loader.forTool('read_file', { path: file })).toBe('');
    expect(await loader.forTool('write_file', { path: 'src/a.ts' })).toContain('nested rule');
    loader.acknowledge();
    await writeFile(file, `${content}updated rule`);
    expect(await loader.load('.', true)).toContain('automatic inclusion limit');
    loader.acknowledge();
    await writeFile(file, 'shortened rule');
    expect(await loader.load('.', true)).toContain('shortened rule');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('requires trust for root, scoped tool, and search-result instruction loading', async () => {
  const root = await mkdtemp(join(tmpdir(), 'untrusted-instructions-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'AGENTS.md'), 'private root rule');
    await writeFile(join(root, 'src/AGENTS.md'), 'private nested rule');
    const trustStore = new ProjectTrustStore(join(root, 'trust.json'));
    const loader = await RepositoryInstructions.open(root, { trustStore });
    const result = [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, operations: [], fragments: [{
      source: { kind: 'file', resource: join(root, 'src/a.ts') }, text: 'evidence', operationIds: ['s'],
    }] }) }];
    for (const decision of [null, false]) {
      trustStore.set(root, decision);
      expect(await loader.load('.', true)).toBe('');
      expect(await loader.forTool('read_file', { path: 'src/a.ts' })).toBe('');
      expect(await loader.forTool('write_file', { path: 'src/a.ts' })).toBe('');
      expect(await loader.forTool('exec_command', { cwd: 'src' })).toBe('');
      expect(await loader.forTool('data_batch', { operations: [{ id: 'r', kind: 'file_read', path: 'src/a.ts' }] })).toBe('');
      expect(await loader.forDataResult(result)).toBe('');
    }
    trustStore.set(root, true);
    expect(await loader.load('.', true)).toContain('private root rule');
    loader.acknowledge();
    expect(await loader.forDataResult(result)).toContain('private nested rule');
    loader.acknowledge();
    expect(await loader.forTool('read_file', { path: 'src/a.ts' })).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('honors persisted refusals over temporary grants and rechecks nested trust', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revoked-instructions-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'AGENTS.md'), 'root rule');
    await writeFile(join(root, 'src/AGENTS.md'), 'nested rule');
    const trustStore = new ProjectTrustStore(join(root, 'trust.json'));
    const loader = await RepositoryInstructions.open(root, { trustStore, isWorkspaceTrusted: () => true });
    expect(await loader.load('.', true)).toContain('root rule');
    trustStore.set(root, false);
    expect(await loader.load('.', true)).toBe('');
    expect(await loader.forTool('apply_patch', { patch: '*** Update File: src/a.ts' })).toBe('');
    trustStore.set(root, true);
    trustStore.set(join(root, 'src'), false);
    expect(await loader.forTool('read_file', { path: 'src/a.ts' })).toBe('');
    trustStore.set(join(root, 'src'), null);
    expect(await loader.forTool('read_file', { path: 'src/a.ts' })).toContain('nested rule');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('never includes instructions linked outside the repository even with temporary trust', async () => {
  const root = await mkdtemp(join(tmpdir(), 'linked-instructions-'));
  const outside = await mkdtemp(join(tmpdir(), 'outside-instructions-'));
  try {
    await writeFile(join(outside, 'AGENTS.md'), 'outside rule');
    await symlink(join(outside, 'AGENTS.md'), join(root, 'AGENTS.md'));
    const loader = await RepositoryInstructions.open(root, { isWorkspaceTrusted: () => true });
    await expect(loader.load('.', true)).rejects.toThrow('escapes repository');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

it('discovers CLAUDE.md alongside AGENTS.md with AGENTS.md precedence, deduplicates symlinks, and scopes code_intelligence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-instructions-'));
  try {
    await mkdir(join(root, 'pkg-a'), { recursive: true });
    await mkdir(join(root, 'pkg-b'), { recursive: true });
    await writeFile(join(root, 'CLAUDE.md'), 'claude root rule');
    await writeFile(join(root, 'AGENTS.md'), 'agents root rule');
    await writeFile(join(root, 'pkg-a/CLAUDE.md'), 'pkg-a claude-only rule');
    await writeFile(join(root, 'pkg-b/AGENTS.md'), 'pkg-b canonical rule');
    await symlink(join(root, 'pkg-b/AGENTS.md'), join(root, 'pkg-b/CLAUDE.md'));

    const loader = await RepositoryInstructions.open(root, { isWorkspaceTrusted: () => true });
    const rootOut = await loader.load('.', true);
    expect(rootOut).toContain('claude root rule');
    expect(rootOut).toContain('agents root rule');
    // AGENTS.md is emitted after CLAUDE.md so it takes precedence.
    expect(rootOut.indexOf('claude root rule')).toBeLessThan(rootOut.indexOf('agents root rule'));
    loader.acknowledge();

    const pkgAOut = await loader.forTool('code_intelligence', { action: 'symbols', path: 'pkg-a/index.ts' });
    expect(pkgAOut).toContain('pkg-a claude-only rule');
    loader.acknowledge();

    const pkgBOut = await loader.forTool('read_file', { path: 'pkg-b/index.ts' });
    const occurrences = pkgBOut.split('pkg-b canonical rule').length - 1;
    expect(occurrences).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

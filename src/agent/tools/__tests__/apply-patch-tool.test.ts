import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { createApplyPatchTool } from '../apply-patch.js';

describe('apply_patch tool', () => {
  it('adds and updates files with structured diff details', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'xopc-patch-'));
    try {
      await writeFile(join(workspace, 'existing.txt'), 'alpha\nbeta\n', 'utf-8');
      const tool = createApplyPatchTool(workspace);

      const added = await tool.execute('tc1', {
        patch: [
          '*** Begin Patch',
          '*** Add File: created.txt',
          '+one',
          '+two',
          '*** End Patch',
        ].join('\n'),
      });
      expect(await readFile(join(workspace, 'created.txt'), 'utf-8')).toBe('one\ntwo\n');
      expect(added.details.changes[0]).toMatchObject({ kind: 'add', path: 'created.txt' });
      expect(added.details.files).toEqual(['created.txt']);
      expect(added.details.summary).toContain('add: created.txt');
      expect(added.details.diff).toContain('+one');

      const updated = await tool.execute('tc2', {
        patch: [
          '*** Begin Patch',
          '*** Update File: existing.txt',
          '@@',
          ' alpha',
          '-beta',
          '+gamma',
          '*** End Patch',
        ].join('\n'),
      });
      expect(await readFile(join(workspace, 'existing.txt'), 'utf-8')).toBe('alpha\ngamma\n');
      expect(updated.details.changes[0]).toMatchObject({ kind: 'update', path: 'existing.txt' });
      expect(updated.details.added).toBeGreaterThan(0);
      expect(updated.details.removed).toBeGreaterThan(0);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('throws actionable errors when an update hunk does not match', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'xopc-patch-'));
    try {
      await writeFile(join(workspace, 'existing.txt'), 'alpha\nbeta\n', 'utf-8');
      const tool = createApplyPatchTool(workspace);

      await expect(
        tool.execute('tc3', {
          patch: [
            '*** Begin Patch',
            '*** Update File: existing.txt',
            '@@',
            ' alpha',
            '-missing',
            '+gamma',
            '*** End Patch',
          ].join('\n'),
        }),
      ).rejects.toThrow('Re-read the target lines');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not partially apply earlier operations when a later hunk fails', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'xopc-patch-'));
    try {
      await writeFile(join(workspace, 'existing.txt'), 'alpha\nbeta\n', 'utf-8');
      const tool = createApplyPatchTool(workspace);

      await expect(
        tool.execute('tc4', {
          patch: [
            '*** Begin Patch',
            '*** Add File: created.txt',
            '+one',
            '*** Update File: existing.txt',
            '@@',
            ' alpha',
            '-missing',
            '+gamma',
            '*** End Patch',
          ].join('\n'),
        }),
      ).rejects.toThrow('Re-read the target lines');

      await expect(readFile(join(workspace, 'created.txt'), 'utf-8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(workspace, 'existing.txt'), 'utf-8')).toBe('alpha\nbeta\n');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('preserves existing CRLF line endings for updated files', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'xopc-patch-'));
    try {
      await writeFile(join(workspace, 'existing.txt'), 'alpha\r\nbeta\r\n', 'utf-8');
      const tool = createApplyPatchTool(workspace);

      await tool.execute('tc5', {
        patch: [
          '*** Begin Patch',
          '*** Update File: existing.txt',
          '@@',
          ' alpha',
          '-beta',
          '+gamma',
          '*** End Patch',
        ].join('\n'),
      });

      expect(await readFile(join(workspace, 'existing.txt'), 'utf-8')).toBe('alpha\r\ngamma\r\n');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('includes closest numbered lines on hunk mismatch and reports inline TS post-edit diagnostics', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'xopc-patch-diag-'));
    try {
      await writeFile(join(workspace, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true },
        include: ['*.ts'],
      }));
      await writeFile(join(workspace, 'calc.ts'), 'export function add(a: number, b: number): number {\n  return a + b;\n}\n', 'utf-8');
      const tool = createApplyPatchTool(workspace);

      // 1. Mismatch surfaces closest current numbered lines for immediate self-repair.
      await expect(
        tool.execute('tc6', {
          patch: [
            '*** Begin Patch',
            '*** Update File: calc.ts',
            '@@',
            ' export function add(a: number, b: number): number {',
            '-  return a + b + 999;',
            '+  return a - b;',
            ' }',
            '*** End Patch',
          ].join('\n'),
        }),
      ).rejects.toThrow(/Closest current lines[\s\S]*2:   return a \+ b;/);

      // 2. Valid patch introducing a type error surfaces inline post-edit diagnostics.
      const res = await tool.execute('tc7', {
        patch: [
          '*** Begin Patch',
          '*** Update File: calc.ts',
          '@@',
          ' export function add(a: number, b: number): number {',
          '-  return a + b;',
          '+  return "not-a-number";',
          ' }',
          '*** End Patch',
        ].join('\n'),
      });
      const text = (res.content[0] as { text: string }).text;
      expect(text).toContain('[Post-edit diagnostics (typescript');
      expect(text).toContain('TS2322');
      expect((res.details as { postEditDiagnostics?: unknown[] }).postEditDiagnostics?.length).toBeGreaterThan(0);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

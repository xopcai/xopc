import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { clearCodeIntelligenceCaches, queryCodeIntelligence } from '../code-intelligence/index.js';
import { createCodeIntelligenceTool } from '../../tools/code-intelligence-tool.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'xopc-code-intel-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  clearCodeIntelligenceCaches();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('CodeIntelligence (TypeScript + outline fallback)', () => {
  it('supports symbols, definition, references, hover, and live incremental diagnostics', async () => {
    const ws = await makeTempWorkspace();
    await mkdir(join(ws, 'src'), { recursive: true });
    await writeFile(join(ws, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true },
      include: ['src/**/*.ts'],
    }));
    await writeFile(join(ws, 'src/math.ts'), [
      '/** Multiply two integers cleanly. */',
      'export function multiply(a: number, b: number): number {',
      '  return a * b;',
      '}',
      '',
      'export interface CalculationResult {',
      '  value: number;',
      '}',
    ].join('\n'));
    await writeFile(join(ws, 'src/consumer.ts'), [
      "import { multiply, type CalculationResult } from './math.js';",
      '',
      'export function computeArea(w: number, h: number): CalculationResult {',
      '  return { value: multiply(w, h) };',
      '}',
    ].join('\n'));

    // 1. File outline symbols
    const fileSymbols = await queryCodeIntelligence(ws, { action: 'symbols', path: 'src/math.ts' });
    expect(fileSymbols.engine).toBe('typescript');
    expect(fileSymbols.symbols?.map(s => s.name)).toEqual(expect.arrayContaining(['multiply', 'CalculationResult']));

    // 2. Workspace symbol search
    const wsSymbols = await queryCodeIntelligence(ws, { action: 'symbols', symbol: 'computeArea' });
    expect(wsSymbols.symbols?.some(s => s.name === 'computeArea' && s.path === 'src/consumer.ts')).toBe(true);

    // 3. Go-to-definition by symbol name on a line (no manual column math needed)
    const def = await queryCodeIntelligence(ws, {
      action: 'definition',
      path: 'src/consumer.ts',
      line: 4,
      symbol: 'multiply',
    });
    expect(def.locations?.[0]).toMatchObject({ path: 'src/math.ts', line: 2 });

    // 4. Cross-file references
    const refs = await queryCodeIntelligence(ws, {
      action: 'references',
      path: 'src/math.ts',
      line: 2,
      symbol: 'multiply',
    });
    expect(refs.locations?.some(l => l.path === 'src/math.ts' && l.line === 2)).toBe(true);
    expect(refs.locations?.some(l => l.path === 'src/consumer.ts' && l.line === 4)).toBe(true);

    // 5. Hover type signature + JSDoc
    const hover = await queryCodeIntelligence(ws, {
      action: 'hover',
      path: 'src/consumer.ts',
      line: 4,
      symbol: 'multiply',
    });
    expect(hover.hover?.signature).toContain('multiply(a: number, b: number): number');
    expect(hover.hover?.documentation).toContain('Multiply two integers cleanly');

    // 6. Clean incremental diagnostics -> introduce type error -> auto-invalidate -> recover
    const clean = await queryCodeIntelligence(ws, { action: 'diagnostics', paths: ['src/consumer.ts'] });
    expect(clean.diagnostics).toEqual([]);

    await writeFile(join(ws, 'src/consumer.ts'), [
      "import { multiply, type CalculationResult } from './math.js';",
      'export function computeArea(w: number, h: number): CalculationResult {',
      '  return { value: multiply(w, "bad") };',
      '}',
    ].join('\n'));
    const broken = await queryCodeIntelligence(ws, { action: 'diagnostics', paths: ['src/consumer.ts'] });
    expect(broken.diagnostics?.length).toBeGreaterThan(0);
    expect(broken.diagnostics?.[0]).toMatchObject({ file: 'src/consumer.ts', code: 'TS2345' });
  });

  it('provides structural outline fallback for Python/Go/Rust files without an LSP binary', async () => {
    const ws = await makeTempWorkspace();
    await writeFile(join(ws, 'worker.py'), [
      'class TaskRunner:',
      '    def run(self):',
      '        return 1',
      '',
      'async def dispatch_job(job_id: str):',
      '    return job_id',
    ].join('\n'));

    const res = await queryCodeIntelligence(ws, { action: 'symbols', path: 'worker.py' });
    expect(['outline', 'lsp']).toContain(res.engine);
    expect(res.symbols?.map(s => s.name)).toEqual(expect.arrayContaining(['TaskRunner', 'run', 'dispatch_job']));
  });

  it('enforces workspace file policy in createCodeIntelligenceTool', async () => {
    const ws = await makeTempWorkspace();
    await writeFile(join(ws, '.env'), 'SECRET=123\n');
    const tool = createCodeIntelligenceTool(ws);
    await expect(tool.execute('call-1', { action: 'symbols', path: '.env' })).rejects.toThrow();
  });
});

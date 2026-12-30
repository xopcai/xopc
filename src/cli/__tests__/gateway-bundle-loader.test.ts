import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { buildCloudCellLauncherSource } from '../../../scripts/build-gateway-bundle.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

function writeSyntheticBundle(dir: string): void {
  const chunkA = Buffer.from('export const greeting = "hello-on-demand";\n', 'utf8');
  const chunkUnused = Buffer.from('throw new Error("unused chunk should never be loaded");\n', 'utf8');
  const chunkEntry = Buffer.from(
    [
      'import { greeting } from "./chunk-a.js";',
      'export async function runBundledGateway(argv) {',
      '  process.stdout.write(JSON.stringify({ greeting, argv }));',
      '  return true;',
      '}',
    ].join('\n'),
    'utf8',
  );

  const parts = [
    ['chunk-a.js', chunkA],
    ['chunk-unused.js', chunkUnused],
    ['gateway.js', chunkEntry],
  ] as const;

  const index: Record<string, [number, number]> = {};
  let offset = 0;
  const bufs: Buffer[] = [];
  for (const [name, buf] of parts) {
    index[name] = [offset, buf.byteLength];
    bufs.push(buf);
    offset += buf.byteLength;
  }

  writeFileSync(join(dir, 'chunks.bin'), Buffer.concat(bufs));
  writeFileSync(join(dir, 'chunks.json'), `${JSON.stringify(index)}\n`);
}

describe('on-demand chunks.bin bundle loaders', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('runGatewayBundle reads only imported chunks via positioned readSync under real Node ESM', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-chunks-loader-'));
    dirs.push(dir);
    writeSyntheticBundle(dir);

    const loaderUrl = pathToFileURL(join(repoRoot, 'src/cli/gateway-bundle-loader.ts')).href;
    const bundleUrl = pathToFileURL(`${dir}/`).href;
    const stdout = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { runGatewayBundle } from ${JSON.stringify(loaderUrl)};
         const ok = await runGatewayBundle(new URL(${JSON.stringify(bundleUrl)}), ['node', 'xopc', 'gateway']);
         if (!ok) process.exit(2);`,
      ],
      { encoding: 'utf8' },
    );

    expect(JSON.parse(stdout)).toEqual({
      greeting: 'hello-on-demand',
      argv: ['node', 'xopc', 'gateway'],
    });
  });

  it('Cloud Cell standalone launcher in build-gateway-bundle.mjs uses on-demand positioned reads instead of eager readFileSync(chunks.bin)', () => {
    const launcherSource = buildCloudCellLauncherSource();
    expect(launcherSource).toContain("openSync(new URL('chunks.bin', root), 'r')");
    expect(launcherSource).toContain('readSync(chunksFd');
    expect(launcherSource).toContain('closeSync(chunksFd)');
    expect(launcherSource).not.toContain("readFileSync(new URL('chunks.bin', root))");

    const dir = mkdtempSync(join(tmpdir(), 'xopc-cell-launcher-'));
    dirs.push(dir);
    writeSyntheticBundle(dir);
    const launcherPath = join(dir, 'index.mjs');
    writeFileSync(launcherPath, launcherSource, 'utf8');

    const stdout = execFileSync(process.execPath, [launcherPath, 'gateway', '--port', '18790'], {
      encoding: 'utf8',
    });

    expect(JSON.parse(stdout)).toEqual({
      greeting: 'hello-on-demand',
      argv: [process.execPath, launcherPath, 'gateway', '--port', '18790'],
    });
  });
});

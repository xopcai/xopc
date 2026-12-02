import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Command } from 'commander';

import { packAppDirectoryToZip, verifyAppDirectory } from '../../local-apps/app-pack.js';
import { register, type CLIContext } from '../registry.js';

function createAppCommand(_ctx: CLIContext): Command {
  const command = new Command('app').description('Verify and package xopc-store local apps (type=app)');

  command
    .command('verify <dir>')
    .description('Validate a local app package directory against xopc-store UI-only rules')
    .option('--json', 'Output JSON')
    .action((dir: string, options: { json?: boolean }) => {
      const result = verifyAppDirectory(dir);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok && result.manifest) {
        console.log(`✓ ${result.manifest.id}@${result.manifest.version} (${result.fileCount} files, ${result.totalBytes} bytes, risk=${result.riskTier})`);
        if (result.collections.length > 0) {
          console.log(`  collections: ${result.collections.join(', ')}`);
        }
      } else {
        console.error(`✗ App verification failed for ${dir}:`);
        for (const err of result.errors) console.error(`  - ${err}`);
      }
      if (!result.ok) process.exitCode = 1;
    });

  command
    .command('pack <dir>')
    .description('Verify and package a local app directory into an immutable xopc-store ZIP')
    .option('-o, --out <file>', 'Output ZIP file path')
    .option('--json', 'Output JSON summary')
    .action((dir: string, options: { out?: string; json?: boolean }) => {
      const packed = packAppDirectoryToZip(dir);
      const outPath = resolve(options.out || `${packed.manifest.id}-${packed.manifest.version}.zip`);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, packed.buffer);
      const summary = {
        id: packed.manifest.id,
        version: packed.manifest.version,
        outPath,
        bytes: packed.buffer.length,
        sha256: packed.sha256,
        fileCount: packed.fileCount,
        riskTier: packed.riskTier,
        permissions: packed.permissions,
        collections: packed.collections,
      };
      if (options.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`✓ Packed ${summary.id}@${summary.version} → ${summary.outPath}`);
        console.log(`  bytes: ${summary.bytes}, sha256: ${summary.sha256}`);
      }
    });

  command
    .command('pack-catalog')
    .description('Verify and package every official app under a catalog directory')
    .option('--dir <dir>', 'Catalog directory', 'catalog/apps')
    .option('-o, --out <dir>', 'Output directory', 'dist/app-store-packages')
    .option('--app <id...>', 'Pack only these catalog apps')
    .option('--json', 'Output JSON manifest')
    .action((options: { dir: string; out: string; json?: boolean; app?: string[] }) => {
      const catalogDir = resolve(options.dir);
      const outDir = resolve(options.out);
      const names = readdirSync(catalogDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name);
      const requested = new Set(options.app ?? names);
      for (const name of requested) {
        if (!names.includes(name)) throw new Error(`Unknown catalog app: ${name}`);
      }
      mkdirSync(outDir, { recursive: true });
      const results = [];
      for (const name of names.filter((entry) => requested.has(entry))) {
        const appDir = join(catalogDir, name);
        const packed = packAppDirectoryToZip(appDir);
        const zipName = `${packed.manifest.id}-${packed.manifest.version}.zip`;
        const zipPath = join(outDir, zipName);
        writeFileSync(zipPath, packed.buffer);
        results.push({
          id: packed.manifest.id,
          name: packed.manifest.name,
          version: packed.manifest.version,
          file: zipName,
          bytes: packed.buffer.length,
          sha256: packed.sha256,
          riskTier: packed.riskTier,
          permissions: packed.permissions,
          collections: packed.collections,
          categories: packed.manifest.categories ?? [],
          localizations: packed.manifest.localizations,
        });
      }
      const manifestPath = join(outDir, 'catalog-packages.json');
      writeFileSync(manifestPath, `${JSON.stringify({ packages: results }, null, 2)}\n`, 'utf8');
      if (options.json) {
        console.log(JSON.stringify({ outDir, manifestPath, packages: results }, null, 2));
      } else {
        console.log(`✓ Packed ${results.length} official apps → ${outDir}`);
        for (const item of results) {
          console.log(`  - ${item.id}@${item.version} (${item.bytes} bytes, sha256=${item.sha256.slice(0, 12)}…)`);
        }
      }
    });

  return command;
}

register({
  id: 'app',
  name: 'app',
  description: 'Verify and package xopc-store local apps (type=app)',
  factory: createAppCommand,
  metadata: {
    category: 'utility',
    examples: [
      'xopc app verify catalog/apps/morning-brief',
      'xopc app pack catalog/apps/morning-brief',
      'xopc app pack-catalog --dir catalog/apps --out dist/app-store-packages',
    ],
  },
});

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  root: repoRoot,
  resolve: {
    extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json', '.ets'],
    alias: {
      '@xopcai/xopc': path.resolve(repoRoot, 'src'),
      '@': path.resolve(repoRoot, 'web/src'),
      '@earendil-works/pi-ai/utils/oauth-page': path.resolve(repoRoot, 'src/auth/oauth/oauth-page.ts'),
      react: path.resolve(repoRoot, 'web/node_modules/react'),
      'react-dom': path.resolve(repoRoot, 'web/node_modules/react-dom'),
      'react-router-dom': path.resolve(repoRoot, 'web/node_modules/react-router-dom'),
    },
  },
  plugins: [
    {
      name: 'xopc-e2e-arkts-transform',
      transform(source: string, id: string) {
        if (!id.endsWith('.ets')) return;
        return ts.transpileModule(source, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
          },
          fileName: id.replace(/\.ets$/, '.ts'),
        }).outputText;
      },
    },
  ],
  test: {
    execArgv: ['--no-experimental-webstorage'],
    include: ['test/e2e-p0-p1/**/*.test.{ts,tsx}'],
    setupFiles: [path.resolve(repoRoot, 'test/vitest.setup.ts')],
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

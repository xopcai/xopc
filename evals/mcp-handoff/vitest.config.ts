import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

export default defineConfig({
  resolve: {
    alias: {
      '@xopcai/xopc': path.resolve(rootDir, 'src'),
    },
  },
  test: {
    execArgv: ['--no-experimental-webstorage'],
    include: [path.resolve(__dirname, '**/*.test.ts')],
    setupFiles: [path.resolve(rootDir, 'test/vitest.setup.ts')],
  },
});

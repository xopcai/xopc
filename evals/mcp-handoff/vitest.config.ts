import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

// Keep this Node-only suite free of vitest/config's optional jsdom globals.
export default {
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
};

import { defineConfig } from 'vitest/config';

import root from '../../vitest.config.js';

export default defineConfig({
  resolve: root.resolve,
  test: {
    include: ['experiments/event-followup/ephemeral.test.ts'],
    setupFiles: ['test/vitest.setup.ts'],
    execArgv: ['--no-experimental-webstorage'],
  },
});

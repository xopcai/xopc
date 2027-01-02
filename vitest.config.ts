import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const setupFile = path.resolve(__dirname, 'test/vitest.setup.ts');
const coreTests = ['src/**/*.{test,spec}.{ts,tsx}'];
const integrationTests = [
  'src/**/*{integration,e2e,live}*.test.{ts,tsx}',
  'src/channels/attachments/__tests__/voice-stt-webchat.test.ts',
  'src/voice/audio/__tests__/normalize.test.ts',
];
const componentTests = [
  'src/activity/**/*.{test,spec}.{ts,tsx}',
  'src/agent-catalog/**/*.{test,spec}.{ts,tsx}',
  'src/automations/**/*.{test,spec}.{ts,tsx}',
  'src/capabilities/**/*.{test,spec}.{ts,tsx}',
  'src/chat-previews/**/*.{test,spec}.{ts,tsx}',
  'src/connectors/**/*.{test,spec}.{ts,tsx}',
  'src/execution-environments/**/*.{test,spec}.{ts,tsx}',
  'src/gateway/**/*.{test,spec}.{ts,tsx}',
  'src/session/history/**/*.{test,spec}.{ts,tsx}',
  'src/knowledge/**/*.{test,spec}.{ts,tsx}',
  'src/local-apps/**/*.{test,spec}.{ts,tsx}',
  'src/notifications/**/*.{test,spec}.{ts,tsx}',
  'src/projects/**/*.{test,spec}.{ts,tsx}',
  'src/session/**/*.{test,spec}.{ts,tsx}',
  'src/storage/**/*.{test,spec}.{ts,tsx}',
  'src/tasks/**/*.{test,spec}.{ts,tsx}',
];

export default defineConfig({
  resolve: {
    alias: {
      '@xopcai/xopc': path.resolve(__dirname, 'src'),
      '@': path.resolve(__dirname, 'web/src'),
      '@earendil-works/pi-ai/utils/oauth-page': path.resolve(__dirname, 'src/auth/oauth/oauth-page.ts'),
    },
  },
  test: {
    // Let jsdom supply browser storage instead of Node's file-backed globals.
    execArgv: ['--no-experimental-webstorage'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'apps/mobile-harmony/**/build/**',
    ],
    projects: [
      {
        extends: true,
        test: {
          name: 'electron-desktop',
          include: [
            'electron/endpoint/**/*.{test,spec}.{ts,tsx}',
            'electron/browser/**/*.{test,spec}.{ts,tsx}',
            'electron/screenshot/**/*.{test,spec}.{ts,tsx}',
            'electron/__tests__/gateway-process*.test.ts',
            'electron/__tests__/gateway-connections-local-older.test.ts',
            'electron/__tests__/desktop-gateway*.test.ts',
            'electron/__tests__/desktop-screenshot.test.ts',
            'electron/__tests__/trusted-renderer.test.ts',
            'electron/__tests__/electron-user-paths.test.ts',
            'electron/__tests__/windows-signature.test.ts',
            'electron/__tests__/windows-signature-process.test.ts',
            'electron/__tests__/system-settings-behavior.test.ts',
            'electron/__tests__/lid-awake-manager.test.ts',
            'electron/__tests__/desktop-power-bridge.test.ts',
            'electron/__tests__/temporary-preview-file.test.ts',
            'electron/__tests__/external-intake.test.ts',
            'electron/__tests__/file-resource-path.test.ts',
            'electron/__tests__/terminal-ipc.test.ts',
            'electron/__tests__/quit-impact.test.ts',
            'electron/__tests__/quit-confirmation.test.ts',
            'electron/__tests__/installer-quit.test.ts',
            'electron/__tests__/uninstall-paths.test.ts',
            'electron/__tests__/recent-files.test.ts',
            'electron/__tests__/tunnel-main.test.ts',
            'electron/__tests__/tunnel-tray-status.test.ts',
            'electron/__tests__/menu.test.ts',
            'electron/__tests__/tray.test.ts',
            'electron/__tests__/project-mount-store.test.ts',
            'electron/__tests__/login-shell-path.test.ts',
            'electron/__tests__/local-coding-runner.test.ts',
            'electron/__tests__/understanding-sources-ipc.test.ts',
            'electron/__tests__/window-lifecycle.test.ts',
            'electron/__tests__/permission-guide.test.ts',
            'electron/__tests__/privacy-deep-links.test.ts',
          ],
          setupFiles: [setupFile],
          maxWorkers: 2,
          sequence: { groupOrder: 4 },
        },
      },
      {
        extends: true,
        test: {
          name: 'unit',
          include: [...coreTests, 'electron/__tests__/auto-updater.test.ts', 'electron/__tests__/startup-failure.test.ts', 'electron/__tests__/startup-recovery.test.ts', 'electron/__tests__/loading-page.test.ts', 'electron/__tests__/shell-style-guard.test.ts', 'electron/__tests__/update-preferences.test.ts'],
          exclude: [...componentTests, ...integrationTests],
          setupFiles: [setupFile],
          maxWorkers: '40%',
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'component',
          include: componentTests,
          exclude: integrationTests,
          setupFiles: [setupFile],
          maxWorkers: '30%',
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: integrationTests,
          setupFiles: [setupFile],
          maxWorkers: 2,
          sequence: { groupOrder: 2 },
        },
      },
      {
        extends: true,
        test: {
          name: 'extensions',
          include: ['extensions/{telegram,feishu,weixin,slack,discord,dingtalk,wecom}/src/**/*.{test,spec}.{ts,tsx}'],
          setupFiles: [setupFile],
          maxWorkers: '30%',
          sequence: { groupOrder: 3 },
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          include: ['web/src/**/*.{test,spec}.{ts,tsx}'],
          setupFiles: [setupFile, path.resolve(__dirname, 'web/test-setup.ts')],
          maxWorkers: '30%',
          sequence: { groupOrder: 3 },
        },
      },
      {
        extends: true,
        test: {
          name: 'packages',
          include: ['packages/**/*.{test,spec}.{ts,tsx}'],
          setupFiles: [setupFile],
          maxWorkers: '30%',
          sequence: { groupOrder: 3 },
        },
      },
      {
        extends: true,
        test: {
          name: 'scripts',
          include: ['scripts/**/*.{test,spec}.{ts,tsx}', 'evals/**/__tests__/*.{test,spec}.{ts,tsx}'],
          setupFiles: [setupFile],
          maxWorkers: '30%',
          sequence: { groupOrder: 3 },
        },
      },
    ],
  },
});

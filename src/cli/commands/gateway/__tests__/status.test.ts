import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStatusCommand } from '../status.js';
import { acquireGatewayLock } from '../../../../gateway/lock.js';
import { getContextWithOpts } from '../../../context.js';
import * as gatewayClient from '../../../utils/gateway-client.js';

vi.mock('../../../../config/loader.js', () => ({
  loadDotenvIfAllowed: vi.fn(),
}));

vi.mock('../../../context.js', () => ({ getContextWithOpts: vi.fn() }));

vi.mock('../../../../gateway/lock.js', () => ({
  acquireGatewayLock: vi.fn(),
  GatewayLockError: class GatewayLockError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'GatewayLockError';
    }
  },
}));

vi.mock('../../../utils/gateway-client.js', () => ({
  callGatewayApi: vi.fn(),
  addGatewayClientOptions: vi.fn((cmd) => cmd),
  parseGatewayClientOptions: vi.fn(() => ({ timeoutMs: 10_000, json: false })),
  resolveGatewayUrl: vi.fn(() => 'http://127.0.0.1:18790'),
}));

vi.mock('../../../../daemon/service.js', () => ({
  resolveGatewayService: vi.fn().mockResolvedValue({
    label: 'ai.xopc.gateway',
    loadedText: 'LaunchAgent (loaded)',
    notLoadedText: 'not installed',
    isLoaded: vi.fn().mockResolvedValue(false),
    readRuntime: vi.fn().mockResolvedValue({ status: 'stopped' }),
    readCommand: vi.fn().mockResolvedValue(null),
  }),
  isDaemonAvailableAsync: vi.fn().mockResolvedValue(true),
  getPlatformName: vi.fn(() => 'macOS (LaunchAgent)'),
}));

describe('Gateway Status Command', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let processExitSpy: ReturnType<typeof vi.spyOn>;

  let stateDir: string;
  let configPath: string;

  beforeEach(() => {
    vi.resetAllMocks();
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-gateway-command-'));
    configPath = join(stateDir, 'xopc.json');
    vi.mocked(getContextWithOpts).mockReturnValue({
      configPath,
      workspacePath: join(stateDir, 'workspace'),
      isVerbose: false,
      argv: [],
    });
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    vi.mocked(gatewayClient.callGatewayApi).mockResolvedValue({
      ok: false,
      status: 0,
      error: 'ECONNREFUSED',
      durationMs: 1,
    });
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    processExitSpy.mockRestore();
    rmSync(stateDir, { recursive: true, force: true });
  });

  describe('createStatusCommand', () => {
    it('should create command with correct name and description', () => {
      const cmd = createStatusCommand();
      expect(cmd.name()).toBe('status');
      expect(cmd.description()).toBe('Check gateway status (service + connectivity)');
    });
  });

  describe('status checking', () => {
    it('should show not running when lock can be acquired and probe fails', async () => {
      const mockConfig = {
        gateway: {
          port: 18790,
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(acquireGatewayLock).mockResolvedValue({
        release: vi.fn().mockResolvedValue(undefined),
      } as any);

      const cmd = createStatusCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(acquireGatewayLock).toHaveBeenCalledWith(configPath, {
        timeoutMs: 100,
        port: 18790,
      });
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('not running'));
      expect(processExitSpy).toHaveBeenCalledWith(1);
    });

    it('should show running when GatewayLockError is thrown', async () => {
      const mockConfig = {
        gateway: {
          port: 18790,
          auth: {
            token: 'test-token-1234567890',
          },
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(acquireGatewayLock).mockRejectedValue(
        new (await import('../../../../gateway/lock.js')).GatewayLockError('Lock exists'),
      );

      const cmd = createStatusCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Gateway Status'));
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('18790'));
      expect(processExitSpy).toHaveBeenCalledWith(0);
    });

    it('should display token configured when available', async () => {
      const mockConfig = {
        gateway: {
          port: 18790,
          auth: {
            token: 'abcdef1234567890abcdef1234567890',
          },
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(acquireGatewayLock).mockRejectedValue(
        new (await import('../../../../gateway/lock.js')).GatewayLockError('Lock exists'),
      );

      const cmd = createStatusCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('configured'));
    });

    it('should use default port when not configured', async () => {
      const mockConfig = {
        gateway: {},
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(acquireGatewayLock).mockResolvedValue({
        release: vi.fn().mockResolvedValue(undefined),
      } as any);

      const cmd = createStatusCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(acquireGatewayLock).toHaveBeenCalledWith(expect.any(String), {
        timeoutMs: 100,
        port: 18790,
      });
    });
  });

  describe('error handling', () => {
    it('should handle unexpected errors', async () => {
      const mockConfig = {
        gateway: {
          port: 18790,
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(acquireGatewayLock).mockRejectedValue(new Error('Unexpected error'));

      const cmd = createStatusCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleErrorSpy).toHaveBeenCalledWith('❌ Failed to check status:', expect.any(Error));
      expect(processExitSpy).toHaveBeenCalledWith(1);
    });
  });
});

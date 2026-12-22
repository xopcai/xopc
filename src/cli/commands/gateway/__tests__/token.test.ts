import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTokenCommand } from '../token.js';
import { saveConfig } from '../../../../config/loader.js';
import { getContextWithOpts } from '../../../context.js';

vi.mock('../../../../config/loader.js', () => ({
  loadDotenvIfAllowed: vi.fn(),
  saveConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../context.js', () => ({ getContextWithOpts: vi.fn() }));

vi.mock('../../../../utils/logger.js', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
  }),
}));

vi.mock('../../../../daemon/service.js', () => ({
  isDaemonAvailableAsync: vi.fn().mockResolvedValue(false),
  resolveGatewayService: vi.fn(),
}));

describe('Gateway Token Command', () => {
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
    vi.stubEnv('XOPC_GATEWAY_TOKEN', undefined);
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    processExitSpy.mockRestore();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
  });

  describe('createTokenCommand', () => {
    it('should create command with correct name and description', () => {
      const cmd = createTokenCommand();
      expect(cmd.name()).toBe('token');
      expect(cmd.description()).toBe('Manage gateway authentication token');
    });

    it('should have --generate option', () => {
      const cmd = createTokenCommand();
      const generateOption = cmd.options.find((opt: any) => opt.attributeName() === 'generate');
      expect(generateOption).toBeDefined();
    });

    it('should have --mode option with default value', () => {
      const cmd = createTokenCommand();
      const modeOption = cmd.options.find((opt: any) => opt.attributeName() === 'mode');
      expect(modeOption).toBeDefined();
    });
  });

  describe('token display', () => {
    it('should display current token when available', async () => {
      const mockConfig = {
        gateway: {
          auth: {
            mode: 'token',
            token: 'test-token-1234567890abcdef',
          },
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith(`Source: ${configPath}`);
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Current gateway token'));
      expect(processExitSpy).toHaveBeenCalledWith(0);
    });

    it('should display warning when no token configured', async () => {
      const mockConfig = {
        gateway: {
          auth: {},
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('No token configured'));
      expect(processExitSpy).toHaveBeenCalledWith(0);
    });

    it('should display disabled message when mode is none', async () => {
      const mockConfig = {
        gateway: {
          auth: {
            mode: 'none',
          },
        },
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('authentication is disabled'));
      expect(processExitSpy).toHaveBeenCalledWith(0);
    });

    it('should display the installed service token and report drift', async () => {
      const { isDaemonAvailableAsync, resolveGatewayService } = await import('../../../../daemon/service.js');
      vi.mocked(isDaemonAvailableAsync).mockResolvedValue(true);
      vi.mocked(resolveGatewayService).mockResolvedValue({
        isLoaded: vi.fn().mockResolvedValue(true),
        readCommand: vi.fn().mockResolvedValue({
          programArguments: [],
          environment: { XOPC_GATEWAY_TOKEN: 'service-token-1234567890abcdef' },
        }),
      } as any);
      writeFileSync(configPath, JSON.stringify({
        gateway: { auth: { mode: 'token', token: 'config-token-1234567890abcdef' } },
      }));

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(consoleLogSpy).toHaveBeenCalledWith('   service-token-1234567890abcdef');
      expect(consoleLogSpy).toHaveBeenCalledWith('Source: installed gateway service');
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Token drift detected'));
    });
  });

  describe('token generation', () => {
    it('should generate new token with --generate flag', async () => {
      const mockConfig = {
        gateway: {},
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      vi.mocked(saveConfig).mockResolvedValue(undefined);

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test', '--generate']);

      expect(saveConfig).toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Generated new gateway token'));
      expect(processExitSpy).toHaveBeenCalledWith(0);
    });

    it('should generate token with correct length', async () => {
      const mockConfig = {
        gateway: {},
      };
      writeFileSync(configPath, JSON.stringify(mockConfig));
      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test', '--generate']);

      const [savedConfig] = vi.mocked(saveConfig).mock.calls[0];
      expect(savedConfig.gateway?.auth?.token).toHaveLength(48); // 24 bytes = 48 hex chars
      expect(savedConfig.gateway?.auth?.mode).toBe('token');
    });
  });

  describe('error handling', () => {
    it('should handle config load errors', async () => {
      writeFileSync(configPath, '{');

      const cmd = createTokenCommand();
      await cmd.parseAsync(['node', 'test']);

      expect(processExitSpy).toHaveBeenCalledWith(1);
    });
  });
});

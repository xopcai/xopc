import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { loadConfig } from '../../../config/loader.js';
import { ConfigSchema } from '../../../config/schema.js';
import { isXopcDatabaseOpen } from '../../../storage/sqlite/connection.js';
import { initWorkspace } from '../init-workspace.js';
import { initWorkspaceCore } from '../init-workspace-core.js';

describe('initWorkspace', () => {
  beforeAll(async () => {
    await import('../../../config/validate-channel-configs.js');
  }, 30_000);

  it('prepares new and existing gateway config before opening the database', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-gateway-'));
    try {
      const options = {
        configPath: join(root, 'xopc.json'),
        workspacePath: join(root, 'workspace'),
        deferApplicationBootstrap: true,
      };

      expect(isXopcDatabaseOpen()).toBe(false);
      const fresh = await initWorkspace(options);
      expect(fresh.configCreated).toBe(true);
      expect(fresh.config.channels).toHaveProperty('telegram');
      expect(isXopcDatabaseOpen()).toBe(false);

      const saved = await initWorkspace(options);
      expect(saved.configCreated).toBe(false);
      expect(saved.token).toBe(fresh.token);
      expect(isXopcDatabaseOpen()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('creates config and workspace with skipChannelPluginValidation (Electron path; no bundled channel graph)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-skip-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      const result = await initWorkspace({
        configPath,
        workspacePath,
        skipChannelPluginValidation: true,
      });
      expect(result.token.length).toBeGreaterThan(10);
      expect(result.configCreated).toBe(true);
      const raw = readFileSync(configPath, 'utf8');
      expect(raw).toContain('"token"');
      expect(raw).toContain(result.token);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('initWorkspaceCore matches Electron shell init without channel plugins', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-core-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      const result = await initWorkspaceCore({
        configPath,
        workspacePath,
        persistWorkspacePath: true,
      });
      expect(result.token.length).toBeGreaterThan(10);
      expect(result.configCreated).toBe(true);
      expect(readFileSync(configPath, 'utf8')).toContain(result.token);
      expect(readFileSync(configPath, 'utf8')).not.toContain('"agents"');
      expect(new AgentCatalogRepository().get('coder')).not.toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('upgrades saved idle compaction settings during Electron workspace initialization', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-idle-compaction-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      const gateway = { port: 18791, auth: { mode: 'token', token: 'existing-token' } };
      const idle = { enabled: false, idleMs: 45_000 };
      writeFileSync(configPath, JSON.stringify({
        gateway,
        userContext: { contextPlanning: { compaction: { personalIdle: idle } } },
      }));

      const result = await initWorkspaceCore({ configPath, workspacePath, persistWorkspacePath: true });

      expect(result.configCreated).toBe(false);
      expect(result.token).toBe(gateway.auth.token);
      expect(result.config.userContext.contextPlanning.compaction.assistantIdle).toMatchObject(idle);
      expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
        gateway,
        userContext: { contextPlanning: { compaction: { assistantIdle: idle } } },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('creates config with full channel plugin validation by default', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-full-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      const result = await initWorkspace({
        configPath,
        workspacePath,
      });
      expect(result.token.length).toBeGreaterThan(10);
      expect(readFileSync(configPath, 'utf8')).toContain(result.token);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists default agent workspace root when persistWorkspacePath', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-persist-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      await initWorkspace({
        configPath,
        workspacePath,
        persistWorkspacePath: true,
        skipChannelPluginValidation: true,
      });
      expect(new AgentCatalogRepository().get('main')?.workspace).toBe(workspacePath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves an existing config when it is incompatible with the current schema', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-init-invalid-config-'));
    try {
      const configPath = join(root, 'xopc.json');
      const workspacePath = join(root, 'workspace', 'main');
      const defaults = ConfigSchema.parse(undefined);
      const incompatibleConfig = {
        ...defaults,
        gateway: {
          ...defaults.gateway,
          corsOrigins: ['https://gateway.example.com'],
        },
        userContext: {
          ...defaults.userContext,
          memory: { mode: 'confirmWrite' },
        },
      };
      const original = `${JSON.stringify(incompatibleConfig, null, 2)}\n`;
      writeFileSync(configPath, original, 'utf8');

      expect(() => loadConfig(configPath)).toThrow();
      await expect(initWorkspaceCore({ configPath, workspacePath })).rejects.toThrow();
      expect(readFileSync(configPath, 'utf8')).toBe(original);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

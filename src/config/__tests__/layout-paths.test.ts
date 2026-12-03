/**
 * OpenClaw-aligned layout path resolution tests.
 *
 * Guards the 8 alignment points from `docs/layout-alignment-plan.md`:
 *  1. State root fixed at `~/.xopc` (no profile suffix)
 *  2. Default workspace at `~/.xopc/workspace` (no `/main`)
 *  3. Non-default agent workspace at `~/.xopc/workspace-<id>`
 *  4. Profile workspace at `~/.xopc/workspace-<profile>`
 *  5. Profile Markdown files live under `agents/<id>/profile/`
 *  6. Workspace state at `<workspace>/.xopc/workspace-state.json`
 *  7. Auth profiles at `agents/<id>/agent/auth-profiles.json` (no credentials subdir)
 *  8. Git init on brand-new workspace (tested in workspace-seed.test.ts)
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import type { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { closeXopcDatabase } from '../../storage/sqlite/index.js';
import { resolveStateDir } from '../paths-state.js';
import { resolveDefaultAgentWorkspaceDir } from '../workspace-defaults.js';
import {
  resolveAgentWorkspaceDir,
  resolveAgentDir,
  resolveAgentHomeDir,
  resolveAgentProfileDir,
  resolveAgentProfileMarkdownPath,
  resolveDefaultAgentId,
} from '../../agent/agent-scope.js';
import {
  resolveWorkspaceStateDir,
  resolveWorkspaceStatePath,
  resolveAgentAuthProfilesPath,
  resolveAgentProfileDir as resolveAgentProfileDirFromPaths,
  resolveAgentProfileMarkdownPath as resolveAgentProfileMarkdownPathFromPaths,
  resolveXopcDatabasePath,
  resolveBundledExtensionsDir,
  hasBundledExtensionManifest,
  FILENAMES,
} from '../paths.js';

const HOME = homedir();
const STATE_DIR = join(HOME, '.xopc');
const originalEnv = process.env;
let catalog: AgentCatalogRepository;

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.XOPC_STATE_DIR;
  delete process.env.XOPC_PROFILE;
  delete process.env.XOPC_WORKSPACE;
  delete process.env.XOPC_HOME;
  delete process.env.XOPC_BUNDLED_EXTENSIONS_ROOT;
  catalog = initializeTestAgentCatalog({
    agents: [
      { id: 'main', enabled: true },
      { id: 'helper', enabled: true },
      { id: 'research', enabled: true },
    ],
  });
});

afterEach(() => {
  closeXopcDatabase();
  process.env = originalEnv;
});

describe('Layout alignment: state root and workspace paths', () => {
  it('#1: resolveStateDir is fixed ~/.xopc regardless of profile', () => {
    expect(resolveStateDir()).toBe(STATE_DIR);

    process.env.XOPC_PROFILE = 'dev';
    expect(resolveStateDir()).toBe(STATE_DIR);

    process.env.XOPC_PROFILE = 'production';
    expect(resolveStateDir()).toBe(STATE_DIR);
  });

  it('#2: default workspace is ~/.xopc/workspace (no /main suffix)', () => {
    const result = resolveDefaultAgentWorkspaceDir(process.env);
    expect(result).toBe(join(STATE_DIR, 'workspace'));
    expect(result).not.toContain('/main');
  });

  it('#3: non-default agent workspace is ~/.xopc/workspace-<id>', () => {
    expect(resolveAgentWorkspaceDir('helper')).toBe(join(STATE_DIR, 'workspace-helper'));
    expect(resolveAgentWorkspaceDir('research')).toBe(join(STATE_DIR, 'workspace-research'));
  });

  it('#4: profile workspace is ~/.xopc/workspace-<profile>', () => {
    process.env.XOPC_PROFILE = 'staging';
    const result = resolveDefaultAgentWorkspaceDir(process.env);
    expect(result).toBe(join(STATE_DIR, 'workspace-staging'));
  });

  it('#4: profile "default" returns plain workspace', () => {
    process.env.XOPC_PROFILE = 'default';
    const result = resolveDefaultAgentWorkspaceDir(process.env);
    expect(result).toBe(join(STATE_DIR, 'workspace'));
  });

  it('default agent (main) workspace matches resolveDefaultAgentWorkspaceDir', () => {
    const fromScope = resolveAgentWorkspaceDir('main');
    const fromDefault = resolveDefaultAgentWorkspaceDir(process.env);
    expect(fromScope).toBe(fromDefault);
  });

  it('XOPC_WORKSPACE env overrides default workspace', () => {
    process.env.XOPC_WORKSPACE = '/custom/workspace';
    const result = resolveDefaultAgentWorkspaceDir(process.env);
    expect(result).toBe('/custom/workspace');
  });

  it('XOPC_BUNDLED_EXTENSIONS_ROOT overrides bundled extension discovery when it exists', () => {
    const dir = join(tmpdir(), `xopc-bundled-extensions-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    process.env.XOPC_BUNDLED_EXTENSIONS_ROOT = dir;
    try {
      expect(existsSync(dir)).toBe(true);
      expect(resolveBundledExtensionsDir()).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recognizes bundled extension directories only when they contain a manifest file', () => {
    const dir = join(tmpdir(), `xopc-incomplete-bundled-extensions-${process.pid}`);
    const extensionDir = join(dir, 'telegram');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(extensionDir, { recursive: true });
    try {
      expect(hasBundledExtensionManifest(dir)).toBe(false);

      mkdirSync(join(extensionDir, 'xopc.extension.json'));
      expect(hasBundledExtensionManifest(dir)).toBe(false);

      rmSync(join(extensionDir, 'xopc.extension.json'), { recursive: true, force: true });
      writeFileSync(join(extensionDir, 'xopc.extension.json'), '{}');
      expect(hasBundledExtensionManifest(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers source extensions/ over dist/extensions/ when running from TypeScript sources', () => {
    const repoExtensions = fileURLToPath(new URL('../../../extensions', import.meta.url));
    expect(resolveBundledExtensionsDir()).toBe(repoExtensions);
  });
});

describe('Layout alignment: agent internal paths', () => {
  it('#5: resolveAgentProfileDir is agents/<id>/profile/', () => {
    expect(resolveAgentProfileDir('main')).toBe(join(STATE_DIR, 'agents', 'main', 'profile'));
    expect(resolveAgentProfileDir('helper')).toBe(join(STATE_DIR, 'agents', 'helper', 'profile'));
  });

  it('#5: resolveAgentProfileMarkdownPath matches paths.ts wrappers', () => {
    expect(resolveAgentProfileMarkdownPath('main', 'SOUL.md')).toBe(
      join(STATE_DIR, 'agents', 'main', 'profile', 'SOUL.md'),
    );
    expect(resolveAgentProfileMarkdownPathFromPaths('helper', 'AGENTS.md')).toBe(
      resolveAgentProfileMarkdownPath('helper', 'AGENTS.md'),
    );
    expect(resolveAgentProfileDirFromPaths('research')).toBe(resolveAgentProfileDir('research'));
  });

  it('resolveAgentDir returns agents/<id>/agent/', () => {
    expect(resolveAgentDir('main')).toBe(join(STATE_DIR, 'agents', 'main', 'agent'));
    expect(resolveAgentDir('helper')).toBe(join(STATE_DIR, 'agents', 'helper', 'agent'));
  });

  it('resolveAgentHomeDir returns agents/<id>/', () => {
    expect(resolveAgentHomeDir('main')).toBe(join(STATE_DIR, 'agents', 'main'));
    expect(resolveAgentHomeDir('helper')).toBe(join(STATE_DIR, 'agents', 'helper'));
  });

  it('resolveXopcDatabasePath returns ~/.xopc/xopc.db', () => {
    expect(resolveXopcDatabasePath()).toBe(join(STATE_DIR, FILENAMES.XOPC_DB));
  });
});

describe('Layout alignment: workspace state and auth profiles', () => {
  it('#6: workspace state dir is <workspace>/.xopc/', () => {
    const wsDir = resolveAgentWorkspaceDir('main');
    expect(resolveWorkspaceStateDir('main')).toBe(join(wsDir, '.xopc'));
  });

  it('#6: workspace state path is <workspace>/.xopc/workspace.json', () => {
    const wsDir = resolveAgentWorkspaceDir('main');
    expect(resolveWorkspaceStatePath('main')).toBe(join(wsDir, '.xopc', FILENAMES.WORKSPACE_STATE));
  });

  it('#7: auth profiles at agents/<id>/agent/auth-profiles.json (no credentials/ subdir)', () => {
    const expected = join(STATE_DIR, 'agents', 'main', 'agent', 'auth-profiles.json');
    expect(resolveAgentAuthProfilesPath('main')).toBe(expected);
    // Verify no "credentials" in path
    expect(resolveAgentAuthProfilesPath('main')).not.toContain('credentials');
  });

  it('#7: non-default agent auth profiles path', () => {
    const expected = join(STATE_DIR, 'agents', 'helper', 'agent', 'auth-profiles.json');
    expect(resolveAgentAuthProfilesPath('helper')).toBe(expected);
  });
});

describe('Layout alignment: Agent ID resolution', () => {
  it('resolveDefaultAgentId returns "main" with empty config', () => {
    expect(resolveDefaultAgentId()).toBe('main');
  });

  it('resolveDefaultAgentId returns the catalog default', () => {
    catalog.setDefault('helper', catalog.getSettings().revision);
    expect(resolveDefaultAgentId()).toBe('helper');
  });
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BUILTIN_STARTER_AGENT_IDS } from '../../agent-catalog/id.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { resolveEffectiveAgentConfig } from '../../agent-config/index.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { resolveAgentProfileDir } from '../agent-scope.js';
import { ensureStarterAgentsInitialized, STARTER_AGENTS } from '../starter-agents.js';
import { STARTER_AVATAR_ROLES } from '../starter-avatar.js';

it('provides artwork and read-only baseline ids for every seeded role', () => {
  expect(new Set(STARTER_AVATAR_ROLES)).toEqual(new Set(STARTER_AGENTS.map(agent => agent.id)));
  expect(new Set(BUILTIN_STARTER_AGENT_IDS)).toEqual(new Set(STARTER_AGENTS.map(agent => agent.id)));
});

describe('starter Agent defaults', () => {
  let stateDir: string;
  let previousStateDir: string | undefined;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-starter-agent-'));
    previousStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = stateDir;
    closeXopcDatabase();
    openXopcDatabase({ path: ':memory:' });
    new AgentCatalogRepository().ensureInitialized();
  });

  afterEach(() => {
    closeXopcDatabase();
    if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = previousStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('seeds only core starter agents (main and coder) with shared tool and Skill defaults', () => {
    expect(ensureStarterAgentsInitialized().changed).toBe(true);
    const catalog = new AgentCatalogRepository();
    expect(catalog.getSettings().defaultAgentId).toBe('main');
    expect(catalog.snapshot().agents.map(agent => agent.id).sort()).toEqual(['coder', 'main']);
    expect(catalog.get('coder')).toMatchObject({
      enabled: true,
      provisioningState: 'ready',
      profile: { name: 'Coder' },
      specialistProfile: {
        domains: ['software', 'code', 'engineering'],
      },
    });
    const snapshot = catalog.snapshot();
    for (const agent of snapshot.agents) {
      expect(agent.toolAllowlist).toBeUndefined();
      expect(agent.tools).toBeUndefined();
      expect(agent.skills).toBeUndefined();
      expect(resolveEffectiveAgentConfig({ defaults: snapshot.defaults, agent }).config.skills)
        .toEqual({ mode: 'all-enabled', exclude: [] });
    }
    expect(catalog.get('conductor')).toBeNull();
    expect(catalog.get('researcher')).toBeNull();
    expect(catalog.get('writer')).toBeNull();
    expect(catalog.get('data-analyst')).toBeNull();
    expect(catalog.get('creative')).toBeNull();
    expect(readFileSync(join(resolveAgentProfileDir('main'), 'SOUL.md'), 'utf8'))
      .toContain('Assistant');
    expect(ensureStarterAgentsInitialized().changed).toBe(false);
  });

  it('preserves existing custom profile files and manual restrictions', () => {
    const catalog = new AgentCatalogRepository();
    catalog.create({
      id: 'coder',
      profile: { name: 'My Coder', instructions: 'Follow strict lint rules.' },
      toolAllowlist: ['read_file'],
      tools: { exec_command: { mode: 'deny' } },
      skills: { mode: 'replace', include: ['project-review'] },
    }, { ready: true });
    ensureStarterAgentsInitialized();
    const soulPath = join(resolveAgentProfileDir('coder'), 'SOUL.md');
    writeFileSync(soulPath, 'Custom SOUL');
    ensureStarterAgentsInitialized();
    expect(catalog.get('coder')).toMatchObject({
      profile: { name: 'My Coder', instructions: 'Follow strict lint rules.' },
      toolAllowlist: ['read_file'],
      tools: { exec_command: { mode: 'deny' } },
      skills: { mode: 'replace', include: ['project-review'] },
    });
    expect(readFileSync(soulPath, 'utf8')).toBe('Custom SOUL');
  });
});

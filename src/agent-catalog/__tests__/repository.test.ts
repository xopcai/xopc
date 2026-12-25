import { beforeEach, describe, expect, it } from 'vitest';

import { closeXopcDatabase, getSqliteDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { AgentCatalogRepository } from '../repository.js';

describe('AgentCatalogRepository', () => {
  beforeEach(() => {
    closeXopcDatabase();
    openXopcDatabase({ path: ':memory:' });
  });

  it('initializes a pending main Agent and catalog defaults', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();

    expect(repository.getSettings().defaultAgentId).toBe('main');
    expect(repository.getSettings().defaults.skills).toEqual({ mode: 'all-enabled', exclude: [] });
    expect(repository.list()).toMatchObject([
      { id: 'main', enabled: true, provisioningState: 'pending', revision: 1 },
    ]);
    expect(repository.snapshot().agents).toEqual([]);
    expect(repository.listPendingProvisioningAgentIds()).toEqual(['main']);
  });

  it('discards retired persisted Workflow policies before parsing existing Agents', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.create({ id: 'coder', enabled: true, profile: { name: 'Coder' },
      tools: { exec_command: { mode: 'ask' } } }, { ready: true });
    const before = repository.getSettings();
    const coder = repository.get('coder');
    const db = getSqliteDatabase();
    db.prepare(`UPDATE agent_catalog_settings SET defaults_json = json_set(defaults_json, '$.workflows', json(?))`)
      .run('{"enabled":true}');
    db.prepare(`UPDATE agents SET overrides_json = json_set(overrides_json, '$.workflows', json(?)) WHERE id = 'coder'`)
      .run('{"allowlist":["retired-flow"]}');
    expect(() => repository.getSettings()).toThrow();
    expect(() => repository.get('coder')).toThrow();

    repository.ensureInitialized();
    expect(repository.getSettings()).toEqual(before);
    expect(repository.get('coder')).toEqual(coder);
    expect(db.prepare(`SELECT json_type(defaults_json, '$.workflows') AS retired FROM agent_catalog_settings`).get())
      .toEqual({ retired: null });
    expect(db.prepare(`SELECT json_type(overrides_json, '$.workflows') AS retired FROM agents WHERE id = 'coder'`).get())
      .toEqual({ retired: null });
    repository.ensureInitialized();
    expect(repository.getSettings()).toEqual(before);
  });

  it('discards retired persisted assistant-voice profile fields before parsing existing Agents', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.create({
      id: 'coder',
      enabled: true,
      profile: {
        name: 'Coder',
        voiceCallPreferences: { naturalModel: 'alibaba/qwen-omni', higgsVoice: 'chloe' },
      },
    }, { ready: true });
    const expected = repository.get('coder');
    const db = getSqliteDatabase();
    db.prepare(`UPDATE agents SET profile_json = json_set(
      profile_json,
      '$.voicePreference', json(?),
      '$.voiceCallPreferences.openingGreetingEnabled', json('true'),
      '$.voiceCallPreferences.enginePreference', 'assistant',
      '$.voiceCallPreferences.defaultMode', 'assistant'
    ) WHERE id = 'coder'`)
      .run('{"provider":"alibaba","model":"qwen-tts","voice":"longxiaochun"}');
    expect(() => repository.get('coder')).toThrow();

    repository.ensureInitialized();
    expect(repository.get('coder')).toEqual(expected);
    expect(db.prepare(`SELECT
      json_type(profile_json, '$.voicePreference') AS voicePreference,
      json_type(profile_json, '$.voiceCallPreferences.openingGreetingEnabled') AS openingGreetingEnabled,
      json_type(profile_json, '$.voiceCallPreferences.enginePreference') AS enginePreference,
      json_type(profile_json, '$.voiceCallPreferences.defaultMode') AS defaultMode
      FROM agents WHERE id = 'coder'`).get()).toEqual({
      voicePreference: null,
      openingGreetingEnabled: null,
      enginePreference: null,
      defaultMode: null,
    });
  });

  it('creates ready Agents and returns a validated snapshot', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.create({
      id: 'coder',
      enabled: true,
      workspace: '/tmp/coder',
      profile: { name: 'Coder' },
      tools: { exec_command: { mode: 'ask' } },
    }, { ready: true });

    const snapshot = repository.snapshot();
    expect(snapshot.agents).toContainEqual(expect.objectContaining({
      id: 'coder',
      workspace: '/tmp/coder',
      profile: { name: 'Coder' },
    }));
    expect(snapshot.revision).toBeGreaterThan(1);
  });

  it('makes provisioned Agents selectable and protects the default Agent', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.markProvisioned('main');

    expect(repository.snapshot().agents).toContainEqual(expect.objectContaining({ id: 'main' }));
    const main = repository.get('main')!;
    expect(() => repository.update('main', main.revision, { id: 'main', enabled: false }))
      .toThrow('cannot be disabled');
  });

  it('enforces Agent and catalog revisions', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    const coder = repository.create({ id: 'coder', enabled: true, profile: { name: 'Coder' } }, { ready: true });
    const updated = repository.update('coder', coder.revision, {
      id: 'coder', enabled: true, profile: { name: 'Code Reviewer' },
    });

    expect(updated.revision).toBe(coder.revision + 1);
    expect(() => repository.update('coder', coder.revision, {
      id: 'coder', enabled: true, profile: { name: 'Stale' },
    })).toThrow('revision conflict');
    expect(() => repository.setDefault('coder', 99)).toThrow('catalog revision conflict');
    expect(repository.setDefault('coder', repository.getSettings().revision).defaultAgentId).toBe('coder');
  });

  it('stores ordered bindings and surface defaults', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.create({ id: 'coder', enabled: true, profile: { name: 'Coder' } }, { ready: true });
    repository.replaceBindings([
      { id: 'binding-1', agentId: 'coder', priority: 100, enabled: true, match: { channel: 'telegram' } },
    ]);
    repository.setSurfaceDefault('tui', 'coder');

    expect(repository.snapshot()).toMatchObject({
      bindings: [{ id: 'binding-1', agentId: 'coder', match: { channel: 'telegram' } }],
      surfaceDefaults: { tui: 'coder' },
    });
  });

  it('keeps purge intent recoverable until on-disk cleanup completes', () => {
    const repository = new AgentCatalogRepository();
    repository.ensureInitialized();
    repository.create({ id: 'coder', enabled: true, profile: { name: 'Coder' } }, { ready: true });

    const result = repository.delete('coder', { purge: true });

    expect(result.agent).toMatchObject({ id: 'coder', enabled: false, provisioningState: 'pending' });
    expect(repository.get('coder')).toBeNull();
    expect(repository.get('coder', { includeDeleted: true })).toMatchObject({ id: 'coder' });
    expect(repository.listPendingPurgeAgentIds()).toEqual(['coder']);

    repository.markPurged('coder');
    expect(repository.get('coder', { includeDeleted: true })).toBeNull();
    expect(repository.listPendingPurgeAgentIds()).toEqual([]);
  });
});

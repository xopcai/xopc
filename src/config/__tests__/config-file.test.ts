import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../infra/write-file-atomic.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../infra/write-file-atomic.js')>();
  return { ...original, writeTextAtomicSync: vi.fn(original.writeTextAtomicSync) };
});

import { writeTextAtomicSync } from '../../infra/write-file-atomic.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import { readConfigFileSnapshot } from '../config-file.js';
import { loadConfig } from '../loader.js';
import { ConfigSchema } from '../schema.js';

const directories: string[] = [];
const settings = {
  gateway: { port: 18791, auth: { mode: 'token', token: 'upgrade-test-token' } },
  mcp: { servers: { example: { command: 'example-server' } } },
};

function configFile(value: unknown): string {
  const directory = mkdtempSync(join(tmpdir(), 'xopc-config-upgrade-'));
  directories.push(directory);
  const path = join(directory, 'xopc.json');
  writeFileSync(path, `${JSON.stringify(value)}\n`);
  return path;
}

beforeEach(() => {
  closeXopcDatabase();
  openXopcDatabase({ path: ':memory:' });
  new AgentCatalogRepository().ensureInitialized();
});

afterEach(() => {
  closeXopcDatabase();
  vi.clearAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('existing configuration after Workflow removal', () => {
  it.each([{}, { enabled: true, allowlist: ['old-flow'] }, null])(
    'loads and removes retired Workflow settings without changing current values (%j)', (workflows) => {
      const path = configFile({ ...settings, workflows });
      const config = loadConfig(path);
      expect(config.gateway.auth?.token).toBe(settings.gateway.auth.token);
      expect(config.gateway.port).toBe(settings.gateway.port);
      expect(config.mcp?.servers?.example.command).toBe('example-server');
      expect(config).not.toHaveProperty('workflows');
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(settings);
      loadConfig(path);
      expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps new config writes strict and does not hide unknown keys', () => {
    expect(ConfigSchema.safeParse({ ...settings, workflows: {} }).success).toBe(false);
    const path = configFile({ ...settings, workflows: {}, unknownSetting: true });
    const original = readFileSync(path, 'utf8');
    expect(() => readConfigFileSnapshot(path)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });

  it('does not modify a config that fails current channel validation', () => {
    const path = configFile({ ...settings, workflows: {}, channels: { missing: { enabled: true } } });
    const original = readFileSync(path, 'utf8');
    expect(() => loadConfig(path)).toThrow('Channel configuration failed validation');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });

  it('does not overwrite an edit made after the file was read', () => {
    const path = configFile({ ...settings, workflows: {} });
    const snapshot = readConfigFileSnapshot(path);
    const edited = `${JSON.stringify({ ...settings, gateway: { ...settings.gateway, port: 18888 } })}\n`;
    writeFileSync(path, edited);
    snapshot.persistUpgrade();
    expect(readFileSync(path, 'utf8')).toBe(edited);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });

  it('can start with valid settings when disk cleanup is unavailable', () => {
    const path = configFile({ ...settings, workflows: {} });
    const original = readFileSync(path, 'utf8');
    vi.mocked(writeTextAtomicSync).mockImplementationOnce(() => { throw new Error('read-only test file'); });
    expect(loadConfig(path)).not.toHaveProperty('workflows');
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
});

describe('existing configuration after assistant settings were renamed', () => {
  it('migrates the saved values and only writes the upgrade once', () => {
    const idle = { enabled: false, idleMs: 45_000, model: 'openai/gpt-4o-mini' };
    const path = configFile({
      ...settings,
      experimental: { workDiscoveryOnboarding: false, personalAgentMessageReactions: false },
      userContext: { contextPlanning: { maxKnowledge: 4, compaction: { reserveTokens: 4096, personalIdle: idle } } },
    });

    const config = loadConfig(path);
    expect(config.userContext.contextPlanning.compaction.assistantIdle).toMatchObject(idle);
    expect(config.experimental.assistantMessageReactions).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      experimental: { assistantMessageReactions: false },
      userContext: { contextPlanning: { maxKnowledge: 4, compaction: { reserveTokens: 4096, assistantIdle: idle } } },
    });
    expect(loadConfig(path)).toEqual(config);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('preserves the current values when both keys exist', () => {
    const assistantIdle = { enabled: true, idleMs: 30_000 };
    const path = configFile({
      ...settings,
      experimental: { assistantMessageReactions: false, personalAgentMessageReactions: true },
      userContext: { contextPlanning: { compaction: { assistantIdle, personalIdle: { enabled: false, model: 'old' } } } },
    });

    const config = loadConfig(path);
    expect(config.userContext.contextPlanning.compaction.assistantIdle).toMatchObject(assistantIdle);
    expect(config.userContext.contextPlanning.compaction.assistantIdle.model).toBeUndefined();
    expect(config.experimental.assistantMessageReactions).toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      experimental: { assistantMessageReactions: false },
      userContext: { contextPlanning: { compaction: { assistantIdle } } },
    });
  });

  it.each([{ idleMs: 1 }, { unknownIdleKey: true }, null])(
    'leaves the saved config intact when the migrated value is invalid (%j)', (personalIdle) => {
      const path = configFile({ ...settings, userContext: { contextPlanning: { compaction: { personalIdle } } } });
      const original = readFileSync(path, 'utf8');
      expect(() => loadConfig(path)).toThrow('assistantIdle');
      expect(readFileSync(path, 'utf8')).toBe(original);
      expect(writeTextAtomicSync).not.toHaveBeenCalled();
    },
  );
});

describe('existing configuration after assistant realtime voice removal', () => {
  it('loads and removes retired voice.realtime fields without changing current voice values', () => {
    const path = configFile({
      ...settings,
      voice: {
        languageMode: 'manual',
        language: 'zh',
        realtime: {
          enabled: true,
          defaultEngine: 'auto',
          bargeIn: false,
          assistant: { model: 'openai/gpt-4o', historyTokens: 4000, thinkingLevel: 'low' },
          stt: { provider: 'alibaba', model: 'qwen-audio-3.1-asr-flash-streaming' },
          tts: { provider: 'alibaba', model: 'qwen-tts', voice: 'longxiaochun' },
        },
      },
    });

    const config = loadConfig(path);
    expect(config.voice?.languageMode).toBe('manual');
    expect(config.voice?.language).toBe('zh');
    expect(config.voice?.realtime.enabled).toBe(true);
    expect(config.voice?.realtime.bargeIn).toBe(false);
    expect(config.voice?.realtime.stt).toEqual({
      provider: 'alibaba',
      model: 'qwen-audio-3.1-asr-flash-streaming',
    });
    expect(config.voice?.realtime).not.toHaveProperty('defaultEngine');
    expect(config.voice?.realtime).not.toHaveProperty('assistant');
    expect(config.voice?.realtime).not.toHaveProperty('tts');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      voice: {
        languageMode: 'manual',
        language: 'zh',
        realtime: {
          enabled: true,
          bargeIn: false,
          stt: { provider: 'alibaba', model: 'qwen-audio-3.1-asr-flash-streaming' },
        },
      },
    });
    loadConfig(path);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('keeps strict validation for unknown keys alongside retired voice.realtime fields', () => {
    const path = configFile({
      ...settings,
      voice: {
        realtime: {
          defaultEngine: 'agent',
          assistant: { thinkingLevel: 'off' },
          tts: { provider: 'alibaba' },
          unknownVoiceKey: true,
        },
      },
    });
    const original = readFileSync(path, 'utf8');
    expect(() => readConfigFileSnapshot(path)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });
});

describe('existing configuration after Workbench removal', () => {
  it('loads and removes retired userContext.homeIntelligence without changing other userContext values', () => {
    const path = configFile({
      ...settings,
      userContext: {
        homeIntelligence: { enabled: true, refreshOnContextChange: false },
        contextPlanning: { maxKnowledge: 6 },
      },
    });

    const config = loadConfig(path);
    expect(config.userContext.contextPlanning.maxKnowledge).toBe(6);
    expect(config.userContext).not.toHaveProperty('homeIntelligence');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      userContext: { contextPlanning: { maxKnowledge: 6 } },
    });
    loadConfig(path);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('upgrades userContext containing only homeIntelligence or combined with personalIdle rename', () => {
    const onlyHome = configFile({
      ...settings,
      userContext: { homeIntelligence: null },
    });
    expect(loadConfig(onlyHome).userContext).not.toHaveProperty('homeIntelligence');
    expect(JSON.parse(readFileSync(onlyHome, 'utf8'))).toEqual({
      ...settings,
      userContext: {},
    });

    const combined = configFile({
      ...settings,
      userContext: {
        homeIntelligence: { enabled: true },
        contextPlanning: { compaction: { personalIdle: { enabled: false, idleMs: 45_000 } } },
      },
    });
    const loaded = loadConfig(combined);
    expect(loaded.userContext).not.toHaveProperty('homeIntelligence');
    expect(loaded.userContext.contextPlanning.compaction.assistantIdle).toMatchObject({
      enabled: false,
      idleMs: 45_000,
    });
  });

  it('keeps strict validation for unknown userContext keys alongside retired homeIntelligence', () => {
    expect(ConfigSchema.safeParse({ ...settings, userContext: { homeIntelligence: { enabled: true } } }).success).toBe(false);
    const path = configFile({
      ...settings,
      userContext: { homeIntelligence: { enabled: true }, unknownUserContextKey: true },
    });
    const original = readFileSync(path, 'utf8');
    expect(() => readConfigFileSnapshot(path)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });

  it('strips retired experimental.workDiscoveryOnboarding while keeping strict validation for unknown experimental keys', () => {
    const path = configFile({
      ...settings,
      experimental: { workDiscoveryOnboarding: true, personalAgentMessageReactions: false },
    });
    const config = loadConfig(path);
    expect(config.experimental).toEqual({ assistantMessageReactions: false });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      experimental: { assistantMessageReactions: false },
    });

    const invalidPath = configFile({
      ...settings,
      experimental: { workDiscoveryOnboarding: true, unknownExpFlag: true },
    });
    expect(() => readConfigFileSnapshot(invalidPath)).toThrow();
  });
});

describe('existing configuration after retired browser settings removal', () => {
  it('loads and removes retired browser fields without changing current browser values', () => {
    const path = configFile({
      ...settings,
      browser: {
        enabled: true,
        driver: { kind: 'extension' },
        visualGrounder: { model: 'auto', coordinateSpace: 'auto' },
        subagent: {
          model: 'google/gemini-2.5-flash',
          thinkingOverlay: false,
          preferBatchScript: true,
        },
        limits: {
          actionTimeoutMs: 45_000,
          sessionTimeoutMs: 600_000,
          maxSequenceLength: 10,
        },
      },
    });

    const config = loadConfig(path);
    expect(config.browser.enabled).toBe(true);
    expect(config.browser.driver).toEqual({ kind: 'extension' });
    expect(config.browser.subagent).toEqual({
      model: 'google/gemini-2.5-flash',
      thinkingOverlay: false,
    });
    expect(config.browser.limits).toEqual({
      actionTimeoutMs: 45_000,
      sessionTimeoutMs: 600_000,
    });
    expect(config.browser).not.toHaveProperty('visualGrounder');
    expect(config.browser.subagent).not.toHaveProperty('preferBatchScript');
    expect(config.browser.limits).not.toHaveProperty('maxSequenceLength');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      browser: {
        enabled: true,
        driver: { kind: 'extension' },
        subagent: {
          model: 'google/gemini-2.5-flash',
          thinkingOverlay: false,
        },
        limits: {
          actionTimeoutMs: 45_000,
          sessionTimeoutMs: 600_000,
        },
      },
    });
    loadConfig(path);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('resets retired remote browser driver to the default local driver and persists once', () => {
    const path = configFile({
      ...settings,
      browser: {
        enabled: true,
        driver: { kind: 'remote', provider: 'browserbase', apiKey: 'bb_key', projectId: 'proj_1' },
      },
    });

    const config = loadConfig(path);
    expect(config.browser.enabled).toBe(true);
    expect(config.browser.driver).toEqual({
      kind: 'managed_chrome',
      windowMode: 'headed',
      startMinimized: true,
      channel: 'auto',
    });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      browser: { enabled: true },
    });
    loadConfig(path);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('keeps strict validation for unknown browser keys alongside retired browser fields', () => {
    expect(ConfigSchema.safeParse({ ...settings, browser: { driver: { kind: 'remote', provider: 'browserbase' } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...settings, browser: { visualGrounder: { model: 'auto' } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...settings, browser: { subagent: { preferBatchScript: true } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...settings, browser: { limits: { maxSequenceLength: 10 } } }).success).toBe(false);

    const path = configFile({
      ...settings,
      browser: {
        driver: { kind: 'remote', provider: 'browserbase' },
        visualGrounder: { model: 'auto' },
        subagent: { preferBatchScript: true },
        limits: { maxSequenceLength: 10 },
        unknownBrowserKey: true,
      },
    });
    const original = readFileSync(path, 'utf8');
    expect(() => readConfigFileSnapshot(path)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });
});

describe('existing configuration after retired MCP settings removal', () => {
  it('loads and removes retired mcp.sessionIdleTtlMs without changing current MCP servers', () => {
    const path = configFile({
      ...settings,
      mcp: {
        ...settings.mcp,
        sessionIdleTtlMs: 300_000,
      },
    });

    const config = loadConfig(path);
    expect(config.mcp?.servers?.example.command).toBe('example-server');
    expect(config.mcp).not.toHaveProperty('sessionIdleTtlMs');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(settings);
    loadConfig(path);
    expect(writeTextAtomicSync).toHaveBeenCalledTimes(1);
  });

  it('keeps strict validation for unknown mcp keys alongside retired sessionIdleTtlMs', () => {
    expect(ConfigSchema.safeParse({ ...settings, mcp: { ...settings.mcp, sessionIdleTtlMs: 300_000 } }).success).toBe(false);
    const path = configFile({
      ...settings,
      mcp: { ...settings.mcp, sessionIdleTtlMs: 300_000, unknownMcpKey: true },
    });
    const original = readFileSync(path, 'utf8');
    expect(() => readConfigFileSnapshot(path)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(writeTextAtomicSync).not.toHaveBeenCalled();
  });
});

describe('existing configuration after retired assistant orchestration settings removal', () => {
  it('strips retired resultVoiceRelayEnabled and resultVoiceRelayTimeoutMs while preserving current orchestration values', () => {
    const path = configFile({
      ...settings,
      assistant: {
        orchestration: {
          resultVoiceRelayEnabled: false,
          resultVoiceRelayTimeoutMs: 4_000,
          engineeredOpeningEnabled: false,
        },
      },
    });

    const config = loadConfig(path);
    expect(config.assistant.orchestration.engineeredOpeningEnabled).toBe(false);
    expect(config.assistant.orchestration).not.toHaveProperty('resultVoiceRelayEnabled');
    expect(config.assistant.orchestration).not.toHaveProperty('resultVoiceRelayTimeoutMs');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ...settings,
      assistant: {
        orchestration: {
          engineeredOpeningEnabled: false,
        },
      },
    });
  });
});

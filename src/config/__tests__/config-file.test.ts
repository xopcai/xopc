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
    snapshot.discardRetiredFields();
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

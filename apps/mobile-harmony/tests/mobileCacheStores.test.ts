import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureValues = vi.hoisted(() => new Map<string, string>());
const prefValues = vi.hoisted(() => new Map<string, string>());
const prefFlush = vi.hoisted(() => vi.fn(async (): Promise<void> => {}));

vi.mock('@kit.AbilityKit', () => ({
  ConfigurationConstant: { ColorMode: { COLOR_MODE_DARK: 0, COLOR_MODE_LIGHT: 1, COLOR_MODE_NOT_SET: -1 } },
}));
vi.mock('@kit.LocalizationKit', () => ({
  i18n: { System: { getSystemLanguage: () => 'en-US' } },
  resourceManager: { ColorMode: { DARK: 0, LIGHT: 1 } },
}));
vi.mock('@kit.ArkUI', () => ({
  RectShape: class {},
}));
vi.mock('@kit.ArkData', () => ({
  preferences: {
    getPreferences: async () => ({
      get: async (key: string, fallback: string) => prefValues.get(key) ?? fallback,
      getSync: (key: string, fallback: string) => prefValues.get(key) ?? fallback,
      put: async (key: string, value: string) => { prefValues.set(key, value); },
      putSync: (key: string, value: string) => { prefValues.set(key, value); },
      delete: async (key: string) => { prefValues.delete(key); },
      getAll: async () => Object.fromEntries(prefValues.entries()),
      flush: prefFlush,
    }),
  },
}));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  utf8: (text: string) => new TextEncoder().encode(text),
  XopcSecureStore: class {
    async read(key: string) { return secureValues.get(key); }
    async write(key: string, text: string) { secureValues.set(key, text); }
    async remove(key: string) { secureValues.delete(key); }
  },
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    currentProfile: () => ({ gatewayId: 'gw-1', deviceId: 'dev-1' }),
    request: vi.fn(),
  },
}));

vi.hoisted(() => {
  Object.assign(globalThis, {
    $r: (name: string) => name,
    ObservedV2: (value: unknown) => value,
    Trace: () => undefined,
    ThemeColorMode: { DARK: 0, LIGHT: 1, SYSTEM: 2 },
  });
});

import { XopcChatHistoryCache } from '../entry/src/main/ets/service/chatHistoryCache.ets';
import { XopcChatSessionCache } from '../entry/src/main/ets/service/chatSessionCache.ets';
import { XopcChatModelCache } from '../entry/src/main/ets/service/chatModelCache.ets';
import { clearAllListSnapshots, hasAnyListSnapshots, XopcListSnapshots } from '../entry/src/main/ets/service/listSnapshots.ets';
import { XopcSettings } from '../entry/src/main/ets/service/settings.ets';

describe('HarmonyOS underlying cache store clearAll & stats APIs', () => {
  beforeEach(() => {
    secureValues.clear();
    prefValues.clear();
    prefFlush.mockClear();
  });

  it('reports empty vs non-empty stats and clears RDB + AssetStore history cache via clearAll()', async () => {
    const heads = new Map<string, { payload: string; sizeBytes: number }>();
    const pages = new Map<string, { payload: string; sizeBytes: number }>();
    const dbClearAll = vi.fn(async () => {
      heads.clear();
      pages.clear();
    });
    const db = {
      async readHead(g: string, c: string) { return heads.get(`${g}:${c}`)?.payload; },
      async writeHead(g: string, c: string, payload: string, sizeBytes: number) {
        heads.set(`${g}:${c}`, { payload, sizeBytes });
      },
      async deleteHead(g: string, c?: string) {
        for (const k of [...heads.keys()]) if (c ? k === `${g}:${c}` : k.startsWith(`${g}:`)) heads.delete(k);
      },
      async listHeadMeta() {
        return [...heads.entries()].map(([k, v]) => {
          const [gatewayId, conversationId] = k.split(':');
          return { gatewayId, conversationId, sizeBytes: v.sizeBytes };
        });
      },
      async readPage() { return undefined; },
      async writePage() {},
      async deletePage() {},
      async listPageMeta() { return []; },
      async rowCount() { return heads.size + pages.size; },
      clearAll: dbClearAll,
    };

    const cache = new XopcChatHistoryCache(undefined, db);
    expect(await cache.stats()).toEqual({ isEmpty: true, estimatedPayloadBytes: 0 });

    const sample = {
      session: { key: 'c1', transcriptId: 't1', messages: [{ id: 'm1', role: 'user', content: 'hello' }] },
      pagination: { hasMore: false },
    };
    await cache.write('gw1', 'c1', sample);
    secureValues.set('chat-history-heads.compact.v1', 'stale-fallback');
    secureValues.set('chat-history-pages.compact.v1', 'stale-pages');
    secureValues.set('gateway-catalog', 'protected-gateway');

    const nonEmpty = await cache.stats();
    expect(nonEmpty.isEmpty).toBe(false);
    expect(nonEmpty.estimatedPayloadBytes).toBeGreaterThan(0);

    await cache.clearAll();
    expect(dbClearAll).toHaveBeenCalledOnce();
    expect(await cache.stats()).toEqual({ isEmpty: true, estimatedPayloadBytes: 0 });
    expect(secureValues.has('chat-history-heads.compact.v1')).toBe(false);
    expect(secureValues.has('chat-history-pages.compact.v1')).toBe(false);
    expect(secureValues.get('gateway-catalog')).toBe('protected-gateway');
  });

  it('clears chatSessionCache and chatModelCache keys + hot memory without touching auth keys', async () => {
    secureValues.set('device-key', 'secret-device-key');
    const sessionCache = new XopcChatSessionCache();
    await sessionCache.write('gw1', 'dev1', {
      items: [{ key: 'c1', updatedAt: '2026-12-13T00:00:00Z', messageCount: 2, title: 'Chat' }],
      total: 1,
      hasMore: false,
    });
    expect(sessionCache.hasMemoryEntries()).toBe(true);
    expect(secureValues.has('chat-session-lists.v1')).toBe(true);

    const modelCache = new XopcChatModelCache();
    await modelCache.saveCatalog('gw1', 'dev1', 'main', 'gpt-5', [{ id: 'gpt-5', name: 'GPT-5' } as never]);
    expect(modelCache.hasMemoryEntries()).toBe(true);
    expect(secureValues.has('chat-model-cache.v1')).toBe(true);

    await sessionCache.clearAll();
    await modelCache.clearAll();

    expect(sessionCache.hasMemoryEntries()).toBe(false);
    expect(secureValues.has('chat-session-lists.v1')).toBe(false);
    expect(modelCache.hasMemoryEntries()).toBe(false);
    expect(secureValues.has('chat-model-cache.v1')).toBe(false);
    expect(secureValues.get('device-key')).toBe('secret-device-key');
  });

  it('invalidates all XopcListSnapshots instances globally via clearAllListSnapshots()', () => {
    const first = new XopcListSnapshots<string>();
    const second = new XopcListSnapshots<number>();
    first.write('scope-1', 'notes', 'cached-note', Date.now());
    second.write('scope-1', 'tasks', 42, Date.now());
    expect(hasAnyListSnapshots()).toBe(true);
    expect(first.read('scope-1', 'notes')).toBe('cached-note');
    expect(second.read('scope-1', 'tasks')).toBe(42);

    clearAllListSnapshots();

    expect(hasAnyListSnapshots()).toBe(false);
    expect(first.read('scope-1', 'notes')).toBeUndefined();
    expect(second.read('scope-1', 'tasks')).toBeUndefined();
  });

  it('removes only chat.starters.cache.* preferences and protects dismissed/navigation/preferences/sidechat keys', async () => {
    prefValues.set('preferences', JSON.stringify({ language: 'zh-CN', theme: 'dark' }));
    prefValues.set('navigation.more.card-order', 'a,b,c');
    prefValues.set('sidechat.client.gw1', 'client-123');
    prefValues.set('chat.starters.dismissed.gw1', '["card-1"]');
    prefValues.set('chat.starters.cache.gw1.en', '{"savedAt":123}');
    prefValues.set('chat.starters.cache.gw2.zh', '{"savedAt":456}');

    const settings = new XopcSettings();
    const fakeContext = {
      resourceManager: { getConfigurationSync: () => ({ colorMode: 1 }) },
      getApplicationContext: () => ({ setColorMode: () => {}, setLanguage: () => {} }),
    };
    await settings.restore(fakeContext as never);

    const removed = await settings.removePreferencesByPrefix('chat.starters.cache.');
    expect(removed).toBe(2);
    expect(prefFlush).toHaveBeenCalledOnce();
    expect(prefValues.has('chat.starters.cache.gw1.en')).toBe(false);
    expect(prefValues.has('chat.starters.cache.gw2.zh')).toBe(false);

    // Protected keys MUST remain untouched
    expect(prefValues.has('preferences')).toBe(true);
    expect(prefValues.get('navigation.more.card-order')).toBe('a,b,c');
    expect(prefValues.get('sidechat.client.gw1')).toBe('client-123');
    expect(prefValues.get('chat.starters.dismissed.gw1')).toBe('["card-1"]');

    // Defensive check: even passing a broader prefix must never remove protected keys
    expect(await settings.removePreferencesByPrefix('chat.starters.')).toBe(0);
    expect(prefValues.get('chat.starters.dismissed.gw1')).toBe('["card-1"]');
  });
});

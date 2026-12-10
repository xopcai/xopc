import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ values: new Map<string, string>(), write: vi.fn() }));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({ utf8: (text: string) => new TextEncoder().encode(text), XopcSecureStore: class {
  async read(key: string) { return mock.values.get(key); }
  async write(key: string, text: string) { mock.write(key, text); mock.values.set(key, text); }
} }));
import { XopcChatHistoryCache } from '../entry/src/main/ets/service/chatHistoryCache.ets';
const page = (key = 'c', content = 'saved') => ({ session: { key, transcriptId: 't', messages: [{ id: 'm', role: 'user', content }] }, pagination: { hasMore: false } });
describe('bounded secure history heads', () => {
  beforeEach(() => { mock.values.clear(); mock.write.mockClear(); });
  it('isolates Gateways and conversations and survives a cache instance restart', async () => {
    const cache = new XopcChatHistoryCache(); await cache.write('g1', 'c', page()); await cache.write('g2', 'c', page('c', 'other'));
    const restored = new XopcChatHistoryCache(); expect(await restored.read('g1', 'c')).toEqual(page());
    expect(await restored.read('g2', 'c')).toEqual(page('c', 'other')); expect(await restored.read('g1', 'missing')).toBeUndefined();
  });
  it('ignores malformed and mismatched snapshots', async () => {
    const cache = new XopcChatHistoryCache();
    for (const raw of ['bad-json', '{}', '[null]', '[{"gatewayId":"g","conversationId":"c","page":{}}]']) {
      mock.values.set('chat-history-heads.v1', raw); expect(await cache.read('g', 'c')).toBeUndefined();
    }
    await cache.write('g', 'c', page('wrong')); expect(mock.write).not.toHaveBeenCalled();
  });
  it('bounds UTF-8 storage and invalidates rather than truncate oversized messages', async () => {
    const cache = new XopcChatHistoryCache(); await cache.write('g', 'c', page());
    await cache.write('g', 'c', page('c', '中'.repeat(20000))); expect(await cache.read('g', 'c')).toBeUndefined();
    for (let i = 0; i < 12; i++) await cache.write('g', String(i), page(String(i), '中'.repeat(2500)));
    expect(await cache.read('g', '0')).toBeUndefined(); expect(await cache.read('g', '11')).toBeDefined();
    expect(new TextEncoder().encode(mock.values.get('chat-history-heads.v1')!).length).toBeLessThanOrEqual(48 * 1024);
  });
  it('serializes writes, snapshots inputs, and clears only the requested scope', async () => {
    const cache = new XopcChatHistoryCache(); const original = page();
    const writing = cache.write('g1', 'c', original); original.session.messages[0].content = 'changed'; await writing;
    expect((await cache.read('g1', 'c'))?.session.messages[0].content).toBe('saved');
    await Promise.all([cache.write('g1', 'd', page('d')), cache.write('g2', 'c', page())]);
    await cache.remove('g1', 'c'); expect(await cache.read('g1', 'c')).toBeUndefined(); expect(await cache.read('g1', 'd')).toBeDefined();
    await cache.remove('g1'); expect(await cache.read('g1', 'd')).toBeUndefined(); expect(await cache.read('g2', 'c')).toBeDefined();
  });
  it('does not rewrite an identical network head', async () => {
    const cache = new XopcChatHistoryCache(); await cache.write('g', 'c', page()); await cache.write('g', 'c', page());
    expect(mock.write).toHaveBeenCalledOnce();
  });
  it('persists immutable older pages by transcript and cursor', async () => {
    const cache = new XopcChatHistoryCache();
    await cache.writePage('g', 'c', 't', 'before-1', page());
    const restored = new XopcChatHistoryCache();
    expect(await restored.readPage('g', 'c', 't', 'before-1')).toEqual(page());
    expect(await restored.readPage('g', 'c', 'other', 'before-1')).toBeUndefined();
    expect(await restored.readPage('g', 'c', 't', 'before-2')).toBeUndefined();
  });
  it('bounds older pages and clears them with their conversation', async () => {
    const cache = new XopcChatHistoryCache();
    for (let i = 0; i < 24; i++) await cache.writePage('g', 'c', 't', 'before-' + i, page('c', String(i)));
    expect(await cache.readPage('g', 'c', 't', 'before-0')).toBeUndefined();
    expect(await cache.readPage('g', 'c', 't', 'before-23')).toBeDefined();
    await cache.remove('g', 'c');
    expect(await cache.readPage('g', 'c', 't', 'before-23')).toBeUndefined();
  });

  it('persists large multi-turn conversation heads and enforces LRU bounds when backed by SQLite', async () => {
    const heads = new Map<string, { payload: string; sizeBytes: number; updatedAt: number }>();
    const pages = new Map<string, { payload: string; sizeBytes: number; updatedAt: number }>();
    let clock = 100;
    const db = {
      async readHead(g: string, c: string) { return heads.get(`${g}\n${c}`)?.payload; },
      async writeHead(g: string, c: string, payload: string, sizeBytes: number) {
        heads.set(`${g}\n${c}`, { payload, sizeBytes, updatedAt: ++clock });
      },
      async deleteHead(g: string, c?: string) {
        for (const key of [...heads.keys()]) {
          if (c !== undefined ? key === `${g}\n${c}` : key.startsWith(`${g}\n`)) heads.delete(key);
        }
      },
      async listHeadMeta() {
        return [...heads.entries()]
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .map(([key, value]) => {
            const [gatewayId, conversationId] = key.split('\n');
            return { gatewayId, conversationId, sizeBytes: value.sizeBytes };
          });
      },
      async readPage(g: string, c: string, t: string, b: string) { return pages.get(`${g}\n${c}\n${t}\n${b}`)?.payload; },
      async writePage(g: string, c: string, t: string, b: string, payload: string, sizeBytes: number) {
        pages.set(`${g}\n${c}\n${t}\n${b}`, { payload, sizeBytes, updatedAt: ++clock });
      },
      async deletePage(g: string, c?: string, t?: string, b?: string) {
        for (const key of [...pages.keys()]) {
          const [kg, kc, kt, kb] = key.split('\n');
          if (kg === g && (c === undefined || kc === c) && (t === undefined || kt === t) && (b === undefined || kb === b)) {
            pages.delete(key);
          }
        }
      },
      async listPageMeta() {
        return [...pages.entries()]
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .map(([key, value]) => {
            const [gatewayId, conversationId, transcriptId, before] = key.split('\n');
            return { gatewayId, conversationId, transcriptId, before, sizeBytes: value.sizeBytes };
          });
      },
    };
    const cache = new XopcChatHistoryCache(undefined, db);
    const large = page('big-chat', 'a'.repeat(200_000));
    await cache.write('g1', 'big-chat', large);
    expect(await cache.read('g1', 'big-chat')).toEqual(large);
    // Still rejects > 2 MB single head and removes stale row.
    await cache.write('g1', 'big-chat', page('big-chat', 'a'.repeat(2_200_000)));
    expect(await cache.read('g1', 'big-chat')).toBeUndefined();
    // Evicts oldest conversation beyond 50 heads.
    for (let i = 0; i < 52; i++) await cache.write('g1', `c-${i}`, page(`c-${i}`, `msg-${i}`));
    expect(await cache.read('g1', 'c-0')).toBeUndefined();
    expect(await cache.read('g1', 'c-1')).toBeUndefined();
    expect(await cache.read('g1', 'c-51')).toBeDefined();
  });
});

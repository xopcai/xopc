import { XopcHistory } from '../model/chat';
import { historyRows } from '../common/chatProtocol';
import { XopcSecureStore, utf8 } from './secureStore';

interface XopcCachedHistoryHead { gatewayId: string; conversationId: string; page: XopcHistory; }
interface XopcCachedHistoryPage {
  gatewayId: string;
  conversationId: string;
  transcriptId: string;
  before: string;
  page: XopcHistory;
}
export interface XopcHistoryCacheRowMeta {
  gatewayId: string;
  conversationId: string;
  transcriptId?: string;
  before?: string;
  sizeBytes: number;
}
export interface XopcChatHistoryDatabase {
  readHead(gatewayId: string, conversationId: string): Promise<string | undefined>;
  writeHead(gatewayId: string, conversationId: string, payload: string, sizeBytes: number, updatedAt: number): Promise<void>;
  deleteHead(gatewayId: string, conversationId?: string): Promise<void>;
  listHeadMeta(): Promise<XopcHistoryCacheRowMeta[]>;
  readPage(gatewayId: string, conversationId: string, transcriptId: string, before: string): Promise<string | undefined>;
  writePage(gatewayId: string, conversationId: string, transcriptId: string, before: string, payload: string, sizeBytes: number, updatedAt: number): Promise<void>;
  deletePage(gatewayId: string, conversationId?: string, transcriptId?: string, before?: string): Promise<void>;
  listPageMeta(): Promise<XopcHistoryCacheRowMeta[]>;
}

const CACHE_KEY: string = 'chat-history-heads.compact.v1';
const CACHE_LIMIT: number = 48 * 1024;
const PAGE_CACHE_KEY: string = 'chat-history-pages.compact.v1';
const PAGE_CACHE_LIMIT: number = 120 * 1024;
const PAGE_LIMIT: number = 20;

// Encrypted RDB limits when running on HarmonyOS devices (supports full multi-turn histories).
const RDB_HEAD_MAX_BYTES: number = 2 * 1024 * 1024;
const RDB_HEAD_TOTAL_BYTES: number = 32 * 1024 * 1024;
const RDB_HEAD_MAX_COUNT: number = 50;
const RDB_PAGE_MAX_BYTES: number = 2 * 1024 * 1024;
const RDB_PAGE_TOTAL_BYTES: number = 32 * 1024 * 1024;
const RDB_PAGE_MAX_COUNT: number = 60;

export class XopcChatHistoryCache {
  private store: XopcSecureStore;
  private database?: XopcChatHistoryDatabase;
  private pending: Promise<void> = Promise.resolve();
  private generation: number = 0;
  revision(): number { return this.generation; }
  constructor(store: XopcSecureStore = new XopcSecureStore(), database?: XopcChatHistoryDatabase) {
    this.store = store;
    this.database = database;
  }

  attachDatabase(database: XopcChatHistoryDatabase): void {
    this.database = database;
  }

  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(job);
    this.pending = operation.then((): void => {}, (_error: Error): void => {});
    return operation;
  }
  private valid(page: XopcHistory, id: string): boolean {
    if (!page?.session || page.session.key !== id || !Array.isArray(page.session.messages)
      || !page.pagination || typeof page.pagination.hasMore !== 'boolean') return false;
    try { historyRows(page); return true; } catch (_) { return false; }
  }
  private async entries(): Promise<XopcCachedHistoryHead[]> {
    const raw = await this.store.read(CACHE_KEY);
    if (!raw || utf8(raw).length > CACHE_LIMIT) return [];
    try {
      const entries = JSON.parse(raw) as XopcCachedHistoryHead[];
      return Array.isArray(entries) ? entries.filter((entry: XopcCachedHistoryHead): boolean => !!entry
        && typeof entry.gatewayId === 'string' && typeof entry.conversationId === 'string' && this.valid(entry.page, entry.conversationId)).slice(-8) : [];
    } catch (_) { return []; }
  }
  private async pageEntries(): Promise<XopcCachedHistoryPage[]> {
    const raw = await this.store.read(PAGE_CACHE_KEY);
    if (!raw || utf8(raw).length > PAGE_CACHE_LIMIT) return [];
    try {
      const entries = JSON.parse(raw) as XopcCachedHistoryPage[];
      return Array.isArray(entries) ? entries.filter((entry: XopcCachedHistoryPage): boolean => !!entry
        && typeof entry.gatewayId === 'string' && typeof entry.conversationId === 'string'
        && typeof entry.transcriptId === 'string' && !!entry.transcriptId && typeof entry.before === 'string' && !!entry.before
        && entry.page?.session?.transcriptId === entry.transcriptId && this.valid(entry.page, entry.conversationId)).slice(-PAGE_LIMIT) : [];
    } catch (_) { return []; }
  }

  private async pruneHeadsDb(db: XopcChatHistoryDatabase): Promise<void> {
    const rows = await db.listHeadMeta();
    let keptBytes = 0;
    for (let i = 0; i < rows.length; i++) {
      const keep = i < RDB_HEAD_MAX_COUNT && keptBytes + rows[i].sizeBytes <= RDB_HEAD_TOTAL_BYTES;
      if (keep) keptBytes += rows[i].sizeBytes;
      else await db.deleteHead(rows[i].gatewayId, rows[i].conversationId);
    }
  }

  private async prunePagesDb(db: XopcChatHistoryDatabase): Promise<void> {
    const rows = await db.listPageMeta();
    let keptBytes = 0;
    for (let i = 0; i < rows.length; i++) {
      const keep = i < RDB_PAGE_MAX_COUNT && keptBytes + rows[i].sizeBytes <= RDB_PAGE_TOTAL_BYTES;
      if (keep) keptBytes += rows[i].sizeBytes;
      else await db.deletePage(rows[i].gatewayId, rows[i].conversationId, rows[i].transcriptId, rows[i].before);
    }
  }

  read(gatewayId: string, conversationId: string): Promise<XopcHistory | undefined> {
    return this.serialize(async (): Promise<XopcHistory | undefined> => {
      if (!gatewayId || !conversationId) return undefined;
      if (this.database) {
        const raw = await this.database.readHead(gatewayId, conversationId);
        if (!raw) return undefined;
        try {
          const parsed = JSON.parse(raw) as XopcHistory;
          return this.valid(parsed, conversationId) ? parsed : undefined;
        } catch (_) { return undefined; }
      }
      return (await this.entries()).find((entry: XopcCachedHistoryHead): boolean => entry.gatewayId === gatewayId && entry.conversationId === conversationId)?.page;
    });
  }
  write(gatewayId: string, conversationId: string, page: XopcHistory): Promise<void> {
    // Serialize before queuing so later caller mutations cannot change the pending write.
    const serialized = JSON.stringify(page);
    return this.serialize(async (): Promise<void> => {
      const snapshot = JSON.parse(serialized) as XopcHistory;
      if (!gatewayId || !conversationId || !this.valid(snapshot, conversationId)) return;
      const byteLength = utf8(serialized).length;
      if (this.database) {
        if (byteLength > RDB_HEAD_MAX_BYTES) {
          await this.database.deleteHead(gatewayId, conversationId);
          return;
        }
        const existingPayload = await this.database.readHead(gatewayId, conversationId);
        if (existingPayload === serialized) return;
        await this.database.writeHead(gatewayId, conversationId, serialized, byteLength, Date.now());
        await this.pruneHeadsDb(this.database);
        return;
      }
      const entries = await this.entries();
      const existing = entries.find((entry: XopcCachedHistoryHead): boolean => entry.gatewayId === gatewayId && entry.conversationId === conversationId);
      if (existing && JSON.stringify(existing.page) === serialized) return;
      const retained = entries.filter((entry: XopcCachedHistoryHead): boolean => entry.gatewayId !== gatewayId || entry.conversationId !== conversationId);
      // Oversized heads invalidate old snapshots instead of silently serving an older transcript.
      if (byteLength <= 40 * 1024) retained.push({ gatewayId, conversationId, page: snapshot });
      while (retained.length > 8 || utf8(JSON.stringify(retained)).length > CACHE_LIMIT) retained.shift();
      await this.store.write(CACHE_KEY, JSON.stringify(retained));
    });
  }
  readPage(gatewayId: string, conversationId: string, transcriptId: string, before: string): Promise<XopcHistory | undefined> {
    return this.serialize(async (): Promise<XopcHistory | undefined> => {
      if (!gatewayId || !conversationId || !transcriptId || !before) return undefined;
      if (this.database) {
        const raw = await this.database.readPage(gatewayId, conversationId, transcriptId, before);
        if (!raw) return undefined;
        try {
          const parsed = JSON.parse(raw) as XopcHistory;
          return parsed.session?.transcriptId === transcriptId && this.valid(parsed, conversationId) ? parsed : undefined;
        } catch (_) { return undefined; }
      }
      return (await this.pageEntries()).find((entry: XopcCachedHistoryPage): boolean => entry.gatewayId === gatewayId
        && entry.conversationId === conversationId && entry.transcriptId === transcriptId && entry.before === before)?.page;
    });
  }
  writePage(gatewayId: string, conversationId: string, transcriptId: string, before: string, page: XopcHistory): Promise<void> {
    const serialized = JSON.stringify(page);
    return this.serialize(async (): Promise<void> => {
      const snapshot = JSON.parse(serialized) as XopcHistory;
      if (!gatewayId || !conversationId || !transcriptId || !before || snapshot.session?.transcriptId !== transcriptId
        || !this.valid(snapshot, conversationId)) return;
      const byteLength = utf8(serialized).length;
      if (this.database) {
        if (byteLength > RDB_PAGE_MAX_BYTES) return;
        await this.database.writePage(gatewayId, conversationId, transcriptId, before, serialized, byteLength, Date.now());
        await this.prunePagesDb(this.database);
        return;
      }
      const entries = await this.pageEntries();
      const retained = entries.filter((entry: XopcCachedHistoryPage): boolean => entry.gatewayId !== gatewayId
        || entry.conversationId !== conversationId || entry.transcriptId !== transcriptId || entry.before !== before);
      retained.push({ gatewayId, conversationId, transcriptId, before, page: snapshot });
      while (retained.length > PAGE_LIMIT || utf8(JSON.stringify(retained)).length > PAGE_CACHE_LIMIT) retained.shift();
      await this.store.write(PAGE_CACHE_KEY, JSON.stringify(retained));
    });
  }
  remove(gatewayId: string, conversationId?: string): Promise<void> {
    ++this.generation;
    return this.serialize(async (): Promise<void> => {
      if (this.database) {
        await this.database.deleteHead(gatewayId, conversationId);
        await this.database.deletePage(gatewayId, conversationId);
        return;
      }
      const retained = (await this.entries()).filter((entry: XopcCachedHistoryHead): boolean => entry.gatewayId !== gatewayId
        || (conversationId !== undefined && entry.conversationId !== conversationId));
      const retainedPages = (await this.pageEntries()).filter((entry: XopcCachedHistoryPage): boolean => entry.gatewayId !== gatewayId
        || (conversationId !== undefined && entry.conversationId !== conversationId));
      await this.store.write(CACHE_KEY, JSON.stringify(retained));
      await this.store.write(PAGE_CACHE_KEY, JSON.stringify(retainedPages));
    });
  }
}
export const chatHistoryCache: XopcChatHistoryCache = new XopcChatHistoryCache();

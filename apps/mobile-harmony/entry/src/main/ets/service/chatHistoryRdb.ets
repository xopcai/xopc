import { common } from '@kit.AbilityKit';
import { relationalStore } from '@kit.ArkData';
import { XopcChatHistoryDatabase, XopcHistoryCacheRowMeta } from './chatHistoryCache';

export const CHAT_HISTORY_DB_NAME: string = 'xopc-chat-history.db';

async function openChatHistoryRdbHandle(context: common.Context): Promise<relationalStore.RdbStore> {
  const db = await relationalStore.getRdbStore(context, {
    name: CHAT_HISTORY_DB_NAME,
    securityLevel: relationalStore.SecurityLevel.S2,
    encrypt: true,
  });
  await db.executeSql(
    'CREATE TABLE IF NOT EXISTS history_heads ('
    + 'gateway_id TEXT NOT NULL, conversation_id TEXT NOT NULL, payload TEXT NOT NULL, '
    + 'size_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, '
    + 'PRIMARY KEY (gateway_id, conversation_id))',
  );
  await db.executeSql(
    'CREATE TABLE IF NOT EXISTS history_pages ('
    + 'gateway_id TEXT NOT NULL, conversation_id TEXT NOT NULL, transcript_id TEXT NOT NULL, '
    + 'before_cursor TEXT NOT NULL, payload TEXT NOT NULL, size_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, '
    + 'PRIMARY KEY (gateway_id, conversation_id, transcript_id, before_cursor))',
  );
  return db;
}

class XopcChatHistoryRdbAdapter implements XopcChatHistoryDatabase {
  private readonly context: common.Context;
  private database: relationalStore.RdbStore;

  constructor(context: common.Context, database: relationalStore.RdbStore) {
    this.context = context;
    this.database = database;
  }

  async readHead(gatewayId: string, conversationId: string): Promise<string | undefined> {
    const result = await this.database.querySql(
      'SELECT payload FROM history_heads WHERE gateway_id=? AND conversation_id=?',
      [gatewayId, conversationId],
    );
    try {
      return result.goToFirstRow() ? result.getString(0) : undefined;
    } finally { result.close(); }
  }

  async writeHead(gatewayId: string, conversationId: string, payload: string, sizeBytes: number, updatedAt: number): Promise<void> {
    await this.database.executeSql(
      'INSERT OR REPLACE INTO history_heads (gateway_id, conversation_id, payload, size_bytes, updated_at) VALUES (?, ?, ?, ?, ?)',
      [gatewayId, conversationId, payload, sizeBytes, updatedAt],
    );
  }

  async deleteHead(gatewayId: string, conversationId?: string): Promise<void> {
    const predicates = new relationalStore.RdbPredicates('history_heads').equalTo('gateway_id', gatewayId);
    if (conversationId !== undefined) predicates.and().equalTo('conversation_id', conversationId);
    await this.database.delete(predicates);
  }

  async listHeadMeta(): Promise<XopcHistoryCacheRowMeta[]> {
    const rows: XopcHistoryCacheRowMeta[] = [];
    const result = await this.database.querySql(
      'SELECT gateway_id, conversation_id, size_bytes FROM history_heads ORDER BY updated_at DESC',
    );
    try {
      while (result.goToNextRow()) {
        rows.push({
          gatewayId: result.getString(0),
          conversationId: result.getString(1),
          sizeBytes: result.getLong(2),
        });
      }
    } finally { result.close(); }
    return rows;
  }

  async readPage(gatewayId: string, conversationId: string, transcriptId: string, before: string): Promise<string | undefined> {
    const result = await this.database.querySql(
      'SELECT payload FROM history_pages WHERE gateway_id=? AND conversation_id=? AND transcript_id=? AND before_cursor=?',
      [gatewayId, conversationId, transcriptId, before],
    );
    try {
      return result.goToFirstRow() ? result.getString(0) : undefined;
    } finally { result.close(); }
  }

  async writePage(gatewayId: string, conversationId: string, transcriptId: string, before: string, payload: string, sizeBytes: number, updatedAt: number): Promise<void> {
    await this.database.executeSql(
      'INSERT OR REPLACE INTO history_pages (gateway_id, conversation_id, transcript_id, before_cursor, payload, size_bytes, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [gatewayId, conversationId, transcriptId, before, payload, sizeBytes, updatedAt],
    );
  }

  async deletePage(gatewayId: string, conversationId?: string, transcriptId?: string, before?: string): Promise<void> {
    const predicates = new relationalStore.RdbPredicates('history_pages').equalTo('gateway_id', gatewayId);
    if (conversationId !== undefined) predicates.and().equalTo('conversation_id', conversationId);
    if (transcriptId !== undefined) predicates.and().equalTo('transcript_id', transcriptId);
    if (before !== undefined) predicates.and().equalTo('before_cursor', before);
    await this.database.delete(predicates);
  }

  async listPageMeta(): Promise<XopcHistoryCacheRowMeta[]> {
    const rows: XopcHistoryCacheRowMeta[] = [];
    const result = await this.database.querySql(
      'SELECT gateway_id, conversation_id, transcript_id, before_cursor, size_bytes FROM history_pages ORDER BY updated_at DESC',
    );
    try {
      while (result.goToNextRow()) {
        rows.push({
          gatewayId: result.getString(0),
          conversationId: result.getString(1),
          transcriptId: result.getString(2),
          before: result.getString(3),
          sizeBytes: result.getLong(4),
        });
      }
    } finally { result.close(); }
    return rows;
  }

  async rowCount(): Promise<number> {
    const result = await this.database.querySql(
      'SELECT (SELECT COUNT(*) FROM history_heads) + (SELECT COUNT(*) FROM history_pages)',
    );
    try {
      return result.goToFirstRow() ? result.getLong(0) : 0;
    } finally {
      result.close();
    }
  }

  async clearAll(): Promise<void> {
    await this.database.executeSql('DELETE FROM history_heads');
    await this.database.executeSql('DELETE FROM history_pages');
    try {
      await this.database.executeSql('PRAGMA wal_checkpoint(TRUNCATE)');
      await this.database.executeSql('VACUUM');
      return;
    } catch (_vacuumError) {
      // Encrypted RDB builds may disallow VACUUM; recreate the cache database to reclaim disk pages.
    }
    try {
      await this.database.close();
      await relationalStore.deleteRdbStore(this.context, CHAT_HISTORY_DB_NAME);
      this.database = await openChatHistoryRdbHandle(this.context);
    } catch (_recreateError) {
      // Tables were already emptied; reopen if needed so subsequent reads/writes stay functional.
      try {
        this.database = await openChatHistoryRdbHandle(this.context);
      } catch (_reopenError) {}
    }
  }
}

export async function openChatHistoryRdb(context: common.Context): Promise<XopcChatHistoryDatabase> {
  const db = await openChatHistoryRdbHandle(context);
  return new XopcChatHistoryRdbAdapter(context, db);
}

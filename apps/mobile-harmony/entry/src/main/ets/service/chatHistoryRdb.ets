import { common } from '@kit.AbilityKit';
import { relationalStore } from '@kit.ArkData';
import { XopcChatHistoryDatabase, XopcHistoryCacheRowMeta } from './chatHistoryCache';

class XopcChatHistoryRdbAdapter implements XopcChatHistoryDatabase {
  private database: relationalStore.RdbStore;

  constructor(database: relationalStore.RdbStore) {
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
    const row: relationalStore.ValuesBucket = {
      gateway_id: gatewayId,
      conversation_id: conversationId,
      payload,
      size_bytes: sizeBytes,
      updated_at: updatedAt,
    };
    await this.database.insert('history_heads', row, relationalStore.ConflictResolution.ON_CONFLICT_REPLACE);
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
    const row: relationalStore.ValuesBucket = {
      gateway_id: gatewayId,
      conversation_id: conversationId,
      transcript_id: transcriptId,
      before_cursor: before,
      payload,
      size_bytes: sizeBytes,
      updated_at: updatedAt,
    };
    await this.database.insert('history_pages', row, relationalStore.ConflictResolution.ON_CONFLICT_REPLACE);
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
}

export async function openChatHistoryRdb(context: common.Context): Promise<XopcChatHistoryDatabase> {
  const db = await relationalStore.getRdbStore(context, {
    name: 'xopc-chat-history.db',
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
  return new XopcChatHistoryRdbAdapter(db);
}

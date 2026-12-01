import {
  XopcSpaceRecordConflictItem,
  XopcSpaceRecordDTO,
  XopcSpaceRecordMutationItem,
  XopcSpaceRecordsSyncResponse,
} from './spacesModels';

interface QueuedMutationEntry {
  scopeExt: string;
  item: XopcSpaceRecordMutationItem;
}

interface PersistedSpaceStoreSnapshot {
  records: Array<[string, XopcSpaceRecordDTO]>;
  mutations: Array<[string, XopcSpaceRecordMutationItem]>;
  conflicts: Array<[string, XopcSpaceRecordConflictItem]>;
  kv: Array<[string, string]>;
}

function generateId(prefix: string): string {
  const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  const now = Date.now().toString(16);
  return prefix + '_' + now + '_' + rand;
}

/**
 * Offline-first structured records store for Spaces:
 * - Optimistic local writes with FIFO clientMutationId queue
 * - Server sync reconciliation & explicit conflict retention
 * - Scoped KV storage and JSON snapshot serialization for disk persistence
 */
export class XopcSpaceOfflineRecordsStore {
  private readonly records: Map<string, XopcSpaceRecordDTO> = new Map();
  private readonly mutations: QueuedMutationEntry[] = [];
  private readonly conflictMap: Map<string, XopcSpaceRecordConflictItem> = new Map();
  private readonly kvMap: Map<string, string> = new Map();

  private recKey(scope: string, extensionId: string, collection: string, recordId: string): string {
    return scope + '|' + extensionId + '|' + collection + '|' + recordId;
  }

  private scopeExtKey(scope: string, extensionId: string): string {
    return scope + '|' + extensionId;
  }

  listRecords(
    scope: string,
    extensionId: string,
    collection: string,
    includeDeleted: boolean = false,
  ): XopcSpaceRecordDTO[] {
    const prefix = scope + '|' + extensionId + '|' + collection + '|';
    const result: XopcSpaceRecordDTO[] = [];
    this.records.forEach((record: XopcSpaceRecordDTO, key: string): void => {
      if (!key.startsWith(prefix)) return;
      if (!includeDeleted && record.deletedAtMs !== undefined) return;
      result.push(record);
    });
    result.sort((a: XopcSpaceRecordDTO, b: XopcSpaceRecordDTO): number => {
      if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
      return a.recordId.localeCompare(b.recordId);
    });
    return result;
  }

  saveServerRecords(scope: string, records: XopcSpaceRecordDTO[]): void {
    for (const record of records) {
      this.records.set(this.recKey(scope, record.extensionId, record.collection, record.recordId), record);
    }
  }

  enqueueUpsert(
    scope: string,
    extensionId: string,
    collection: string,
    recordId: string | undefined,
    dataJson: string,
    clientMutationId: string = generateId('mut'),
    nowMs: number = Date.now(),
  ): XopcSpaceRecordDTO {
    const effectiveId = recordId && recordId.trim().length > 0 ? recordId.trim() : generateId('rec');
    const key = this.recKey(scope, extensionId, collection, effectiveId);
    const existing = this.records.get(key);
    const optimistic: XopcSpaceRecordDTO = {
      extensionId,
      collection,
      recordId: effectiveId,
      dataJson,
      version: (existing?.version ?? 0) + 1,
      updatedAtMs: nowMs,
      updatedBy: 'user',
      deletedAtMs: undefined,
    };
    this.records.set(key, optimistic);
    const seKey = this.scopeExtKey(scope, extensionId);
    const exists = this.mutations.some(
      (entry): boolean => entry.scopeExt === seKey && entry.item.clientMutationId === clientMutationId,
    );
    if (!exists) {
      this.mutations.push({
        scopeExt: seKey,
        item: {
          clientMutationId,
          op: 'upsert',
          collection,
          recordId: effectiveId,
          dataJson,
          expectedVersion: existing?.version,
          createdAtMs: nowMs,
        },
      });
    }
    return optimistic;
  }

  enqueueDelete(
    scope: string,
    extensionId: string,
    collection: string,
    recordId: string,
    clientMutationId: string = generateId('mut'),
    nowMs: number = Date.now(),
  ): XopcSpaceRecordDTO | undefined {
    const key = this.recKey(scope, extensionId, collection, recordId);
    const existing = this.records.get(key);
    if (!existing) return undefined;
    const deleted: XopcSpaceRecordDTO = {
      extensionId: existing.extensionId,
      collection: existing.collection,
      recordId: existing.recordId,
      dataJson: existing.dataJson,
      version: existing.version + 1,
      updatedAtMs: nowMs,
      updatedBy: 'user',
      deletedAtMs: nowMs,
    };
    this.records.set(key, deleted);
    const seKey = this.scopeExtKey(scope, extensionId);
    const exists = this.mutations.some(
      (entry): boolean => entry.scopeExt === seKey && entry.item.clientMutationId === clientMutationId,
    );
    if (!exists) {
      this.mutations.push({
        scopeExt: seKey,
        item: {
          clientMutationId,
          op: 'delete',
          collection,
          recordId,
          dataJson: undefined,
          expectedVersion: existing.version,
          createdAtMs: nowMs,
        },
      });
    }
    return deleted;
  }

  pendingMutations(scope: string, extensionId: string): XopcSpaceRecordMutationItem[] {
    const seKey = this.scopeExtKey(scope, extensionId);
    return this.mutations
      .filter((entry): boolean => entry.scopeExt === seKey)
      .map((entry): XopcSpaceRecordMutationItem => entry.item);
  }

  pendingMutationCount(scope: string, extensionId: string): number {
    return this.pendingMutations(scope, extensionId).length;
  }

  applySyncResponse(scope: string, extensionId: string, response: XopcSpaceRecordsSyncResponse): void {
    const serverRecords: XopcSpaceRecordDTO[] = [];
    const settledIds = new Set<string>();
    for (const applied of response.applied) {
      serverRecords.push(applied.record);
      settledIds.add(applied.clientMutationId);
    }
    for (const conflict of response.conflicts) {
      serverRecords.push(conflict.serverRecord);
      settledIds.add(conflict.clientMutationId);
    }
    this.saveServerRecords(scope, serverRecords);

    const seKey = this.scopeExtKey(scope, extensionId);
    for (let i = this.mutations.length - 1; i >= 0; i--) {
      if (this.mutations[i].scopeExt === seKey && settledIds.has(this.mutations[i].item.clientMutationId)) {
        this.mutations.splice(i, 1);
      }
    }
    for (const conflict of response.conflicts) {
      this.conflictMap.set(seKey + '|' + conflict.clientMutationId, conflict);
    }
  }

  conflicts(scope: string, extensionId: string): XopcSpaceRecordConflictItem[] {
    const prefix = this.scopeExtKey(scope, extensionId) + '|';
    const result: XopcSpaceRecordConflictItem[] = [];
    this.conflictMap.forEach((value: XopcSpaceRecordConflictItem, key: string): void => {
      if (key.startsWith(prefix)) result.push(value);
    });
    return result;
  }

  resolveConflictKeepServer(scope: string, extensionId: string, clientMutationId: string): void {
    this.conflictMap.delete(this.scopeExtKey(scope, extensionId) + '|' + clientMutationId);
  }

  resolveConflictKeepClient(
    scope: string,
    extensionId: string,
    conflict: XopcSpaceRecordConflictItem,
    nowMs: number = Date.now(),
  ): void {
    const seKey = this.scopeExtKey(scope, extensionId);
    this.conflictMap.delete(seKey + '|' + conflict.clientMutationId);
    this.records.set(
      this.recKey(scope, extensionId, conflict.collection, conflict.recordId),
      conflict.serverRecord,
    );
    if (conflict.clientOp === 'delete') {
      this.enqueueDelete(scope, extensionId, conflict.collection, conflict.recordId, generateId('mut'), nowMs);
    } else if (conflict.clientDataJson !== undefined) {
      this.enqueueUpsert(
        scope,
        extensionId,
        conflict.collection,
        conflict.recordId,
        conflict.clientDataJson,
        generateId('mut'),
        nowMs,
      );
    }
  }

  getKv(scope: string, extensionId: string, key: string): string | undefined {
    return this.kvMap.get(scope + '|' + extensionId + '|' + key);
  }

  setKv(scope: string, extensionId: string, key: string, value: string): void {
    this.kvMap.set(scope + '|' + extensionId + '|' + key, value);
  }

  removeKv(scope: string, extensionId: string, key: string): void {
    this.kvMap.delete(scope + '|' + extensionId + '|' + key);
  }

  listKvKeys(scope: string, extensionId: string): string[] {
    const prefix = scope + '|' + extensionId + '|';
    const keys: string[] = [];
    this.kvMap.forEach((_v, k): void => {
      if (k.startsWith(prefix)) {
        keys.push(k.slice(prefix.length));
      }
    });
    return keys;
  }

  purgeExtension(scope: string, extensionId: string): void {
    const sePrefix = this.scopeExtKey(scope, extensionId) + '|';
    const seExact = this.scopeExtKey(scope, extensionId);
    const kvPrefix = scope + '|' + extensionId + '|';

    const recordKeys: string[] = [];
    this.records.forEach((_v, k): void => {
      if (k.startsWith(sePrefix)) recordKeys.push(k);
    });
    for (const k of recordKeys) this.records.delete(k);

    for (let i = this.mutations.length - 1; i >= 0; i--) {
      if (this.mutations[i].scopeExt === seExact) {
        this.mutations.splice(i, 1);
      }
    }

    const conflictKeys: string[] = [];
    this.conflictMap.forEach((_v, k): void => {
      if (k.startsWith(sePrefix)) conflictKeys.push(k);
    });
    for (const k of conflictKeys) this.conflictMap.delete(k);

    const kvKeys: string[] = [];
    this.kvMap.forEach((_v, k): void => {
      if (k.startsWith(kvPrefix)) kvKeys.push(k);
    });
    for (const k of kvKeys) this.kvMap.delete(k);
  }

  exportSnapshotJson(): string {
    const records: Array<[string, XopcSpaceRecordDTO]> = [];
    this.records.forEach((v, k): void => { records.push([k, v]); });
    const mutations: Array<[string, XopcSpaceRecordMutationItem]> = this.mutations.map(
      (entry): [string, XopcSpaceRecordMutationItem] => [entry.scopeExt, entry.item],
    );
    const conflicts: Array<[string, XopcSpaceRecordConflictItem]> = [];
    this.conflictMap.forEach((v, k): void => { conflicts.push([k, v]); });
    const kv: Array<[string, string]> = [];
    this.kvMap.forEach((v, k): void => { kv.push([k, v]); });
    const payload: PersistedSpaceStoreSnapshot = { records, mutations, conflicts, kv };
    return JSON.stringify(payload);
  }

  importSnapshotJson(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedSpaceStoreSnapshot>;
      this.records.clear();
      this.mutations.length = 0;
      this.conflictMap.clear();
      this.kvMap.clear();
      if (Array.isArray(parsed.records)) {
        for (const entry of parsed.records) {
          this.records.set(entry[0], entry[1]);
        }
      }
      if (Array.isArray(parsed.mutations)) {
        for (const entry of parsed.mutations) {
          this.mutations.push({ scopeExt: entry[0], item: entry[1] });
        }
      }
      if (Array.isArray(parsed.conflicts)) {
        for (const entry of parsed.conflicts) {
          this.conflictMap.set(entry[0], entry[1]);
        }
      }
      if (Array.isArray(parsed.kv)) {
        for (const entry of parsed.kv) {
          this.kvMap.set(entry[0], entry[1]);
        }
      }
    } catch (_err) {
      // Ignore corrupt cache snapshot; fresh server pull will rehydrate.
    }
  }
}

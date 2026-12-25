import { canonicalSessionCommand, type SessionCreation, type SessionInputCommand } from '@xopcai/gateway-contract';
import { useGatewayStore } from '@/stores/gateway-store';
import type { SessionAgentConfig } from './session-manager';

export type LocalSessionDraft = {
  conversationId: string;
  creation: SessionCreation;
  createdAt: string;
  submission?: Omit<Extract<SessionInputCommand, { kind: 'start' }>, 'origin'>;
  materialization?: { commandId: string; purpose: 'voice' | 'session_resources' | 'embedded_browser' };
};
export type PendingSessionCommand = Omit<Extract<SessionInputCommand, { kind: 'start' }>, 'origin'>
  | Omit<Extract<SessionInputCommand, { kind: 'append' }>, 'origin'>;

let database: Promise<IDBDatabase> | undefined;
let databaseInstance: IDBFactory | undefined;
let persistedKeyIndex: Promise<{ drafts: Set<string>; commands: Set<string> }> | undefined;
let resolvedKeyIndex: { drafts: Set<string>; commands: Set<string> } | undefined;
const temporarySessions = new Set<string>();
const memoryDrafts = new Map<string, LocalSessionDraft>();
const memoryCommands = new Map<string, PendingSessionCommand>();
const memoryTranscripts = new Map<string, string>();
const memoryComposers = new Map<string, unknown>();
const memoryComposerFallbacks = new Map<string, unknown>();

function readStoreKeys(db: IDBDatabase, storeName: string): Promise<Set<string>> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      if (typeof store.getAllKeys !== 'function') {
        resolve(new Set());
        return;
      }
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(new Set((req.result ?? []).map(String)));
      req.onerror = () => resolve(new Set());
    } catch {
      resolve(new Set());
    }
  });
}

function openDatabase(): Promise<IDBDatabase> {
  if (database && databaseInstance !== indexedDB) {
    database = undefined;
    persistedKeyIndex = undefined;
    resolvedKeyIndex = undefined;
  }
  if (!database) {
    databaseInstance = indexedDB;
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('xopc-session-drafts', 2);
      request.onupgradeneeded = () => {
        for (const name of ['drafts', 'identities', 'commands', 'composers']) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { database = undefined; reject(request.error); };
    });
  }
  return database;
}

function ensureKeyIndex(): Promise<{ drafts: Set<string>; commands: Set<string> }> {
  if (resolvedKeyIndex && databaseInstance === indexedDB) return Promise.resolve(resolvedKeyIndex);
  if (persistedKeyIndex && databaseInstance === indexedDB) return persistedKeyIndex;
  persistedKeyIndex = openDatabase()
    .then(async (db) => {
      const [drafts, commands] = await Promise.all([
        readStoreKeys(db, 'drafts'),
        readStoreKeys(db, 'commands'),
      ]);
      resolvedKeyIndex = { drafts, commands };
      return resolvedKeyIndex;
    })
    .catch(() => {
      persistedKeyIndex = undefined;
      return { drafts: new Set<string>(), commands: new Set<string>() };
    });
  return persistedKeyIndex;
}

function scope(): string {
  const gateway = useGatewayStore.getState();
  if (!gateway.conversationId) throw new Error('Sign in before opening a conversation');
  return gateway.conversationId;
}

function key(id: string): string { return `${scope()}:${id}`; }

/** Capture identity before asynchronous hydration or navigation. */
export function composerDraftStorage<T>(id: string, ownerConversationId = id): { read(): Promise<T | undefined>; write(draft: T | undefined): Promise<void> } {
  const storageKey = key(id);
  const ownerKey = key(ownerConversationId);
  return {
    async read() {
      if (temporarySessions.has(ownerKey)) return structuredClone(memoryComposers.get(storageKey)) as T | undefined;
      try {
        const stored = await transaction('readonly', store => store.get(storageKey), 'composers') as T | undefined;
        if (stored !== undefined) return stored;
        if (memoryComposerFallbacks.has(storageKey)) {
          return structuredClone(memoryComposerFallbacks.get(storageKey)) as T | undefined;
        }
        return undefined;
      } catch (error) {
        if (memoryComposerFallbacks.has(storageKey)) {
          return structuredClone(memoryComposerFallbacks.get(storageKey)) as T | undefined;
        }
        throw error;
      }
    },
    async write(draft) {
      if (temporarySessions.has(ownerKey)) {
        if (draft === undefined) memoryComposers.delete(storageKey);
        else memoryComposers.set(storageKey, structuredClone(draft));
        return;
      }
      try {
        if (draft === undefined) await transaction('readwrite', store => store.delete(storageKey), 'composers');
        else await transaction('readwrite', store => store.put(draft, storageKey), 'composers');
        memoryComposerFallbacks.delete(storageKey);
      } catch (error) {
        if (draft === undefined) memoryComposerFallbacks.delete(storageKey);
        else memoryComposerFallbacks.set(storageKey, structuredClone(draft));
        throw error;
      }
    },
  };
}

async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>, storeName = 'drafts'): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = operation(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? request.error ?? new Error('Draft persistence failed'));
    tx.onerror = () => reject(tx.error ?? request.error);
  });
}

export async function readLocalSessionDraft(id: string): Promise<LocalSessionDraft | undefined> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) return structuredClone(memoryDrafts.get(storageKey));
  const index = resolvedKeyIndex && databaseInstance === indexedDB ? resolvedKeyIndex : await ensureKeyIndex();
  if (!index.drafts.has(storageKey)) return undefined;
  return transaction('readonly', store => store.get(storageKey));
}

function hasComposerDraftPayload(saved: unknown): boolean {
  if (!saved || typeof saved !== 'object') return false;
  const record = saved as { text?: unknown; attachments?: unknown; refs?: unknown };
  return Boolean(
    (typeof record.text === 'string' && record.text.length > 0)
    || (Array.isArray(record.attachments) && record.attachments.length > 0)
    || (Array.isArray(record.refs) && record.refs.length > 0),
  );
}

/**
 * Find an unsent, non-temporary local draft matching the exact `(agentId, projectId)` scope.
 * Prefers a draft with unsent composer content, then the most recently created draft.
 */
export async function findReusableLocalSessionDraft(opts: {
  agentId: string;
  projectId?: string | null;
}): Promise<LocalSessionDraft | undefined> {
  const prefix = `${scope()}:`;
  const targetAgentId = opts.agentId.trim().toLowerCase() || 'main';
  const targetProjectId = opts.projectId?.trim() || null;
  const index = resolvedKeyIndex && databaseInstance === indexedDB ? resolvedKeyIndex : await ensureKeyIndex();
  const candidateKeys = [...index.drafts].filter((k) => k.startsWith(prefix) && !temporarySessions.has(k));
  if (candidateKeys.length === 0) return undefined;

  const db = await openDatabase();
  const hasComposersStore = db.objectStoreNames.contains('composers');
  const candidates = await new Promise<Array<{ draft: LocalSessionDraft; hasComposer: boolean }>>((resolve, reject) => {
    const storeNames = hasComposersStore ? ['drafts', 'composers'] : ['drafts'];
    const tx = db.transaction(storeNames, 'readonly');
    const draftsStore = tx.objectStore('drafts');
    const composersStore = hasComposersStore ? tx.objectStore('composers') : null;
    const matched: Array<{ draft: LocalSessionDraft; hasComposer: boolean }> = [];

    for (const storageKey of candidateKeys) {
      const draftReq = draftsStore.get(storageKey);
      draftReq.onsuccess = () => {
        const draft = draftReq.result as LocalSessionDraft | undefined;
        if (!draft || typeof draft.conversationId !== 'string') return;
        if (draft.creation.temporary || draft.creation.agentSetup || draft.creation.execution) return;
        if (draft.submission || draft.materialization) return;
        const draftAgentId = draft.creation.agentId?.trim().toLowerCase() || 'main';
        const draftProjectId = draft.creation.projectId?.trim() || null;
        if (draftAgentId !== targetAgentId || draftProjectId !== targetProjectId) return;

        if (!composersStore) {
          matched.push({ draft, hasComposer: hasComposerDraftPayload(memoryComposerFallbacks.get(storageKey)) });
          return;
        }
        const composerReq = composersStore.get(storageKey);
        composerReq.onsuccess = () => {
          const saved = composerReq.result ?? memoryComposerFallbacks.get(storageKey);
          matched.push({ draft, hasComposer: hasComposerDraftPayload(saved) });
        };
      };
    }

    tx.oncomplete = () => resolve(matched);
    tx.onabort = () => reject(tx.error ?? new Error('Draft lookup failed'));
    tx.onerror = () => reject(tx.error);
  });

  if (candidates.length === 0) return undefined;
  candidates.sort((left, right) => {
    if (left.hasComposer !== right.hasComposer) return left.hasComposer ? -1 : 1;
    return right.draft.createdAt.localeCompare(left.draft.createdAt);
  });
  return candidates[0].draft;
}

export async function saveLocalSessionDraft(draft: LocalSessionDraft): Promise<void> {
  const storageKey = key(draft.conversationId);
  if (draft.creation.temporary) {
    temporarySessions.add(storageKey);
    memoryDrafts.set(storageKey, structuredClone(draft));
    return;
  }
  temporarySessions.delete(storageKey);
  memoryDrafts.delete(storageKey);
  await transaction('readwrite', store => store.put(draft, storageKey));
  resolvedKeyIndex?.drafts.add(storageKey);
}

export async function acknowledgeLocalSessionDraft(id: string): Promise<void> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) { memoryDrafts.delete(storageKey); return; }
  await transaction('readwrite', store => store.delete(storageKey));
  resolvedKeyIndex?.drafts.delete(storageKey);
}

export async function rememberSessionTranscript(id: string, transcriptId: string): Promise<void> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) { memoryTranscripts.set(storageKey, transcriptId); return; }
  try {
    await transaction('readwrite', store => store.put(transcriptId, storageKey), 'identities');
    memoryTranscripts.delete(storageKey);
  } catch (error) {
    // Never let a failed cache refresh expose the previous transcript to a send.
    memoryTranscripts.set(storageKey, transcriptId);
    throw error;
  }
}

export async function readSessionTranscript(id: string): Promise<string | undefined> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) return memoryTranscripts.get(storageKey);
  const persisted = await transaction('readonly', store => store.get(storageKey), 'identities');
  return memoryTranscripts.get(storageKey) ?? persisted;
}

export async function readPendingSessionCommand(id: string): Promise<PendingSessionCommand | undefined> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) return structuredClone(memoryCommands.get(storageKey));
  const index = resolvedKeyIndex && databaseInstance === indexedDB ? resolvedKeyIndex : await ensureKeyIndex();
  if (!index.commands.has(storageKey)) return undefined;
  return transaction('readonly', store => store.get(storageKey), 'commands');
}

export async function savePendingSessionCommand(id: string, command: PendingSessionCommand): Promise<void> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) {
    const previous = memoryCommands.get(storageKey);
    if (previous && canonicalSessionCommand(previous) !== canonicalSessionCommand(command)) throw new Error('Another input is awaiting confirmation');
    memoryCommands.set(storageKey, structuredClone(command));
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('commands', 'readwrite');
    const store = tx.objectStore('commands');
    const read = store.get(storageKey);
    read.onsuccess = () => {
      const existing = read.result as PendingSessionCommand | undefined;
      if (existing && canonicalSessionCommand(existing) !== canonicalSessionCommand(command)) { tx.abort(); return; }
      store.put(command, storageKey);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error('Another input is awaiting confirmation'));
    tx.onerror = () => reject(tx.error);
  });
  resolvedKeyIndex?.commands.add(storageKey);
}

export async function clearPendingSessionCommand(id: string, expectedClientMessageId?: string): Promise<void> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) {
    if (!expectedClientMessageId || memoryCommands.get(storageKey)?.clientMessageId === expectedClientMessageId) memoryCommands.delete(storageKey);
    return;
  }
  const db = await openDatabase();
  let deleted = false;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('commands', 'readwrite');
    const store = tx.objectStore('commands');
    const read = store.get(storageKey);
    read.onsuccess = () => {
      if (!expectedClientMessageId || read.result?.clientMessageId === expectedClientMessageId) {
        store.delete(storageKey);
        deleted = true;
      }
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Receipt persistence failed'));
    tx.onerror = () => reject(tx.error);
  });
  if (deleted) resolvedKeyIndex?.commands.delete(storageKey);
}

export async function confirmSessionCommand(id: string, transcriptId: string): Promise<void> {
  const storageKey = key(id);
  if (temporarySessions.has(storageKey)) {
    memoryTranscripts.set(storageKey, transcriptId); memoryDrafts.delete(storageKey); memoryCommands.delete(storageKey);
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['drafts', 'identities', 'commands'], 'readwrite');
    tx.objectStore('identities').put(transcriptId, storageKey);
    tx.objectStore('drafts').delete(storageKey);
    tx.objectStore('commands').delete(storageKey);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Receipt persistence failed'));
    tx.onerror = () => reject(tx.error);
  });
  memoryTranscripts.delete(storageKey);
  resolvedKeyIndex?.drafts.delete(storageKey);
  resolvedKeyIndex?.commands.delete(storageKey);
}

export function draftAgentConfig(draft: LocalSessionDraft): SessionAgentConfig {
  return {
    localDraft: true,
    model: draft.creation.model, thinkingLevel: draft.creation.thinkingLevel,
    ...(draft.creation.serviceTier ? { serviceTier: draft.creation.serviceTier } : {}),
    fixedModel: false,
    activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
    effectiveWorkspacePath: draft.creation.workingDirectory ?? '', workingDirectoryLocked: Boolean(draft.creation.projectId),
    workspaceSource: draft.creation.projectId ? 'project' : draft.creation.workingDirectory ? 'session_override' : 'agent_default_root',
    userContextMode: draft.creation.temporary ? 'temporary' : 'enabled',
  };
}

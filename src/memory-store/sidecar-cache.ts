import { listIndexedDocs } from './index-store.js';
import type { Tier1RecallItem } from './types.js';

export const MEMORY_SIDECAR_CUSTOM_TYPE = 'xopc.memory_context.v1';
export const DEFAULT_SIDECAR_FIRST_REQUEST_WAIT_MS = 300;
export const DEFAULT_SIDECAR_TTL_MS = 10 * 60_000;

export interface SidecarVerifiedBundle<TContext = unknown> {
  conversationId: string;
  query: string;
  capturedAt: number;
  /** Snapshot of referenced memory doc content hashes at capture time for O(1) freshness validation. */
  docHashes: ReadonlyMap<string, string>;
  context: TContext;
}

/**
 * Capture a compact `{ docId -> contentHash }` map for all currently indexed active memory docs
 * (or a targeted subset of `docIds`), used to verify sidecar bundles in O(1) against SQLite.
 */
export function snapshotMemoryDocHashes(docIds?: Iterable<string>): Map<string, string> {
  const docs = listIndexedDocs({ includeArchive: false });
  if (!docIds) {
    return new Map(docs.map((d) => [d.docId, d.contentHash]));
  }
  const wanted = new Set(docIds);
  const hashes = new Map<string, string>();
  for (const doc of docs) {
    if (wanted.has(doc.docId)) {
      hashes.set(doc.docId, doc.contentHash);
    }
  }
  return hashes;
}

/**
 * O(1) freshness verification for recalled Tier 1 items against the current SQLite shadow index.
 * Drops any item whose source document was deleted or modified since the item was captured.
 */
export function verifyRecallItemsFreshness(items: readonly Tier1RecallItem[]): Tier1RecallItem[] {
  if (items.length === 0) return [];
  const currentHashes = snapshotMemoryDocHashes();
  return items.filter((item) => {
    const liveHash = currentHashes.get(item.docId);
    if (!liveHash) return false;
    if (item.contentHash && item.contentHash !== liveHash) return false;
    return true;
  });
}

/**
 * Check whether every recorded `{ docId -> contentHash }` still matches the live memory index.
 * Fail-closed: missing or changed documents immediately invalidate the snapshot.
 */
export function areDocHashesFresh(docHashes: ReadonlyMap<string, string>): boolean {
  if (docHashes.size === 0) return true;
  const live = snapshotMemoryDocHashes(docHashes.keys());
  if (live.size !== docHashes.size) return false;
  for (const [docId, expectedHash] of docHashes) {
    if (live.get(docId) !== expectedHash) return false;
  }
  return true;
}

/**
 * Per-conversation non-blocking sidecar cache for slow recall operations (e.g. LLM query planning
 * or cross-session deep recall).
 *
 * - Races the in-flight recall against a tight first-request wait budget (`firstRequestWaitMs`).
 * - Fast/deterministic recalls finish within the budget and inject immediately on Turn N.
 * - Slow recalls never block TTFT past the budget; they finish in the background and become
 *   available for Turn N+1 only after passing O(1) `contentHash` freshness verification.
 */
export class MemorySidecarCache<TContext = unknown> {
  private readonly bundles = new Map<string, SidecarVerifiedBundle<TContext>>();
  private readonly inflightGeneration = new Map<string, number>();

  constructor(private readonly ttlMs: number = DEFAULT_SIDECAR_TTL_MS) {}

  /**
   * Return a previously completed background bundle for `conversationId` only if it is within TTL
   * and every referenced memory document still matches its captured `contentHash`.
   */
  getVerifiedBundle(conversationId: string, now = Date.now()): SidecarVerifiedBundle<TContext> | undefined {
    const bundle = this.bundles.get(conversationId);
    if (!bundle) return undefined;
    if (now - bundle.capturedAt > this.ttlMs || !areDocHashesFresh(bundle.docHashes)) {
      this.bundles.delete(conversationId);
      return undefined;
    }
    return bundle;
  }

  /**
   * Read and consume a verified background bundle once so delayed Turn N recall does not leak
   * indefinitely into unrelated later turns.
   */
  consumeVerifiedBundle(conversationId: string, now = Date.now()): SidecarVerifiedBundle<TContext> | undefined {
    const bundle = this.getVerifiedBundle(conversationId, now);
    if (bundle) {
      this.bundles.delete(conversationId);
    }
    return bundle;
  }

  /**
   * Race a recall promise against `firstRequestWaitMs`.
   * If it settles within the budget, returns `{ settled: true, value }`.
   * Otherwise returns `{ settled: false }` immediately and stores the eventual result in cache
   * (tagged with the live memory doc hashes) unless superseded by a newer turn or invalidated.
   */
  async raceOrBackground(params: {
    conversationId: string;
    query: string;
    work: () => Promise<TContext>;
    firstRequestWaitMs: number;
    shouldCache?: (value: TContext) => boolean;
    docHashes?: ReadonlyMap<string, string>;
  }): Promise<{ settled: true; value: TContext } | { settled: false }> {
    const { conversationId, query, firstRequestWaitMs } = params;
    const generation = (this.inflightGeneration.get(conversationId) ?? 0) + 1;
    this.inflightGeneration.set(conversationId, generation);
    const capturedHashes = params.docHashes ?? snapshotMemoryDocHashes();

    let settledBeforeDeadline = false;
    const task = params.work().then((value) => {
      const stillCurrent = this.inflightGeneration.get(conversationId) === generation;
      if (
        !settledBeforeDeadline
        && stillCurrent
        && (!params.shouldCache || params.shouldCache(value))
        && areDocHashesFresh(capturedHashes)
      ) {
        this.bundles.set(conversationId, {
          conversationId,
          query,
          capturedAt: Date.now(),
          docHashes: capturedHashes,
          context: value,
        });
      }
      return value;
    });

    // Prevent unhandled rejection if the background task fails after we already returned.
    task.catch(() => {});

    if (firstRequestWaitMs <= 0) {
      return { settled: false };
    }

    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        task.then((value) => ({ settled: true as const, value })),
        new Promise<{ settled: false }>((resolve) => {
          timer = setTimeout(() => resolve({ settled: false }), firstRequestWaitMs);
          timer.unref?.();
        }),
      ]);
      if (result.settled) {
        settledBeforeDeadline = true;
        // Fresh synchronous result supersedes any older cached bundle for this conversation.
        this.bundles.delete(conversationId);
      }
      return result;
    } catch {
      return { settled: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  invalidateConversation(conversationId: string): void {
    const nextGen = (this.inflightGeneration.get(conversationId) ?? 0) + 1;
    this.inflightGeneration.set(conversationId, nextGen);
    this.bundles.delete(conversationId);
  }

  invalidateForDoc(docId: string): void {
    for (const [conversationId, bundle] of this.bundles) {
      if (bundle.docHashes.has(docId)) {
        this.bundles.delete(conversationId);
      }
    }
  }

  clear(): void {
    for (const conversationId of this.inflightGeneration.keys()) {
      this.inflightGeneration.set(conversationId, (this.inflightGeneration.get(conversationId) ?? 0) + 1);
    }
    this.bundles.clear();
  }
}

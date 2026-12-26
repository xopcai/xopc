import type { Agent } from '@earendil-works/pi-agent-core';

import { runWithCognitiveProfileStore } from '../agent/bootstrap/profile-store.js';
import { runXopcEmbeddedTurn } from '../agent/embedded/run-turn.js';
import { EmbeddedSessionRunnerPool } from '../agent/embedded/session-runner.js';
import type {
  RunXopcEmbeddedTurnParams,
  RunXopcEmbeddedTurnResult,
} from '../agent/embedded/types.js';
import { runWithCognitiveSkillStore } from '../agent/skills/skill-store.js';
import {
  DisklessWorkspaceContextSource,
  type WorkspaceContextSource,
} from './context-source.js';
import type { BrainStorageProvider } from './storage.types.js';
import {
  createBrainTranscriptRuntime,
  type BrainTranscriptRuntime,
} from './transcript-hydrator.js';

export interface CreateBrainRunnerOptions {
  storage: BrainStorageProvider;
  /** Defaults to `DisklessWorkspaceContextSource` when `diskless !== false`. */
  contextSource?: WorkspaceContextSource;
  /** Defaults to `true` for stateless Cloud Brain workers. */
  diskless?: boolean;
  /** Optional per-request provider API key resolver (e.g. tenant OAuth token for model-gateway). */
  resolveApiKey?: (providerId: string) => Promise<string | undefined>;
  /** Optional custom LLM stream function (useful for hosted gateways or deterministic testing). */
  streamFn?: Agent['streamFunction'];
  /** Optional dedicated session runner pool; defaults to an isolated pool per BrainRunner instance. */
  sessionRunnerPool?: EmbeddedSessionRunnerPool;
  /** Disable runner reuse across turns (strict stateless worker mode). Defaults to `false`. */
  ephemeralRunner?: boolean;
  onTranscriptPersistError?: (error: unknown) => void;
}

export type BrainRunTurnParams = Omit<
  RunXopcEmbeddedTurnParams,
  'brainStorage' | 'workspaceContextSource' | 'diskless' | 'resolveApiKey' | 'streamFn' | 'sessionRunnerPool' | 'workspaceDir'
> & {
  /** Virtual workspace identifier in diskless mode (defaults to `/workspace`). */
  workspaceDir?: string;
};

export interface BrainRunner {
  readonly storage: BrainStorageProvider;
  readonly diskless: boolean;
  runTurn(params: BrainRunTurnParams): Promise<RunXopcEmbeddedTurnResult>;
  dispose(): Promise<void>;
}

/**
 * Create a stateless, storage-agnostic Brain runner (ADR 0004).
 *
 * Scopes `CognitiveProfileStore` and `CognitiveSkillStore` per turn via
 * `AsyncLocalStorage`, hydrates transcripts from `storage.sessions`, and routes
 * all turn state and instruction loading through injected contracts without
 * touching SQLite or the local filesystem when `diskless` is enabled.
 */
export function createBrainRunner(options: CreateBrainRunnerOptions): BrainRunner {
  const diskless = options.diskless ?? true;
  const contextSource = options.contextSource ?? new DisklessWorkspaceContextSource();
  const ephemeral = options.ephemeralRunner === true;
  const pool = options.sessionRunnerPool ?? new EmbeddedSessionRunnerPool({
    isEnabled: () => !ephemeral,
  });
  // Keep pooled transcript runtimes aligned with pooled SessionManagers so
  // `flushWrites()` always awaits the exact writeChain bound to a reused runner.
  const pooledTranscriptRuntimes = new Map<string, BrainTranscriptRuntime>();

  const runScoped = async <T>(fn: () => Promise<T>): Promise<T> => {
    const withSkills = options.storage.skills
      ? () => runWithCognitiveSkillStore(options.storage.skills!, fn)
      : fn;
    return options.storage.profiles
      ? runWithCognitiveProfileStore(options.storage.profiles, withSkills)
      : withSkills();
  };

  const resolveOwnedTranscriptRuntime = async (
    conversationId: string,
    workspaceDir: string,
  ): Promise<BrainTranscriptRuntime> => {
    if (!ephemeral) {
      const existing = pooledTranscriptRuntimes.get(conversationId);
      if (existing) {
        const meta = await options.storage.sessions.getMetadata(conversationId);
        if (!meta || meta.transcriptId === existing.transcriptId) {
          return existing;
        }
        pooledTranscriptRuntimes.delete(conversationId);
        pool.evict(conversationId, 'transcript_changed');
      }
    }
    const created = await createBrainTranscriptRuntime({
      conversationId,
      cwd: workspaceDir,
      sessions: options.storage.sessions,
      onPersistError: options.onTranscriptPersistError,
    });
    if (!ephemeral) {
      pooledTranscriptRuntimes.set(conversationId, created);
    }
    return created;
  };

  return {
    storage: options.storage,
    diskless,

    async runTurn(params: BrainRunTurnParams): Promise<RunXopcEmbeddedTurnResult> {
      const workspaceDir = params.workspaceDir ?? '/workspace';
      return runScoped(async () => {
        const ownedRuntime = params.transcriptRuntime
          ? undefined
          : await resolveOwnedTranscriptRuntime(params.conversationId, workspaceDir);
        const transcriptRuntime = params.transcriptRuntime ?? ownedRuntime;
        try {
          return await runXopcEmbeddedTurn({
            ...params,
            workspaceDir,
            transcriptRuntime,
            brainStorage: options.storage,
            workspaceContextSource: contextSource,
            diskless,
            resolveApiKey: options.resolveApiKey,
            streamFn: options.streamFn,
            sessionRunnerPool: pool,
          });
        } finally {
          await ownedRuntime?.flushWrites();
        }
      });
    },

    async dispose(): Promise<void> {
      const pendingFlushes = [...pooledTranscriptRuntimes.values()].map((rt) => rt.flushWrites());
      pooledTranscriptRuntimes.clear();
      pool.evictAll('dispose_all');
      await Promise.allSettled([pool.drainShutdowns(), ...pendingFlushes]);
    },
  };
}

import type { ImageJobState, MusicJobState, VideoGenerationState } from '@xopcai/gateway-contract';

import { afterSqliteCommit } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('MediaGeneration');

export type MediaGenerationKind = 'music' | 'video' | 'image';
export type MediaGenerationPhase = 'pending' | 'completed' | 'failed' | 'submission_unknown';

export interface MediaGenerationChangeEvent {
  kind: MediaGenerationKind;
  jobId: string;
  phase: MediaGenerationPhase | 'draft';
}

type MediaGenerationListener = (
  conversationId: string,
  transcriptId: string,
  event?: MediaGenerationChangeEvent,
) => void;

const listeners = new Set<MediaGenerationListener>();

export function mediaGenerationPhase(state: ImageJobState | MusicJobState | VideoGenerationState): MediaGenerationPhase {
  switch (state) {
    case 'completed':
    case 'failed':
    case 'submission_unknown':
      return state;
    default:
      return 'pending';
  }
}

export function onMediaGenerationChanged(listener: MediaGenerationListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyMediaGenerationAfterCommit(
  conversationId: string,
  transcriptId: string,
  event?: MediaGenerationChangeEvent,
): void {
  afterSqliteCommit(() => {
    for (const listener of listeners) {
      try { listener(conversationId, transcriptId, event); }
      catch (err) { log.error({ err, conversationId, transcriptId, event }, 'Media generation change listener failed'); }
    }
  });
}

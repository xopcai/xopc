import type { ComposerContextRef } from '@/features/chat/composer/composer.types';

/** Queued user drafts while a run is active (Cursor-style stack above the input). */

export const MAX_PENDING_FOLLOW_UPS = 10;

export type PendingFollowUpAttachment = {
  id?: string;
  type: string;
  mimeType?: string;
  data?: string;
  name?: string;
  size?: number;
  /** Session-backed file (inbound/tts) when the queue row has no base64 `data` yet. */
  uri?: string;
  durationSeconds?: number;
};

export type PendingFollowUp = {
  id: string;
  clientMessageId: string;
  text: string;
  attachments?: PendingFollowUpAttachment[];
  /** Thinking level captured when the row was added (used when flushed as a full turn). */
  thinkingLevel?: string;
  contextRefs?: ComposerContextRef[];
  version: number;
  delivery: 'next' | 'steer';
  status: 'queued' | 'interrupted';
};

export function projectPendingFollowUps(inputs: readonly unknown[]): PendingFollowUp[] {
  return inputs.flatMap((value): PendingFollowUp[] => {
    if (!value || typeof value !== 'object') return [];
    const row = value as Record<string, unknown>;
    const origin = row.origin && typeof row.origin === 'object'
      ? row.origin as { type?: unknown; source?: unknown }
      : undefined;
    if (
      (origin?.type === 'system' && origin?.source === 'internal')
      || (typeof row.clientMessageId === 'string' && row.clientMessageId.startsWith('browser-assistance:'))
    ) return [];
    if (
      typeof row.id !== 'string'
      || typeof row.clientMessageId !== 'string'
      || typeof row.content !== 'string'
      || typeof row.version !== 'number'
      || (row.effectiveDelivery !== 'next' && row.effectiveDelivery !== 'steer')
      || (row.status !== 'queued' && row.status !== 'interrupted')
    ) return [];
    const contextRefs = Array.isArray(row.contextRefs)
      ? row.contextRefs.flatMap((value): ComposerContextRef[] => {
          if (!value || typeof value !== 'object') return [];
          const ref = value as Record<string, unknown>;
          if (
            (ref.kind !== 'note' && ref.kind !== 'file' && ref.kind !== 'session'
              && ref.kind !== 'browser_tab')
            || typeof ref.sourceId !== 'string'
            || typeof ref.version !== 'string'
            || typeof ref.title !== 'string'
          ) return [];
          return [{
            ...(typeof ref.refId === 'string' ? { refId: ref.refId } : {}),
            kind: ref.kind,
            sourceId: ref.sourceId,
            expectedVersion: ref.version,
            title: ref.title,
            ...(ref.kind === 'file' && (ref.fileKind === 'file' || ref.fileKind === 'directory')
              ? { fileKind: ref.fileKind }
              : {}),
          }];
        })
      : undefined;
    return [{
      id: row.id,
      clientMessageId: row.clientMessageId,
      text: row.content,
      attachments: Array.isArray(row.attachments)
        ? row.attachments as PendingFollowUp['attachments']
        : undefined,
      thinkingLevel: typeof row.thinking === 'string' ? row.thinking : undefined,
      contextRefs: contextRefs?.length ? contextRefs : undefined,
      version: row.version,
      delivery: row.effectiveDelivery,
      status: row.status,
    }];
  });
}

export function projectVisiblePendingFollowUps(state: {
  inputs: readonly unknown[];
  activeRunId?: unknown;
  control?: { paused: boolean };
  preparation?: { state?: unknown };
}): PendingFollowUp[] {
  const rows = projectPendingFollowUps(state.inputs);
  if (!state.control?.paused && !state.activeRunId && state.preparation?.state !== 'preparation_failed') {
    const primaryIndex = rows.findIndex((row) => row.status === 'queued');
    if (primaryIndex >= 0) rows.splice(primaryIndex, 1);
  }
  return rows;
}

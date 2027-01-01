import type { MutableRefObject } from 'react';

import type { Attachment } from '@/features/chat/attachments/attachment-utils';
import type { ComposerReplyTarget } from '@/features/chat/reply/message-reply-utils';

// ── Thinking level ──────────────────────────────────────────────────

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'adaptive';

// ── Wire attachment (API payload shape) ─────────────────────────────

export interface WireAttachment {
  id?: string;
  type: string;
  mimeType?: string;
  data?: string;
  name?: string;
  size?: number;
  uri?: string;
  bucket?: string;
  path?: string;
  /** Recorder / client-known length (seconds). Helps WebMs that report NaN duration in `<audio>`. */
  durationSeconds?: number;
}

export interface ComposerContextRef {
  /** Stable identity for an explicit inline occurrence; absent for detached context. */
  refId?: string;
  kind: 'result' | 'note' | 'task' | 'file' | 'session' | 'browser_tab';
  sourceId: string;
  expectedVersion: string;
  title: string;
  fileKind?: 'file' | 'directory';
}

export interface ComposerAttachmentSummary {
  id: string;
  title: string;
}

export type WireContextRef = Pick<ComposerContextRef, 'refId' | 'kind' | 'sourceId' | 'expectedVersion'>;

export interface ComposerDispatchReceipt {
  clientSubmissionId: string;
  messageRenderKey?: string;
}

export interface ComposerSendOptions {
  /** Renderer monotonic time at the start of the composer send action. */
  submittedAt?: number;
  /** Fired immediately before the optimistic user row is inserted into the message list. */
  onDispatched?: (receipt: ComposerDispatchReceipt) => void;
  /** Optional message quote attached to this submission. */
  replyTo?: ComposerReplyTarget | null;
}

/** Identifies the accepted target when sending first creates a conversation. */
export interface ComposerSendAccepted {
  conversationId: string;
}

/** False rejects a submission without consuming the current composer draft. */
export type ComposerSendHandler = (
  text: string,
  attachments?: WireAttachment[],
  thinkingLevel?: string,
  contextRefs?: ComposerContextRef[],
  options?: ComposerSendOptions,
) => void | boolean | ComposerSendAccepted | Promise<void | boolean | ComposerSendAccepted>;

export const MAX_COMPOSER_CONTEXT_REFS = 5;

// ── Draft harvest result (shared by send / flush / interrupt) ───────

export interface ComposerDraft {
  thinkingLevel?: string;
  text: string;
  attachments: WireAttachment[];
  contextRefs: ComposerContextRef[];
  replyTo?: ComposerReplyTarget | null;
}

// ── Editor reset options ────────────────────────────────────────────

export interface ResetEditorOptions {
  /** Text to set after reset (default: empty). */
  nextText?: string;
  /** Where to place the caret (default: end of `nextText`). */
  caretOffset?: number;
  /** Optional selection end offset (when greater than `caretOffset`, selects that text range). */
  selectionEnd?: number;
  /** Focus the editor after reset (default: false). */
  focus?: boolean;
}

// ── Refs shared across hooks ────────────────────────────────────────

export interface ComposerSharedRefs {
  editorRef: MutableRefObject<HTMLDivElement | null>;
  valueRef: MutableRefObject<string>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  thinkingLevelRef: MutableRefObject<string>;
  busyRef: MutableRefObject<boolean>;
}

// ── Interpolation helper (used for notification templates) ──────────

export function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(params[key] ?? ''));
}

export type ComposerMode =
  | { kind: 'compose'; draft?: ComposerDraft }
  | { kind: 'editTurn'; turnId: string; draft?: ComposerDraft }
  | { kind: 'editFollowUp'; inputId: string; version: number };

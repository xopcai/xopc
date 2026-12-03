import type { MutableRefObject } from 'react';

import type { ComposerContextRef, ComposerSendHandler, ResetEditorOptions, WireAttachment } from '@/features/chat/composer/composer.types';
import { commitAcceptedSend } from './commit-accepted-send';
import type {
  PaletteItem,
  SkillPaletteItem,
  SlashRange,
} from '@/features/chat/palette/command-palette.types';

/**
 * Slash commands that mean "stop the current generation right now". When `runBusy`,
 * selecting one of these in the palette routes through `onAbort()` instead of either
 * sending immediately or queueing — queueing an abort is meaningless.
 *
 * Kept in sync with `src/chat-commands/builtins/session.ts` (`abortCommand` + its aliases).
 */
export const ABORT_CLASS_NAMES: ReadonlySet<string> = new Set(['abort', 'stop', 'cancel']);

function isExternalRuntimeCommandItem(item: PaletteItem): boolean {
  return item.kind === 'command' && item.id.startsWith('ext-cmd:');
}

function isAbortClassCommand(item: PaletteItem): boolean {
  if (item.kind !== 'command') return false;
  if (isExternalRuntimeCommandItem(item)) return false;
  if (ABORT_CLASS_NAMES.has(item.name.toLowerCase())) return true;
  for (const alias of item.aliases ?? []) {
    if (ABORT_CLASS_NAMES.has(alias.toLowerCase())) return true;
  }
  return false;
}

export interface PaletteApplyContext {
  slashRange: SlashRange | null;
  /** `sending || streaming` for the active session. */
  runBusy: boolean;
  /** Mirrors `chat-composer-input.tsx`'s `steerKbdBusy = runBusy || pendingFollowUpsCount > 0`. */
  pendingFollowUpsCount: number;
  /** Cap from `pending-follow-up.types.ts` (`MAX_PENDING_FOLLOW_UPS`). */
  maxPendingFollowUps: number;
  thinkingLevel: string;
  editor: {
    valueRef: MutableRefObject<string>;
    resetEditor: (opts?: ResetEditorOptions) => void;
  };
  attachments: { clearAttachments: () => void };
  contextRefs: {
    current: ComposerContextRef[];
    clear: () => void;
  };
  callbacks: {
    onSend: ComposerSendHandler;
    onUserTextCommitted?: (text: string, conversationId?: string) => void;
    /** Agent switch handler — wired by chat-page (writes localStorage + navigates to /chat/new). */
    onChatAgentChange?: (agentId: string) => void;
    /** Used when runBusy and command is `acceptsArgs=false` non-abort: queue as follow-up. */
    onAddPendingFollowUp?: (text: string, atts?: WireAttachment[], contextRefs?: ComposerContextRef[]) => void | Promise<void>;
    /** Used when runBusy and command is abort-class: stop the current generation. */
    onAbort?: () => void;
    onUnavailableSkill?: (item: SkillPaletteItem) => void;
    /** Opens the structured review launcher for the built-in `/review` command. */
    onReviewLauncher?: () => void;
    /** Opens the chat watch / schedule modal for the built-in `/watch` (`/schedule`) command. */
    onWatchLauncher?: () => void;
  };
}

export function replaceRange(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

/**
 * Insert an external runtime's leading `/<name> ` token when picked from a `/` or `@` range.
 * External runtimes only recognize slash commands/skills at offset 0, so mid-sentence picks
 * strip the active trigger range and prepend the leading token without losing the user's draft.
 */
export function applyExternalLeadingToken(
  wire: string,
  range: { start: number; end: number },
  insertText: string,
): { nextText: string; caretOffset: number } {
  if (range.start === 0) {
    const nextText = replaceRange(wire, range.start, range.end, insertText);
    return { nextText, caretOffset: insertText.length };
  }
  const before = wire.slice(0, range.start);
  const after = wire.slice(range.end);
  const spliced = before.endsWith(' ') && after.startsWith(' ')
    ? `${before}${after.slice(1)}`
    : `${before}${after}`;
  const trimmed = spliced.trimStart();
  const tokenLower = insertText.trimEnd().toLowerCase();
  const alreadyLeading =
    trimmed.toLowerCase() === tokenLower
    || trimmed.toLowerCase().startsWith(`${tokenLower} `);
  if (alreadyLeading) {
    return { nextText: spliced, caretOffset: Math.min(range.start, spliced.length) };
  }
  const nextText = trimmed ? `${insertText}${trimmed}` : insertText;
  const leadingTrimmedCount = spliced.length - trimmed.length;
  const adjustedCaret = insertText.length + Math.max(0, range.start - leadingTrimmedCount);
  return { nextText, caretOffset: Math.min(adjustedCaret, nextText.length) };
}

const applySkillItem = (
  item: Extract<PaletteItem, { kind: 'skill' }>,
  ctx: PaletteApplyContext,
) => {
  const range = ctx.slashRange;
  if (!range) return;
  if (item.availability.status !== 'available') {
    ctx.callbacks.onUnavailableSkill?.(item);
    return;
  }
  if (item.insertText) {
    const { nextText, caretOffset } = applyExternalLeadingToken(ctx.editor.valueRef.current, range, item.insertText);
    ctx.editor.resetEditor({ nextText, caretOffset, focus: true });
    return;
  }
  const insert = `/skill:${item.canonicalName} `;
  const next = replaceRange(ctx.editor.valueRef.current, range.start, range.end, insert);
  const pos = range.start + insert.length;
  ctx.editor.resetEditor({ nextText: next, caretOffset: pos, focus: true });
};

const applyCommandItem = (
  item: Extract<PaletteItem, { kind: 'command' }>,
  ctx: PaletteApplyContext,
) => {
  const range = ctx.slashRange;
  if (!range) return;
  // Slash commands only run at position 0 (parent filtered already; guard for safety).
  if (range.start !== 0) return;

  if (
    item.name.toLowerCase() === 'review' &&
    !isExternalRuntimeCommandItem(item) &&
    ctx.callbacks.onReviewLauncher &&
    !ctx.runBusy &&
    ctx.pendingFollowUpsCount === 0
  ) {
    const v = ctx.editor.valueRef.current;
    const next = v.slice(0, range.start) + v.slice(range.end);
    ctx.editor.resetEditor({ nextText: next, caretOffset: range.start, focus: true });
    ctx.callbacks.onReviewLauncher();
    return;
  }

  if (
    (item.name.toLowerCase() === 'watch' || item.name.toLowerCase() === 'schedule') &&
    !isExternalRuntimeCommandItem(item) &&
    ctx.callbacks.onWatchLauncher
  ) {
    const v = ctx.editor.valueRef.current;
    const after = v.slice(range.end).trim();
    if (!after) {
      const next = v.slice(0, range.start) + v.slice(range.end);
      ctx.editor.resetEditor({ nextText: next, caretOffset: range.start, focus: true });
      ctx.callbacks.onWatchLauncher();
      return;
    }
  }

  const accepts = item.acceptsArgs === true;

  // args=true: insert placeholder text only — same as a skill, runBusy is irrelevant.
  if (accepts) {
    const insert = `/${item.name} `;
    const next = replaceRange(ctx.editor.valueRef.current, range.start, range.end, insert);
    const pos = range.start + insert.length;
    ctx.editor.resetEditor({ nextText: next, caretOffset: pos, focus: true });
    return;
  }

  const cmd = `/${item.name}`;
  const streamLike = ctx.runBusy || ctx.pendingFollowUpsCount > 0;

  if (streamLike) {
    // Abort-class: stop the current generation. Do not queue; do not send a message.
    if (isAbortClassCommand(item)) {
      if (!ctx.callbacks.onAbort) return;
      ctx.callbacks.onAbort();
      const v = ctx.editor.valueRef.current;
      const next = v.slice(0, range.start) + v.slice(range.end);
      ctx.editor.resetEditor({ nextText: next, caretOffset: range.start });
      return;
    }
    // Queue commands that cannot take arguments until the current turn finishes.
    if (!ctx.callbacks.onAddPendingFollowUp) return;
    if (ctx.pendingFollowUpsCount >= ctx.maxPendingFollowUps) return;
    if (ctx.contextRefs.current.length) {
      void ctx.callbacks.onAddPendingFollowUp(cmd, undefined, ctx.contextRefs.current);
    } else {
      void ctx.callbacks.onAddPendingFollowUp(cmd, undefined);
    }
    ctx.callbacks.onUserTextCommitted?.(cmd);
    ctx.attachments.clearAttachments();
    ctx.contextRefs.clear();
    ctx.editor.resetEditor();
    return;
  }

  const result = ctx.contextRefs.current.length
    ? ctx.callbacks.onSend(cmd, undefined, ctx.thinkingLevel, ctx.contextRefs.current)
    : ctx.callbacks.onSend(cmd, undefined, ctx.thinkingLevel);
  commitAcceptedSend(result, (conversationId) => {
    if (conversationId === undefined) ctx.callbacks.onUserTextCommitted?.(cmd);
    else ctx.callbacks.onUserTextCommitted?.(cmd, conversationId);
    ctx.attachments.clearAttachments();
    ctx.contextRefs.clear();
    ctx.editor.resetEditor();
  });
};

const applyAgentItem = (
  item: Extract<PaletteItem, { kind: 'agent' }>,
  ctx: PaletteApplyContext,
) => {
  const range = ctx.slashRange;
  if (!range) return;
  // Agent switching is sentence-level; only at start of composer.
  if (range.start !== 0) return;
  if (!ctx.callbacks.onChatAgentChange) return;

  // Strip only the slash token. The composer stays mounted across agent navigation,
  // so the remaining draft, attachments, and context references are preserved.
  const v = ctx.editor.valueRef.current;
  const suffix = v.slice(range.end);
  const next = v.slice(0, range.start) + (suffix.startsWith(' ') ? suffix.slice(1) : suffix);
  ctx.editor.resetEditor({ nextText: next, caretOffset: range.start });
  ctx.callbacks.onChatAgentChange(item.agentId);
};

export function applyPaletteItem(item: PaletteItem, ctx: PaletteApplyContext): void {
  switch (item.kind) {
    case 'skill':
      applySkillItem(item, ctx);
      return;
    case 'command':
      applyCommandItem(item, ctx);
      return;
    case 'agent':
      applyAgentItem(item, ctx);
  }
}

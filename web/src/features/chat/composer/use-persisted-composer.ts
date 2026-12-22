import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { registerExternalIntakeReceiver } from './external-intake-receiver';
import { MAX_CHAT_ATTACHMENTS } from '../constants';
import { useGatewayStore } from '@/stores/gateway-store';
import { composerDraftStorage } from '../session/local-session-drafts';
import type { Attachment } from '../attachments/attachment-utils';
import type { ComposerContextRef, ComposerMode, ComposerDraft } from './composer.types';
import type { UseComposerEditorReturn } from './use-composer-editor';
import type { UseComposerAttachmentsReturn } from './use-composer-attachments';

export type SavedEditSession = { mode: ComposerMode; drafts: Record<string, ComposerDraft> };
type SavedComposer = { editSession?: SavedEditSession; text: string; attachments: Attachment[]; refs: ComposerContextRef[]; intakeReceipts?: string[] };
type ActiveDraft = {
  receipts: string[];
  scope: string;
  ready: boolean;
  dirty: boolean;
  observe: boolean;
  hasPersisted: boolean;
  lastPersisted?: SavedComposer;
  snapshot: SavedComposer;
  storage: ReturnType<typeof composerDraftStorage<SavedComposer>>;
};
const editModeIdentity = (mode?: ComposerMode) => mode?.kind === 'editTurn' ? `turn:${mode.turnId}`
  : mode?.kind === 'editFollowUp' ? `input:${mode.inputId}:${mode.version}` : 'compose';
const sameItems = <T,>(left: T[], right: T[]) => left.length === right.length && left.every((item, index) => item === right[index]);

function buildPersistedPayload(snapshot: SavedComposer, receipts: string[]): SavedComposer | undefined {
  const hasPayload = Boolean(
    snapshot.text
    || snapshot.attachments.length
    || snapshot.refs.length
    || (snapshot.editSession?.mode.kind !== undefined && snapshot.editSession.mode.kind !== 'compose'),
  );
  if (hasPayload) return { ...snapshot, intakeReceipts: receipts.slice() };
  if (receipts.length) return { text: '', attachments: [], refs: [], intakeReceipts: receipts.slice() };
  return undefined;
}

function samePersistedPayload(left: SavedComposer | undefined, right: SavedComposer | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.text === right.text
    && sameItems(left.attachments, right.attachments)
    && sameItems(left.refs, right.refs)
    && editModeIdentity(left.editSession?.mode) === editModeIdentity(right.editSession?.mode)
    && sameItems(left.intakeReceipts ?? [], right.intakeReceipts ?? []);
}

function persistEntryIfChanged(entry: ActiveDraft, snapshot: SavedComposer): void {
  const nextPayload = buildPersistedPayload(snapshot, entry.receipts);
  if (entry.hasPersisted && samePersistedPayload(entry.lastPersisted, nextPayload)) return;
  entry.hasPersisted = true;
  entry.lastPersisted = nextPayload;
  void enqueueWrite(entry.scope, () => entry.storage.write(nextPayload))
    .catch(error => { console.warn('Composer draft persistence failed', error); });
}

// A newly mounted composer must wait for the previous instance's queued writes.
const pendingWrites = new Map<string, Promise<void>>();

function enqueueWrite(scope: string, write: () => Promise<void>): Promise<void> {
  const previous = pendingWrites.get(scope) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(write);
  pendingWrites.set(scope, pending);
  const clear = () => {
    if (pendingWrites.get(scope) === pending) pendingWrites.delete(scope);
  };
  void pending.then(clear, clear);
  return pending;
}

/**
 * Move unsent composer text, attachments, and context refs from one session to another
 * (e.g. during cross-agent handoff) so users do not lose in-progress input.
 */
export async function transferComposerDraft(sourceId: string, targetId: string): Promise<boolean> {
  const from = sourceId.trim();
  const to = targetId.trim();
  if (!from || !to || from === to) return false;
  const identity = useGatewayStore.getState().conversationId;
  const sourceScope = identity ? JSON.stringify([identity, from]) : '';
  const pending = sourceScope ? pendingWrites.get(sourceScope) : undefined;
  if (pending) {
    await pending.catch(() => {});
  }
  const sourceStorage = composerDraftStorage<SavedComposer>(from);
  const saved = await sourceStorage.read().catch(() => undefined);
  if (!saved) return false;
  const hasPayload = Boolean(saved.text.trim() || saved.attachments.length > 0 || saved.refs.length > 0);
  if (!hasPayload) return false;
  await composerDraftStorage<SavedComposer>(to).write({
    text: saved.text,
    attachments: saved.attachments,
    refs: saved.refs,
  });
  await sourceStorage.write(undefined).catch(() => {});
  return true;
}

/** Pre-populate a newly created or forked conversation's composer draft before navigation. */
export async function seedComposerDraft(
  targetId: string,
  draft: { text: string; attachments?: Attachment[]; refs?: ComposerContextRef[] },
): Promise<void> {
  const to = targetId.trim();
  if (!to) return;
  const text = draft.text ?? '';
  const attachments = draft.attachments ?? [];
  const refs = draft.refs ?? [];
  if (!text.trim() && attachments.length === 0 && refs.length === 0) return;
  await composerDraftStorage<SavedComposer>(to).write({
    text,
    attachments,
    refs,
  });
}

/** Append files loaded asynchronously after the user switched away from the originating conversation. */
export async function appendAttachmentsToComposerDraft(
  conversationId: string,
  additions: Attachment[],
): Promise<boolean> {
  const target = conversationId.trim();
  if (!target || target === 'new' || additions.length === 0) return false;
  const identity = useGatewayStore.getState().conversationId;
  if (!identity) return false;
  const scope = JSON.stringify([identity, target]);
  let appended = false;
  await enqueueWrite(scope, async () => {
    const storage = composerDraftStorage<SavedComposer>(target);
    const saved = await storage.read().catch(() => undefined);
    const existing = Array.isArray(saved?.attachments) ? saved.attachments : [];
    const remaining = MAX_CHAT_ATTACHMENTS - existing.length;
    if (remaining <= 0) return;
    const deduped = additions
      .filter((item) => !item.id || !existing.some((savedItem) => savedItem.id === item.id))
      .slice(0, remaining);
    if (deduped.length === 0) return;
    appended = true;
    await storage.write({
      text: saved?.text ?? '',
      attachments: [...existing, ...deduped],
      refs: Array.isArray(saved?.refs) ? saved.refs : [],
      ...(saved?.editSession ? { editSession: saved.editSession } : {}),
      ...(saved?.intakeReceipts ? { intakeReceipts: saved.intakeReceipts } : {}),
    });
  }).catch((error) => {
    console.warn('Composer draft attachment append failed', error);
  });
  return appended;
}

export function usePersistedComposer(id: string | null | undefined, editor: UseComposerEditorReturn,
  attachments: UseComposerAttachmentsReturn, refs: ComposerContextRef[], setRefs: (refs: ComposerContextRef[]) => void,
  editSession?: { snapshot: () => SavedEditSession; restore: (saved: SavedEditSession) => void; ready?: () => void },
  unboundDraftKey?: string, getDraftHandoffTarget?: () => string | undefined,
  shouldPreserveUnboundDraft?: () => boolean): void {
  const editorIdentity = editModeIdentity(editSession?.snapshot().mode);
  const identity = useGatewayStore(state => state.conversationId);
  const storageId = id ?? (unboundDraftKey ? `unbound:${unboundDraftKey}` : null);
  const scope = identity && storageId ? JSON.stringify([identity, storageId]) : '';
  const current = useRef({ editor, attachments, refs, setRefs, editSession });
  current.current = { editor, attachments, refs, setRefs, editSession };
  const active = useRef<ActiveDraft | undefined>(undefined);
  const previousDraft = useRef<{
    identity: string | undefined;
    id: typeof id;
    unboundDraftKey?: string;
    storageId: string | null;
    scope: string;
  } | undefined>(undefined);
  const [hydration, setHydration] = useState(0);

  useLayoutEffect(() => {
    const previous = previousDraft.current;
    previousDraft.current = { identity, id, unboundDraftKey, storageId, scope };
    const isProjectHandoff = previous?.identity === identity && previous?.id === null
      && Boolean(id) && id === getDraftHandoffTarget?.();
    const isUnboundContextSwitch = previous?.identity === identity
      && previous?.id === null && id === null
      && previous?.unboundDraftKey !== unboundDraftKey
      && Boolean(shouldPreserveUnboundDraft?.());
    const draftChanged = previous && (previous.identity !== identity || previous.id !== id || previous.unboundDraftKey !== unboundDraftKey);
    const resetDraft = draftChanged && !isProjectHandoff && !isUnboundContextSwitch;
    if (previous?.id === null && previous.storageId && previous.scope && (isProjectHandoff || isUnboundContextSwitch)) {
      const previousStorage = composerDraftStorage<SavedComposer>(previous.storageId);
      void enqueueWrite(previous.scope, () => previousStorage.write(undefined))
        .catch(error => { console.warn('Composer draft cleanup failed', error); });
    }
    if (resetDraft) {
      current.current.editor.resetEditor();
      // Empty arrays are already cleared. Replacing them schedules another synchronous
      // render of the entire chat page before the virtual list can measure its tail.
      if (current.current.attachments.attachmentsRef.current.length) current.current.attachments.clearAttachments();
      if (current.current.refs.length) current.current.setRefs([]);
    }
    if (!scope || !storageId) { active.current = undefined; return; }
    const entry: ActiveDraft = { receipts: [], scope, ready: false, dirty: false, observe: false, hasPersisted: false,
      snapshot: {
        text: current.current.editor.valueRef.current,
        attachments: current.current.attachments.attachmentsRef.current,
        refs: resetDraft ? [] : current.current.refs,
        editSession: current.current.editSession?.snapshot(),
      },
      storage: composerDraftStorage<SavedComposer>(storageId) };
    active.current = entry;
    let loaded = false;
    const pendingWrite = pendingWrites.get(scope);
    const read = pendingWrite ? pendingWrite.catch(() => {}).then(() => entry.storage.read()) : entry.storage.read();
    void read.then(saved => {
      loaded = true;
      if (active.current !== entry) return;
      entry.receipts = saved?.intakeReceipts ?? [];
      const live = current.current;
      // Never replace text or attachments entered while IndexedDB was opening.
      if (saved && !entry.dirty && !live.editor.valueRef.current && !live.attachments.attachmentsRef.current.length && !live.refs.length) {
        const restoredText = saved.text ?? '';
        const restoredAttachments = Array.isArray(saved.attachments) ? saved.attachments : [];
        const restoredRefs = Array.isArray(saved.refs) ? saved.refs : [];
        const restoredSnapshot: SavedComposer = {
          text: restoredText,
          attachments: restoredAttachments,
          refs: restoredRefs,
          editSession: saved.editSession ?? live.editSession?.snapshot(),
        };
        entry.snapshot = restoredSnapshot;
        entry.hasPersisted = true;
        entry.lastPersisted = buildPersistedPayload(restoredSnapshot, entry.receipts);
        live.setRefs(restoredRefs);
        live.attachments.setAttachments(restoredAttachments);
        live.editor.resetEditor({ nextText: restoredText });
        if (saved.editSession) live.editSession?.restore(saved.editSession);
      } else if (!saved && !entry.dirty) {
        entry.hasPersisted = true;
        entry.lastPersisted = undefined;
      }
    }).catch(error => { console.warn('Composer draft restoration failed', error); })
      .finally(() => {
        if (active.current !== entry) return;
        entry.ready = loaded;
        if (loaded) current.current.editSession?.ready?.();
        setHydration(value => value + 1);
      });
    return () => {
      if (entry.ready || entry.dirty) {
        const live = current.current;
        persistEntryIfChanged(entry, {
          text: live.editor.valueRef.current,
          attachments: live.attachments.attachmentsRef.current,
          refs: live.refs,
          editSession: live.editSession?.snapshot(),
        });
      }
      if (active.current === entry) active.current = undefined;
    };
  }, [scope, storageId, id, identity, unboundDraftKey, getDraftHandoffTarget, shouldPreserveUnboundDraft]);

  useLayoutEffect(() => {
    const entry = active.current;
    if (!entry || entry.scope !== scope) return;
    if (!entry.observe) { entry.observe = true; return; }
    const snapshot = { text: editor.value, attachments: attachments.attachments, refs, editSession: current.current.editSession?.snapshot() };
    if (snapshot.text !== entry.snapshot.text || !sameItems(snapshot.attachments, entry.snapshot.attachments)
      || !sameItems(snapshot.refs, entry.snapshot.refs)
      || editModeIdentity(snapshot.editSession?.mode) !== editModeIdentity(entry.snapshot.editSession?.mode)) entry.dirty = true;
    entry.snapshot = snapshot;
  }, [scope, editor.value, attachments.attachments, refs, editorIdentity]);

  useEffect(() => {
    const entry = active.current;
    if (!entry || entry.scope !== scope || (!entry.ready && !entry.dirty)) return;
    const snapshot: SavedComposer = { text: editor.value, attachments: attachments.attachments, refs, editSession: current.current.editSession?.snapshot() };
    persistEntryIfChanged(entry, snapshot);
  }, [scope, hydration, editor.value, attachments.attachments, refs, editorIdentity]);

  useEffect(() => {
    const entry = active.current;
    if (!entry?.ready || !scope || !id) return;
    return registerExternalIntakeReceiver(scope, async (intakeId, incoming) => {
      await pendingWrites.get(scope)?.catch(() => {});
      if (active.current !== entry) throw new Error('Conversation changed. Please retry.');
      if (entry.receipts.includes(intakeId)) return;
      const live = current.current;
      const existing = live.attachments.attachmentsRef.current;
      const additions = incoming.filter(item => !existing.some(saved => saved.id === item.id));
      if (existing.length + additions.length > MAX_CHAT_ATTACHMENTS) throw new Error('A message supports at most 10 attachments. Remove attachments or choose another conversation.');
      live.attachments.setAttachments([...existing, ...additions]);
      entry.receipts.push(intakeId);
      try {
        const snapshot: SavedComposer = { text: live.editor.valueRef.current, attachments: live.attachments.attachmentsRef.current, refs: live.refs, intakeReceipts: entry.receipts.slice(), editSession: live.editSession?.snapshot() };
        await enqueueWrite(scope, () => entry.storage.write(snapshot));
        entry.hasPersisted = true;
        entry.lastPersisted = snapshot;
      } catch (error) {
        entry.receipts = entry.receipts.filter(id => id !== intakeId);
        throw error;
      }
    });
  }, [scope, id, hydration]);

}

import type { TuiDraftFileStore } from '../backends/embedded-drafts.js';
import type { TuiInboundAttachment } from '../tui-backend.js';

export interface ComposerDraftPayload {
  text: string;
  attachments: TuiInboundAttachment[];
}

export interface ComposerDraftControllerDeps {
  getConversationId: () => string;
  getText: () => string;
  setText: (text: string) => void;
  getAttachments: () => TuiInboundAttachment[];
  setAttachments: (attachments: TuiInboundAttachment[]) => void;
  onError: (message: string) => void;
  debounceMs?: number;
}

export interface ComposerDraftController {
  attachStore(store: TuiDraftFileStore<ComposerDraftPayload>): void;
  save(): void;
  scheduleSave(): void;
  restore(): void;
  cancelPendingSave(): void;
  flushAndDispose(): void;
}

/**
 * Manages debounced per-conversation composer draft persistence
 * (text + pending image attachments) across session switches and TUI exits.
 */
export function createComposerDraftController(
  deps: ComposerDraftControllerDeps,
): ComposerDraftController {
  const debounceMs = deps.debounceMs ?? 300;
  let store: TuiDraftFileStore<ComposerDraftPayload> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const save = () => {
    if (!store) return;
    try {
      const text = deps.getText();
      const attachments = deps.getAttachments();
      if (text || attachments.length) {
        store.save(deps.getConversationId(), { text, attachments });
      } else {
        store.remove(deps.getConversationId());
      }
    } catch (error) {
      deps.onError(`Draft could not be saved: ${String(error)}`);
    }
  };

  const scheduleSave = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, debounceMs);
  };

  const restore = () => {
    if (!store || deps.getText() || deps.getAttachments().length) return;
    try {
      const saved = store.read(deps.getConversationId());
      if (saved) {
        deps.setAttachments(saved.attachments);
        deps.setText(saved.text);
      }
    } catch (error) {
      deps.onError(`Draft could not be restored: ${String(error)}`);
    }
  };

  const cancelPendingSave = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const flushAndDispose = () => {
    cancelPendingSave();
    save();
  };

  return {
    attachStore: (nextStore) => {
      store = nextStore;
    },
    save,
    scheduleSave,
    restore,
    cancelPendingSave,
    flushAndDispose,
  };
}

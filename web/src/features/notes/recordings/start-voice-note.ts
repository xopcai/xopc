import { useLocaleStore } from '@/stores/locale-store';
import { createNote, deleteNote } from '../notes-api';
import type { NoteAudioCaptureMode } from './audio-capture-mixer';
import { useNoteRecorderStore } from './note-recorder-store';

export interface StartVoiceNoteOptions {
  projectId?: string;
  basePath?: string;
  mode?: NoteAudioCaptureMode;
  /**
   * When true, starts recording immediately in the global floating card without
   * navigating away from the current page (used by global Quick Capture / Electron menu).
   */
  floating?: boolean;
}

let inFlightStart: Promise<void> | null = null;

export async function createNoteAndStartRecording(
  navigate: (to: string) => void,
  projectIdOrOptions?: string | StartVoiceNoteOptions,
): Promise<void> {
  if (inFlightStart) return inFlightStart;

  const options: StartVoiceNoteOptions =
    typeof projectIdOrOptions === 'string'
      ? { projectId: projectIdOrOptions }
      : (projectIdOrOptions ?? {});

  const store = useNoteRecorderStore.getState();
  if (store.phase !== 'idle') {
    // Recording already active: reveal the global floating card instead of creating an empty orphan note.
    store.setDockMode('floating');
    store.setCompact(false);
    return;
  }

  const run = (async () => {
    const note = await createNote({
      markdown: '',
      kind: 'thought',
      projectId: options.projectId || undefined,
    });
    window.dispatchEvent(new CustomEvent('note-created', { detail: { noteId: note.id } }));

    const mode = options.mode ?? 'microphone';
    const language = useLocaleStore.getState().language === 'zh' ? 'zh' : 'en';

    if (!options.floating) {
      // Navigate immediately so the docked recorder bar mounts without flashing the floating card.
      const base = (options.basePath || '/notes').replace(/\/+$/, '');
      navigate(`${base}/${encodeURIComponent(note.id)}`);
    }

    const started = await store.start({
      noteId: note.id,
      noteTitle: note.title || null,
      mode,
      language,
      dockMode: options.floating ? 'floating' : 'docked',
    });

    if (options.floating && !started) {
      // Avoid leaving behind an empty unvisited note when floating start fails (e.g. permission denied).
      await deleteNote(note.id).catch(() => undefined);
      window.dispatchEvent(new CustomEvent('note-deleted', { detail: { noteId: note.id } }));
    }
  })();

  inFlightStart = run;
  try {
    await run;
  } finally {
    if (inFlightStart === run) {
      inFlightStart = null;
    }
  }
}

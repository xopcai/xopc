import { createNote } from '../notes-api';

export async function createNoteAndStartRecording(
  navigate: (to: string) => void,
  projectId?: string,
): Promise<void> {
  const note = await createNote({
    markdown: '',
    kind: 'thought',
    projectId: projectId || undefined,
  });
  window.dispatchEvent(new CustomEvent('note-created', { detail: { noteId: note.id } }));
  navigate(`/notes/${encodeURIComponent(note.id)}?record=1`);
}

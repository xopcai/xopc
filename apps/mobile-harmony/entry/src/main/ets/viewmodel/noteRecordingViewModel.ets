import { XopcNoteRecording } from '../model/noteRecording';
import { XopcNoteRecordingRepository } from '../repository/noteRecordingRepository';

export interface XopcPostRecordingSuggestion {
  id: string;
  labelKey: 'summarize' | 'extract_tasks' | 'merge_note' | 'ask_ai';
  prompt: string;
}

/** Builds calm post-recording AI chat suggestion prompts for the current language. */
export function buildPostRecordingSuggestions(zh: boolean): XopcPostRecordingSuggestion[] {
  if (zh) {
    return [
      { id: 'summarize', labelKey: 'summarize', prompt: '请根据这条笔记关联的录音内容，整理一份清晰的要点纪要。' },
      { id: 'extract_tasks', labelKey: 'extract_tasks', prompt: '请从录音内容中提取明确的待办事项和下一步行动。' },
      { id: 'merge_note', labelKey: 'merge_note', prompt: '请结合我当前的笔记内容与录音转写，帮我整理并补充进笔记中。' },
      { id: 'ask_ai', labelKey: 'ask_ai', prompt: '' },
    ];
  }
  return [
    { id: 'summarize', labelKey: 'summarize', prompt: 'Summarize the key takeaways from the voice recording(s) attached to this note.' },
    { id: 'extract_tasks', labelKey: 'extract_tasks', prompt: 'Extract clear action items and next steps from the voice recording(s) on this note.' },
    { id: 'merge_note', labelKey: 'merge_note', prompt: 'Merge the main points from the voice recording(s) cleanly into my current note.' },
    { id: 'ask_ai', labelKey: 'ask_ai', prompt: '' },
  ];
}

/** ViewModel managing 0..N multi-clip recordings attached to a unified note. */
@ObservedV2
export class XopcNoteRecordingViewModel {
  @Trace noteId: string = '';
  @Trace recordings: XopcNoteRecording[] = [];
  @Trace loading: boolean = false;
  @Trace deletingId: string = '';
  @Trace error: string = '';
  @Trace postRecordingClipId: string = '';

  private repository: XopcNoteRecordingRepository;
  private generation: number = 0;

  constructor(repository: XopcNoteRecordingRepository = new XopcNoteRecordingRepository()) {
    this.repository = repository;
  }

  get postRecordingClip(): XopcNoteRecording | undefined {
    if (!this.postRecordingClipId) return undefined;
    return this.recordings.find((item: XopcNoteRecording): boolean => item.id === this.postRecordingClipId);
  }

  get hasTranscript(): boolean {
    return this.recordings.some((item: XopcNoteRecording): boolean =>
      item.transcriptText.trim().length > 0 || item.segments.length > 0);
  }

  get totalDurationMs(): number {
    let total = 0;
    for (const item of this.recordings) total += Math.max(0, item.durationMs);
    return total;
  }

  async load(noteId: string): Promise<void> {
    if (!noteId || noteId.startsWith('local:')) {
      this.clear();
      return;
    }
    const generation = ++this.generation;
    const switched = this.noteId !== noteId;
    this.noteId = noteId;
    if (switched) {
      this.recordings = [];
      this.postRecordingClipId = '';
    }
    this.loading = true;
    this.error = '';
    try {
      const list = await this.repository.list(noteId);
      if (generation !== this.generation || this.noteId !== noteId) return;
      this.recordings = this.sorted(list);
      if (this.postRecordingClipId && !this.recordings.some((item: XopcNoteRecording): boolean => item.id === this.postRecordingClipId)) {
        this.postRecordingClipId = '';
      }
    } catch (caught) {
      if (generation === this.generation) {
        this.error = (caught as Error).message || 'NOTE_RECORDINGS_LOAD_FAILED';
      }
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  onRecordingFinished(recording: XopcNoteRecording): void {
    if (!recording?.id || recording.noteId !== this.noteId) return;
    const filtered = this.recordings.filter((item: XopcNoteRecording): boolean => item.id !== recording.id);
    this.recordings = this.sorted(filtered.concat([recording]));
    this.postRecordingClipId = recording.id;
    this.error = '';
  }

  async deleteRecording(recordingId: string): Promise<boolean> {
    if (!this.noteId || !recordingId || this.deletingId) return false;
    const noteId = this.noteId;
    this.deletingId = recordingId;
    this.error = '';
    try {
      const deleted = await this.repository.remove(noteId, recordingId);
      if (deleted && this.noteId === noteId) {
        this.recordings = this.recordings.filter((item: XopcNoteRecording): boolean => item.id !== recordingId);
        if (this.postRecordingClipId === recordingId) this.postRecordingClipId = '';
      }
      return deleted;
    } catch (caught) {
      this.error = (caught as Error).message || 'NOTE_RECORDING_DELETE_FAILED';
      return false;
    } finally {
      if (this.deletingId === recordingId) this.deletingId = '';
    }
  }

  dismissSuggestions(): void {
    this.postRecordingClipId = '';
  }

  clear(): void {
    this.generation++;
    this.noteId = '';
    this.recordings = [];
    this.loading = false;
    this.deletingId = '';
    this.error = '';
    this.postRecordingClipId = '';
  }

  private sorted(items: XopcNoteRecording[]): XopcNoteRecording[] {
    return items.slice().sort((a: XopcNoteRecording, b: XopcNoteRecording): number => a.clipIndex - b.clipIndex);
  }
}

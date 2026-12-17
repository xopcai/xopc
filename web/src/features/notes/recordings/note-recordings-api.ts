import type {
  NoteRecording,
  NoteRecordingSegment,
  NoteRecordingSource,
  NoteRecordingsListResponse,
  NoteRecordingStreamTicketResponse,
} from '@xopcai/gateway-contract';

import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type {
  NoteRecording,
  NoteRecordingSegment,
  NoteRecordingSource,
  NoteRecordingsListResponse,
  NoteRecordingStreamTicketResponse,
};

export async function listNoteRecordings(noteId: string): Promise<NoteRecording[]> {
  const data = await fetchJson<NoteRecordingsListResponse>(
    apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings`),
  );
  return data.recordings ?? [];
}

export async function startNoteRecording(
  noteId: string,
  input: { source?: NoteRecordingSource; language?: string; recordedAt?: number } = {},
): Promise<NoteRecording> {
  return fetchJson<NoteRecording>(
    apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings`),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function issueNoteRecordingStreamTicket(
  noteId: string,
  recordingId: string,
  input: { language?: string } = {},
): Promise<NoteRecordingStreamTicketResponse> {
  return fetchJson<NoteRecordingStreamTicketResponse>(
    apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}/stream-ticket`),
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function finishNoteRecording(
  noteId: string,
  recordingId: string,
  input: {
    audioBlob?: Blob | null;
    liveInterrupted?: boolean;
    fileName?: string;
    durationMs?: number;
    transcriptText?: string;
    language?: string;
    segments?: NoteRecordingSegment[];
  },
): Promise<NoteRecording> {
  const url = apiUrl(
    `/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}/finish`,
  );

  if (input.audioBlob && input.audioBlob.size > 0) {
    const form = new FormData();
    form.append('file', input.audioBlob, input.fileName || 'recording.webm');
    if (input.liveInterrupted) form.append('liveInterrupted', 'true');
    if (input.durationMs !== undefined) form.append('durationMs', String(Math.round(input.durationMs)));
    if (input.transcriptText !== undefined) form.append('transcriptText', input.transcriptText);
    if (input.language) form.append('language', input.language);
    if (input.segments?.length) form.append('segmentsJson', JSON.stringify(input.segments));
    const response = await apiFetch(url, { method: 'POST', body: form });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(detail || `Failed to finish recording (${response.status})`);
    }
    return (await response.json()) as NoteRecording;
  }

  return fetchJson<NoteRecording>(url, {
    method: 'POST',
    body: JSON.stringify({
      ...(input.durationMs !== undefined ? { durationMs: Math.round(input.durationMs) } : {}),
      ...(input.transcriptText !== undefined ? { transcriptText: input.transcriptText } : {}),
      ...(input.language ? { language: input.language } : {}),
      ...(input.segments?.length ? { segments: input.segments } : {}),
    }),
  });
}

export async function retryNoteTranscription(noteId: string, recordingId: string): Promise<NoteRecording> {
  return fetchJson<NoteRecording>(
    apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}/finish`),
    { method: 'POST', body: JSON.stringify({ retryTranscription: true }) },
  );
}

export async function deleteNoteRecording(noteId: string, recordingId: string): Promise<void> {
  await fetchJson<{ deleted: true }>(
    apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}`),
    { method: 'DELETE' },
  );
}

export function noteRecordingAudioUrl(noteId: string, recordingId: string): string {
  return apiUrl(`/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}/audio`);
}

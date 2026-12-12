import { http } from '@kit.NetworkKit';
import {
  XopcNoteRecording,
  XopcNoteRecordingDeleteResponse,
  XopcNoteRecordingFinishInput,
  XopcNoteRecordingsListResponse,
  XopcNoteRecordingStreamTicket,
} from '../model/noteRecording';
import { gatewaySession } from '../service/gatewaySession';
import { signedHttpRequest } from '../service/requestProof';
import { XopcHttpError } from '../service/transport';

interface XopcStartRecordingBody {
  source: 'mobile';
  language?: string;
  recordedAt?: number;
}

interface XopcStreamTicketBody {
  language?: string;
}

interface XopcFinishRecordingJsonBody {
  durationMs: number;
  transcriptText?: string;
  language?: string;
  segments?: Object[];
}

interface XopcRecordingHeaders {
  Authorization: string;
  'Content-Type'?: string;
}

const MAX_RECORDING_AUDIO_DOWNLOAD_BYTES: number = 32 * 1024 * 1024;

/** Gateway client for the multi-clip /api/notes/:noteId/recordings protocol. */
export class XopcNoteRecordingRepository {
  async list(noteId: string): Promise<XopcNoteRecording[]> {
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings';
    const response = JSON.parse(await gatewaySession.request(path)) as XopcNoteRecordingsListResponse;
    if (!Array.isArray(response.recordings)) throw new Error('INVALID_NOTE_RECORDINGS');
    return response.recordings;
  }

  async start(noteId: string, language?: string, recordedAt?: number): Promise<XopcNoteRecording> {
    const body: XopcStartRecordingBody = { source: 'mobile' };
    if (language && language.trim()) body.language = language.trim();
    if (recordedAt !== undefined) body.recordedAt = Math.round(recordedAt);
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings';
    const recording = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as XopcNoteRecording;
    if (!recording?.id || !recording.noteId) throw new Error('INVALID_NOTE_RECORDING');
    return recording;
  }

  async streamTicket(noteId: string, recordingId: string, language?: string): Promise<XopcNoteRecordingStreamTicket> {
    const body: XopcStreamTicketBody = {};
    if (language && language.trim()) body.language = language.trim();
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings/' + encodeURIComponent(recordingId) + '/stream-ticket';
    const ticket = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as XopcNoteRecordingStreamTicket;
    if (!ticket?.ticket || !ticket.wsPath || !ticket.protocol || !ticket.capabilities) {
      throw new Error('INVALID_RECORDING_STREAM_TICKET');
    }
    return ticket;
  }

  async finish(noteId: string, recordingId: string, input: XopcNoteRecordingFinishInput): Promise<XopcNoteRecording> {
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings/' + encodeURIComponent(recordingId) + '/finish';
    const durationMs = Math.max(0, Math.round(input.durationMs));
    if (input.wav && input.wav.byteLength > 0) {
      const revision = gatewaySession.connectionRevision();
      const auth = await gatewaySession.transferAuth();
      gatewaySession.assertConnection(revision);
      const request = http.createHttp();
      const data = input.wav.buffer.slice(input.wav.byteOffset, input.wav.byteOffset + input.wav.byteLength);
      const parts: http.MultiFormData[] = [
        {
          name: 'file',
          contentType: input.mimeType ?? 'audio/wav',
          remoteFileName: input.fileName ?? ('clip-' + recordingId + '.wav'),
          data,
        },
        { name: 'durationMs', contentType: 'text/plain', data: durationMs.toString() },
      ];
      if (input.transcriptText !== undefined) {
        parts.push({ name: 'transcriptText', contentType: 'text/plain', data: input.transcriptText });
      }
      if (input.language && input.language.trim()) {
        parts.push({ name: 'language', contentType: 'text/plain', data: input.language.trim() });
      }
      if (input.segments && input.segments.length > 0) {
        parts.push({ name: 'segmentsJson', contentType: 'application/json', data: JSON.stringify(input.segments) });
      }
      const headers: XopcRecordingHeaders = {
        Authorization: 'Bearer ' + auth.token,
        'Content-Type': 'multipart/form-data',
      };
      try {
        const response = await signedHttpRequest(request, auth.origin + path, {
          method: http.RequestMethod.POST,
          header: headers,
          expectDataType: http.HttpDataType.STRING,
          multiFormDataList: parts,
          maxRedirects: 0,
          connectTimeout: 10000,
          readTimeout: 90000,
          usingCache: false,
        });
        gatewaySession.assertConnection(revision);
        if (response.responseCode !== 200) throw new XopcHttpError(response.responseCode);
        const recording = JSON.parse(response.result as string) as XopcNoteRecording;
        if (!recording?.id) throw new Error('INVALID_NOTE_RECORDING');
        return recording;
      } finally {
        request.destroy();
      }
    }

    const body: XopcFinishRecordingJsonBody = { durationMs };
    if (input.transcriptText !== undefined) body.transcriptText = input.transcriptText;
    if (input.language && input.language.trim()) body.language = input.language.trim();
    if (input.segments && input.segments.length > 0) body.segments = input.segments as Object[];
    const recording = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as XopcNoteRecording;
    if (!recording?.id) throw new Error('INVALID_NOTE_RECORDING');
    return recording;
  }

  async audio(noteId: string, recordingId: string): Promise<ArrayBuffer> {
    const revision = gatewaySession.connectionRevision();
    const auth = await gatewaySession.transferAuth();
    gatewaySession.assertConnection(revision);
    const request = http.createHttp();
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings/' + encodeURIComponent(recordingId) + '/audio';
    const headers: XopcRecordingHeaders = { Authorization: 'Bearer ' + auth.token };
    try {
      const response = await signedHttpRequest(request, auth.origin + path, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        maxLimit: MAX_RECORDING_AUDIO_DOWNLOAD_BYTES,
        maxRedirects: 0,
        connectTimeout: 10000,
        readTimeout: 60000,
        usingCache: false,
      });
      gatewaySession.assertConnection(revision);
      if (response.responseCode !== 200 && response.responseCode !== 206) throw new XopcHttpError(response.responseCode);
      return response.result as ArrayBuffer;
    } finally {
      request.destroy();
    }
  }

  async remove(noteId: string, recordingId: string): Promise<boolean> {
    const path = '/api/notes/' + encodeURIComponent(noteId) + '/recordings/' + encodeURIComponent(recordingId);
    const response = JSON.parse(await gatewaySession.request(path, 'DELETE')) as XopcNoteRecordingDeleteResponse;
    return !!response?.deleted;
  }
}

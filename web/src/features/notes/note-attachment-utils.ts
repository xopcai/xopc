import type { NoteAttachment } from './notes-api';

const AUDIO_EXT_RE = /\.(mp3|m4a|wav|ogg|webm|aac|flac|opus)$/i;
const FILE_EXT_RE = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|tsv|txt|md|json|yaml|yml|xml|zip|tar|gz|7z|rar|html|js|ts|py|sql)$/i;
const ALT_WIDTH_SUFFIX_RE = /\|(\d{2,4})$/;

export function isLikelyAudioAttachment(attachment: NoteAttachment | undefined, label?: string): boolean {
  if (attachment) {
    return attachment.type === 'audio' || attachment.mimeType.toLowerCase().startsWith('audio/');
  }
  const text = (label ?? '').trim();
  if (!text) return true;
  if (AUDIO_EXT_RE.test(text)) return true;
  if (FILE_EXT_RE.test(text)) return false;
  if (/🎤|🎧|voice|audio|memo|录音|语音|\b\d+:\d{2}\b/i.test(text)) return true;
  return !text.includes('.');
}

export function splitImageAltAndWidth(rawAlt: string | null | undefined): { alt: string; width: number | null } {
  const value = rawAlt ?? '';
  const match = ALT_WIDTH_SUFFIX_RE.exec(value);
  if (!match) return { alt: value, width: null };
  const parsed = Number.parseInt(match[1], 10);
  return {
    alt: value.slice(0, match.index),
    width: Number.isFinite(parsed) && parsed >= 60 ? parsed : null,
  };
}

import { capabilityText } from '../common/capabilityText';
import { XopcVoiceRecordingDestination } from '../common/voiceRecordingGesture';
import { XopcArtifact, XopcChatRow, XopcHistoryMedia } from '../model/chat';

export interface XopcChatReadingAnchor {
  rowId: string;
  offset: number;
}

export interface XopcChatMessageMenuAction {
  id: string;
  label: Resource;
  symbol: Resource;
  enabled: boolean;
}

export interface XopcGeneratedMediaReply {
  replyId: string;
}

export function chatVoiceDurationText(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return minutes + ':' + seconds;
}

export function chatVoiceHoldHint(
  voiceFinishing: boolean,
  voiceHeld: boolean,
  voiceBusy: boolean,
  voiceState: string,
  destination: XopcVoiceRecordingDestination,
): ResourceStr {
  if (voiceFinishing || (!voiceHeld && voiceBusy)) return $r('app.string.voice_working');
  if (voiceState === 'preparing') return $r('app.string.voice_preparing');
  if (destination === 'cancel') return $r('app.string.voice_release_cancel');
  if (destination === 'text') return $r('app.string.voice_release_text');
  if (voiceState === 'recording') return $r('app.string.voice_release_send');
  return $r('app.string.voice_hold_to_speak');
}

export function chatMessageSearchContent(
  row: XopcChatRow,
  category: string,
  skillLabels: Map<string, string>,
): string {
  if (category === 'files' || category === 'images') {
    const images = category === 'images';
    const names = (row.media ?? [])
      .filter((media: XopcHistoryMedia): boolean => media.mimeType.startsWith('image/') === images)
      .map((media: XopcHistoryMedia): string => media.name);
    const artifacts = (row.outcome?.deliverables ?? [])
      .filter((artifact: XopcArtifact): boolean =>
        artifact.kind !== 'site' && (!!artifact.mimeType?.startsWith('image/') || artifact.kind === 'image') === images)
      .map((artifact: XopcArtifact): string => artifact.title);
    return names.concat(artifacts).join('\n');
  }
  if (category === 'links') {
    const links: string[] = row.text.match(/https?:\/\/[^\s<>]+/gi) ?? [];
    const artifacts = (row.outcome?.deliverables ?? [])
      .map((artifact: XopcArtifact): string => artifact.shareUrl ?? artifact.uri ?? '')
      .filter((url: string): boolean => /^https?:\/\//i.test(url));
    return links.concat(artifacts).join('\n');
  }
  return row.role === 'user' ? capabilityText(row.text, skillLabels).text : row.text;
}

export function chatMessageSearchMatches(
  row: XopcChatRow,
  category: string,
  searchQuery: string,
  skillLabels: Map<string, string>,
): boolean {
  const text = chatMessageSearchContent(row, category, skillLabels);
  const query = searchQuery.trim().toLowerCase();
  return !!text && (query ? text.toLowerCase().includes(query) : category !== 'messages');
}

export function chatMessageSearchCategoryLabel(category: string, isChinese: boolean): string {
  if (category === 'files') return isChinese ? '文件' : 'Files';
  if (category === 'links') return isChinese ? '链接' : 'Links';
  if (category === 'images') return isChinese ? '图片' : 'Images';
  return isChinese ? '消息' : 'Messages';
}

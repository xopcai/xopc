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

export interface XopcSearchHighlightSegment {
  text: string;
  matched: boolean;
}

export interface XopcSearchImageTile {
  key: string;
  row: XopcChatRow;
  label: string;
  media?: XopcHistoryMedia;
}

export function chatSearchHighlightSegments(text: string, rawQuery: string): XopcSearchHighlightSegment[] {
  const needle = rawQuery.trim();
  if (!needle) return [{ text, matched: false }];
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const segments: XopcSearchHighlightSegment[] = [];
  let cursor = 0;
  let matches = 0;
  while (cursor < text.length && matches < 24) {
    const idx = lowerText.indexOf(lowerNeedle, cursor);
    if (idx < 0) break;
    if (idx > cursor) segments.push({ text: text.slice(cursor, idx), matched: false });
    segments.push({ text: text.slice(idx, idx + needle.length), matched: true });
    cursor = idx + needle.length;
    matches++;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), matched: false });
  return segments.length ? segments : [{ text, matched: false }];
}

export function chatMessageSearchImageTiles(rows: XopcChatRow[], rawQuery: string): XopcSearchImageTile[] {
  const needle = rawQuery.trim().toLowerCase();
  const tiles: XopcSearchImageTile[] = [];
  for (const row of rows) {
    const seenUris = new Set<string>();
    const mediaImages = (row.media ?? []).filter((media: XopcHistoryMedia): boolean =>
      media.mimeType.startsWith('image/') && (!needle || media.name.toLowerCase().includes(needle)));
    for (let i = 0; i < mediaImages.length; i++) {
      const media = mediaImages[i];
      if (media.uri) seenUris.add(media.uri);
      tiles.push({
        key: row.id + ':media:' + (media.id || i.toString()),
        row,
        label: media.name,
        media,
      });
    }
    const artifactImages = (row.outcome?.deliverables ?? []).filter((artifact: XopcArtifact): boolean =>
      artifact.kind !== 'site'
        && (!!artifact.mimeType?.startsWith('image/') || artifact.kind === 'image')
        && (!needle || artifact.title.toLowerCase().includes(needle))
        && (!artifact.uri || !seenUris.has(artifact.uri)));
    for (let i = 0; i < artifactImages.length; i++) {
      const artifact = artifactImages[i];
      if (artifact.uri) seenUris.add(artifact.uri);
      const artifactMedia: XopcHistoryMedia | undefined = artifact.uri ? {
        id: artifact.artifactId || (row.id + ':artifact:' + i.toString()),
        name: artifact.title,
        type: 'image',
        mimeType: artifact.mimeType || 'image/png',
        size: 0,
        uri: artifact.uri,
      } : undefined;
      tiles.push({
        key: row.id + ':artifact:' + (artifact.artifactId || i.toString()),
        row,
        label: artifact.title,
        media: artifactMedia,
      });
    }
  }
  return tiles;
}

export function chatMessageSearchCategoryLabel(category: string, isChinese: boolean): string {
  if (category === 'files') return isChinese ? '文件' : 'Files';
  if (category === 'links') return isChinese ? '链接' : 'Links';
  if (category === 'images') return isChinese ? '图片' : 'Images';
  return isChinese ? '消息' : 'Messages';
}

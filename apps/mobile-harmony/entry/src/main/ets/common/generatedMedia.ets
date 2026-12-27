import { XopcChatRow } from '../model/chat';
import { XopcGeneratedMediaCard, XopcGeneratedMediaItem, XopcGeneratedMediaKind, XopcGeneratedMediaJobs } from '../model/generatedMedia';

export function generatedMediaPath(kind: XopcGeneratedMediaKind, conversationId: string): string {
  return '/api/' + kind + '-generation/sessions/' + encodeURIComponent(conversationId) + '/jobs';
}

export function generatedImagePath(conversationId: string, jobId: string, index: number): string {
  return generatedMediaPath('image', conversationId) + '/' + encodeURIComponent(jobId) + '/images/' + index;
}

export function generatedMediaCards(kind: XopcGeneratedMediaKind, response: XopcGeneratedMediaJobs): XopcGeneratedMediaCard[] {
  const cards = response.jobs.filter(item => kind === 'music' || kind === 'image' || item.transcriptId === response.transcriptId)
    .map((item): XopcGeneratedMediaCard => ({ kind, item, draft: false, canConfirm: false }));
  const draft = response.draft;
  if (kind === 'video' && draft && !cards.some((card: XopcGeneratedMediaCard): boolean => card.item.id === draft.id)) {
    cards.push({ kind, item: draft, draft: true,
      canConfirm: response.configured === true && !!response.modelRef && draft.modelRef === response.modelRef });
  }
  return cards;
}

export function isGeneratedMediaInProgress(item: XopcGeneratedMediaItem): boolean {
  return ['queued', 'submitting', 'submitted', 'running', 'saving'].includes(item.state ?? '');
}

export function generatedMediaByReply(cards: XopcGeneratedMediaCard[], rows: XopcChatRow[],
  requireReply: boolean = false): Map<string, XopcGeneratedMediaCard[]> {
  const anchors = new Map<string, string>();
  for (const row of rows) {
    if (row.role !== 'assistant') continue;
    for (const id of row.generatedMediaIds ?? []) {
      if (!anchors.has(id)) anchors.set(id, row.id);
    }
  }
  const groups = new Map<string, XopcGeneratedMediaCard[]>();
  for (const card of cards) {
    const anchor = anchors.get(card.item.id);
    // History is paginated. Older generated media should reappear only when its reply is loaded.
    if (!anchor && (requireReply || !isGeneratedMediaInProgress(card.item))) continue;
    const id = anchor ?? '';
    const group = groups.get(id) ?? [];
    group.push(card);
    groups.set(id, group);
  }
  return groups;
}

export const MICRO_PER_CREDIT = 10_000;

export function formatGeneratedMediaCreditEstimate(creditMicro: number, zh: boolean): string {
  const safeMicro = Number.isFinite(creditMicro) && creditMicro > 0 ? creditMicro : 0;
  const credits = (safeMicro / MICRO_PER_CREDIT).toFixed(2);
  return zh ? '预估 ' + credits + ' 积分' : 'Estimated ' + credits + ' credits';
}

export function generatedMediaTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return Math.floor(total / 60).toString() + ':' + (total % 60).toString().padStart(2, '0');
}

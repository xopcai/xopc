import { isHostedShareAuth401 } from '../common/protocol';
import { gatewaySession } from './gatewaySession';
import {
  XopcHostedNotePublicationEnvelope, XopcHostedPublicationKind, XopcHostedPublicationListEnvelope, XopcHostedPublicationRecord,
  XopcSessionSharePreview, XopcSessionSharePreviewEnvelope, XopcShareItem, XopcShareKind, XopcShareListEnvelope,
  XopcShareListResult, XopcShareResult, XopcShareResultEnvelope
} from '../model/share';

interface XopcNoteShareRequest { expectedNoteVersion: number; ttlMs: number; }
interface XopcSessionShareRequest {
  expectedTranscriptId: string;
  expectedCutoffSeq: number;
  expectedMetadataUpdatedAt: string;
  ttlMs: number;
  maxViews: number | null;
  includeToolActivities: boolean;
  attachmentIds: string[];
}
interface XopcShareRenewRequest { ttlMs: number; }
interface XopcLocalShareExtendRequest { extendTtlMs: number; }
interface XopcHttpLikeError { status?: number; body?: string; }

function readHttpErrorStatus(error: Object): number {
  const candidate = error as XopcHttpLikeError;
  return typeof candidate.status === 'number' ? candidate.status : 0;
}

function readHttpErrorBody(error: Object): string {
  const candidate = error as XopcHttpLikeError;
  return typeof candidate.body === 'string' ? candidate.body : '';
}

export function validShareUrl(value: string | undefined | null): boolean {
  return !!value && (value.startsWith('https://') || value.startsWith('http://'));
}

function validateShare(result: XopcShareResult): XopcShareResult {
  if (!result?.id || !validShareUrl(result.shareUrl)
    || !['public', 'tailnet', 'lan', 'local-only'].includes(result.reachability)) {
    throw new Error('INVALID_SHARE_RESPONSE');
  }
  return result;
}

function mapHostedKind(kind: XopcHostedPublicationKind): XopcShareKind {
  if (kind === 'note_document') return 'note';
  if (kind === 'session_document') return 'session';
  if (kind === 'static_site') return 'site';
  if (kind === 'living_space') return 'living_space';
  return 'file_artifact';
}

function mapHostedPublicationToItem(pub: XopcHostedPublicationRecord): XopcShareItem {
  const expiresMs = Date.parse(pub.expiresAt);
  const expired = Number.isFinite(expiresMs) ? Date.now() >= expiresMs : false;
  return {
    id: pub.id,
    kind: mapHostedKind(pub.kind),
    fileName: pub.title || pub.id,
    shareUrl: pub.shareUrl ?? '',
    lanUrl: null,
    reachability: 'public',
    reachabilityHint: null,
    createdAt: pub.createdAt,
    expiresAt: pub.expiresAt,
    viewCount: pub.viewCount,
    maxViews: pub.maxViews ?? null,
    revoked: pub.status === 'revoked' || pub.status === 'suspended',
    expired,
    description: pub.description ?? null,
    snapshotRevision: pub.revision ?? undefined,
    hosted: true,
  };
}

function mapLocalShareToItem(item: XopcShareItem): XopcShareItem {
  return {
    id: item.id,
    kind: item.kind,
    fileName: item.fileName || item.id,
    shareUrl: item.shareUrl ?? '',
    lanUrl: item.lanUrl ?? null,
    reachability: item.reachability,
    reachabilityHint: item.reachabilityHint ?? null,
    createdAt: item.createdAt,
    expiresAt: item.expiresAt,
    downloadCount: item.downloadCount,
    viewCount: item.viewCount,
    maxViews: item.maxViews ?? null,
    revoked: item.revoked,
    expired: item.expired,
    description: item.description ?? null,
    workspaceRelativePath: item.workspaceRelativePath,
    sourceVersion: item.sourceVersion,
    snapshotRevision: item.snapshotRevision,
    messageCount: item.messageCount,
    attachmentCount: item.attachmentCount,
    hosted: false,
  };
}

export class XopcShareService {
  isCloudSession(): boolean {
    return typeof gatewaySession.isCloudSession === 'function' && gatewaySession.isCloudSession();
  }

  async list(): Promise<XopcShareItem[]> {
    const result = await this.listWithStatus();
    return result.items;
  }

  async listWithStatus(): Promise<XopcShareListResult> {
    let hostedConnected = true;
    let hostedItems: XopcShareItem[] = [];
    try {
      const envelope = JSON.parse(await gatewaySession.request('/api/hosted-publications')) as XopcHostedPublicationListEnvelope;
      if (!envelope.ok || !Array.isArray(envelope.payload?.publications)) throw new Error('INVALID_SHARE_LIST');
      hostedItems = envelope.payload.publications
        .filter((item: XopcHostedPublicationRecord): boolean => !!item?.id)
        .map(mapHostedPublicationToItem);
    } catch (error) {
      const errObj = error as Object;
      if (isHostedShareAuth401(readHttpErrorStatus(errObj), readHttpErrorBody(errObj))) {
        hostedConnected = false;
        hostedItems = [];
      } else {
        throw error as Error;
      }
    }

    let localItems: XopcShareItem[] = [];
    if (!this.isCloudSession()) {
      try {
        const localEnvelope = JSON.parse(await gatewaySession.request('/api/shares')) as XopcShareListEnvelope;
        if (localEnvelope.ok && Array.isArray(localEnvelope.payload?.shares)) {
          localItems = localEnvelope.payload.shares
            .filter((item: XopcShareItem): boolean => !!item?.id)
            .map(mapLocalShareToItem);
        }
      } catch (error) {
        const status = readHttpErrorStatus(error as Object);
        if (status !== 403 && status !== 404 && status !== 501) {
          throw error as Error;
        }
      }
    }

    const seen = new Set<string>();
    const merged: XopcShareItem[] = [];
    for (let i = 0; i < hostedItems.length; i++) {
      const item = hostedItems[i];
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    for (let i = 0; i < localItems.length; i++) {
      const item = localItems[i];
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    return { items: merged, hostedConnected };
  }

  async revoke(id: string, hosted: boolean = true): Promise<void> {
    if (!id) throw new Error('INVALID_SHARE_ID');
    const path = hosted ? '/api/hosted-publications/' + encodeURIComponent(id) : '/api/shares/' + encodeURIComponent(id);
    await gatewaySession.request(path, 'DELETE');
  }

  async extend(id: string, ttlMs: number, hosted: boolean = true): Promise<void> {
    if (!id || !Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('INVALID_SHARE_EXTENSION');
    if (hosted) {
      const body: XopcShareRenewRequest = { ttlMs };
      await gatewaySession.request('/api/hosted-publications/' + encodeURIComponent(id) + '/renew', 'POST', JSON.stringify(body));
    } else {
      const body: XopcLocalShareExtendRequest = { extendTtlMs: ttlMs };
      await gatewaySession.request('/api/shares/' + encodeURIComponent(id), 'PATCH', JSON.stringify(body));
    }
  }

  async note(noteId: string, version: number): Promise<XopcShareResult> {
    if (!noteId || !Number.isFinite(version) || version <= 0) throw new Error('INVALID_NOTE_SHARE');
    const body: XopcNoteShareRequest = { expectedNoteVersion: version, ttlMs: 86400000 };
    const envelope = JSON.parse(await gatewaySession.request('/api/notes/' + encodeURIComponent(noteId) + '/hosted-publications',
      'POST', JSON.stringify(body))) as XopcHostedNotePublicationEnvelope;
    const pub = envelope.payload;
    return validateShare({
      id: pub?.id ?? '',
      kind: 'note',
      title: pub?.title || 'Note',
      fileName: pub?.title || 'Note',
      description: pub?.description ?? undefined,
      shareUrl: pub?.shareUrl ?? '',
      lanUrl: null,
      reachability: 'public',
      reachabilityHint: null,
      expiresAt: pub?.expiresAt ?? '',
      maxViews: pub?.maxViews ?? null,
      attachmentCount: pub?.attachmentCount,
    });
  }

  async sessionPreview(conversationId: string): Promise<XopcSessionSharePreview> {
    const envelope = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(conversationId)
      + '/share-preview')) as XopcSessionSharePreviewEnvelope;
    const preview = envelope.payload;
    if (!envelope.ok || !preview?.transcriptId || !Number.isFinite(preview.cutoffSeq)
      || !preview.metadataUpdatedAt || !Number.isFinite(preview.messageCount)) throw new Error('INVALID_SESSION_SHARE_PREVIEW');
    preview.messages = Array.isArray(preview.messages) ? preview.messages : [];
    preview.attachmentCandidates = Array.isArray(preview.attachmentCandidates) ? preview.attachmentCandidates : [];
    return preview;
  }

  async activeSessionShare(conversationId: string): Promise<XopcShareResult | undefined> {
    const envelope = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(conversationId)
      + '/hosted-shares')) as XopcShareListEnvelope;
    if (!envelope.ok || !Array.isArray(envelope.payload?.shares)) throw new Error('INVALID_SHARE_LIST');
    const item = envelope.payload.shares.find((share: XopcShareItem): boolean =>
      share?.kind === 'session' && !share.revoked && !share.expired);
    if (!item) return undefined;
    return validateShare({
      id: item.id, kind: item.kind, title: item.fileName, fileName: item.fileName,
      shareUrl: item.shareUrl, lanUrl: item.lanUrl, reachability: item.reachability,
      reachabilityHint: item.reachabilityHint, expiresAt: item.expiresAt,
      messageCount: item.messageCount, attachmentCount: item.attachmentCount
    });
  }

  async session(conversationId: string, preview: XopcSessionSharePreview, ttlMs: number,
    attachmentIds: string[]): Promise<XopcShareResult> {
    const body: XopcSessionShareRequest = {
      expectedTranscriptId: preview.transcriptId, expectedCutoffSeq: preview.cutoffSeq,
      expectedMetadataUpdatedAt: preview.metadataUpdatedAt, ttlMs, maxViews: null,
      includeToolActivities: false, attachmentIds
    };
    const envelope = JSON.parse(await gatewaySession.request('/api/sessions/' + encodeURIComponent(conversationId)
      + '/hosted-shares', 'POST', JSON.stringify(body))) as XopcShareResultEnvelope;
    const result = validateShare(envelope.payload);
    result.title = result.title || result.fileName || preview.title || 'Conversation';
    return result;
  }
}

export const shareService: XopcShareService = new XopcShareService();

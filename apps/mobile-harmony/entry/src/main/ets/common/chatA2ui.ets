import {
  XopcA2uiPacket,
  XopcA2uiSurface,
  XopcA2uiUpdate,
  XopcChatRow,
  XopcProductDelivery,
  XopcStreamPayload,
  XopcUiSurfaceSubmissionReceipt,
} from '../model/chat';

interface ChatA2uiTheme { primaryColor: string; darkPrimaryColor: string; }
interface ThemedChatA2uiCreate {
  surfaceId: string;
  catalogId: string;
  sendDataModel?: boolean;
  theme: ChatA2uiTheme;
}
interface ThemedChatA2uiCreatePacket { version: string; createSurface: ThemedChatA2uiCreate; }

export type XopcA2uiStatusBadgeKind = 'active' | 'submitted' | 'superseded' | 'closed';

export function normalizeA2uiDisplayMode(mode?: string): string {
  if (mode === 'sidepane' || mode === 'modal') return mode;
  return 'inline';
}

export function a2uiShouldRenderDrawerLauncher(preferredDisplayMode: string | undefined, status: string): boolean {
  return status === 'active' && (preferredDisplayMode === 'sidepane' || preferredDisplayMode === 'modal');
}

export function a2uiStatusBadgeKind(status: string, closeReason?: string | null): XopcA2uiStatusBadgeKind {
  if (status === 'submitted') return 'submitted';
  if (status === 'closed') {
    return closeReason === 'superseded' ? 'superseded' : 'closed';
  }
  return 'active';
}

export function formatA2uiSubmissionTime(submittedAtMs?: number): string {
  if (submittedAtMs === undefined || !Number.isFinite(submittedAtMs) || submittedAtMs <= 0) return '';
  const date = new Date(submittedAtMs);
  if (Number.isNaN(date.getTime())) return '';
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return hours + ':' + minutes;
}

export function formatA2uiReceiptSummary(
  lastSubmission: XopcUiSurfaceSubmissionReceipt | null | undefined,
  fallbackLabel: string,
): string {
  const summary = lastSubmission?.summaryText?.trim() ?? '';
  return summary.length > 0 ? summary : fallbackLabel;
}

export function themedChatA2uiPacket(raw: Object, light: number, dark: number): string {
  const packet = raw as XopcA2uiPacket;
  const create = packet.createSurface;
  if (!create) return JSON.stringify(raw);
  const primaryColor = '#' + (light & 0xFFFFFF).toString(16).padStart(6, '0');
  const darkPrimaryColor = '#' + (dark & 0xFFFFFF).toString(16).padStart(6, '0');
  const themed: ThemedChatA2uiCreatePacket = { version: packet.version, createSurface: {
    surfaceId: create.surfaceId, catalogId: create.catalogId, sendDataModel: create.sendDataModel,
    theme: { primaryColor: primaryColor, darkPrimaryColor: darkPrimaryColor },
  } };
  return JSON.stringify(themed);
}

export function chatA2uiUpdate(payload: XopcStreamPayload): XopcA2uiUpdate | undefined {
  if (payload.kind !== 'a2ui_surface' || !payload.surfaceId || !payload.operation || !payload.revision) return undefined;
  const update: XopcA2uiUpdate = {
    surfaceId: payload.surfaceId,
    operation: payload.operation,
    revision: payload.revision,
    status: payload.status,
    messagesV09: payload.messagesV09,
  };
  if (payload.title !== undefined) update.title = payload.title;
  if (payload.closeReason !== undefined) update.closeReason = payload.closeReason;
  if (payload.lastSubmission !== undefined) update.lastSubmission = payload.lastSubmission;
  return update;
}

export function mergeChatA2uiUpdates(
  previous: XopcA2uiUpdate[] | undefined, incoming: XopcA2uiUpdate[],
): XopcA2uiUpdate[] {
  const updates = new Map<string, XopcA2uiUpdate>();
  for (const update of (previous ?? []).concat(incoming)) {
    const existing = updates.get(update.surfaceId);
    if (!existing || existing.revision < update.revision) {
      const merged: XopcA2uiUpdate = {
        surfaceId: update.surfaceId,
        operation: update.operation,
        revision: update.revision,
        status: update.status,
        messagesV09: update.messagesV09,
      };
      const title = update.title ?? existing?.title;
      if (title !== undefined) merged.title = title;
      if (update.closeReason !== undefined) merged.closeReason = update.closeReason;
      else if (existing?.closeReason !== undefined && update.status !== 'active') merged.closeReason = existing.closeReason;
      if (update.lastSubmission !== undefined) merged.lastSubmission = update.lastSubmission;
      else if (existing?.lastSubmission !== undefined && update.status !== 'active') merged.lastSubmission = existing.lastSubmission;
      updates.set(update.surfaceId, merged);
    }
  }
  return Array.from(updates.values());
}

export function chatA2uiDeliveries(deliveries: XopcProductDelivery[] | undefined): XopcProductDelivery[] {
  return (deliveries ?? []).filter((delivery: XopcProductDelivery): boolean =>
    delivery.presentation?.kind === 'a2ui_surface' && !!delivery.presentation.surfaceId);
}

export function chatA2uiSurfaces(row: XopcChatRow): XopcA2uiSurface[] {
  const surfaces = new Map<string, XopcA2uiSurface>();
  for (const delivery of chatA2uiDeliveries(row.deliveries)) {
    const presentation = delivery.presentation;
    if (presentation?.surfaceId) {
      surfaces.set(presentation.surfaceId, {
        surfaceId: presentation.surfaceId,
        title: presentation.title?.trim() || '',
        preferredDisplayMode: normalizeA2uiDisplayMode(presentation.preferredDisplayMode),
        fallbackMarkdown: presentation.fallbackMarkdown || presentation.title || '',
        status: presentation.status || 'active',
        closeReason: presentation.closeReason ?? null,
        lastSubmission: presentation.lastSubmission ?? null,
        messages: presentation.messagesV09 ?? [],
      });
    }
  }
  for (const update of row.a2uiUpdates ?? []) {
    const surface = surfaces.get(update.surfaceId);
    if (surface) {
      surface.update = update;
      if (update.title && !surface.title) surface.title = update.title.trim();
      if (update.status) surface.status = update.status;
      else if (update.operation === 'close') surface.status = 'closed';
      if (update.closeReason !== undefined) surface.closeReason = update.closeReason;
      if (update.lastSubmission !== undefined) surface.lastSubmission = update.lastSubmission;
    } else if (update.operation === 'open' && update.messagesV09?.length) {
      surfaces.set(update.surfaceId, {
        surfaceId: update.surfaceId,
        title: update.title?.trim() || '',
        preferredDisplayMode: 'inline',
        fallbackMarkdown: '',
        status: update.status || 'active',
        closeReason: update.closeReason ?? null,
        lastSubmission: update.lastSubmission ?? null,
        messages: update.messagesV09,
        update,
      });
    }
  }
  return Array.from(surfaces.values());
}

export function chatA2uiPacketsMatch(messages: XopcA2uiPacket[], surfaceId: string): boolean {
  return messages.every((packet: XopcA2uiPacket): boolean => packet.version === 'v0.9'
    && (packet.createSurface ?? packet.updateComponents ?? packet.updateDataModel ?? packet.deleteSurface)?.surfaceId === surfaceId);
}

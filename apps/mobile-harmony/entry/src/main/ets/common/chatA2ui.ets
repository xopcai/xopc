import { XopcA2uiPacket, XopcA2uiSurface, XopcA2uiUpdate, XopcChatRow, XopcProductDelivery, XopcStreamPayload } from '../model/chat';

interface ChatA2uiTheme { primaryColor: string; darkPrimaryColor: string; }
interface ThemedChatA2uiCreate {
  surfaceId: string;
  catalogId: string;
  sendDataModel?: boolean;
  theme: ChatA2uiTheme;
}
interface ThemedChatA2uiCreatePacket { version: string; createSurface: ThemedChatA2uiCreate; }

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
  return { surfaceId: payload.surfaceId, operation: payload.operation, revision: payload.revision,
    status: payload.status, messagesV09: payload.messagesV09 };
}

export function mergeChatA2uiUpdates(
  previous: XopcA2uiUpdate[] | undefined, incoming: XopcA2uiUpdate[],
): XopcA2uiUpdate[] {
  const updates = new Map<string, XopcA2uiUpdate>();
  for (const update of (previous ?? []).concat(incoming)) {
    if ((updates.get(update.surfaceId)?.revision ?? 0) < update.revision) updates.set(update.surfaceId, update);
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
      surfaces.set(presentation.surfaceId, { surfaceId: presentation.surfaceId,
        fallbackMarkdown: presentation.fallbackMarkdown || presentation.title || '',
        status: presentation.status || 'active', messages: presentation.messagesV09 ?? [] });
    }
  }
  for (const update of row.a2uiUpdates ?? []) {
    const surface = surfaces.get(update.surfaceId);
    if (surface) surface.update = update;
    else if (update.operation === 'open' && update.messagesV09?.length) {
      surfaces.set(update.surfaceId, { surfaceId: update.surfaceId, fallbackMarkdown: '',
        status: update.status || 'active', messages: update.messagesV09, update });
    }
  }
  return Array.from(surfaces.values());
}

export function chatA2uiPacketsMatch(messages: XopcA2uiPacket[], surfaceId: string): boolean {
  return messages.every((packet: XopcA2uiPacket): boolean => packet.version === 'v0.9'
    && (packet.createSurface ?? packet.updateComponents ?? packet.updateDataModel ?? packet.deleteSurface)?.surfaceId === surfaceId);
}

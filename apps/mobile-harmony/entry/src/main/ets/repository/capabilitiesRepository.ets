import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';

export interface XopcCapabilityItem {
  id: string;
  name: string;
  group: string;
  status?: string;
  description?: string;
  avatar?: string;
  iconUrl?: string;
  targetId?: string;
  version?: string;
  issue?: string;
}

export interface XopcCapabilityPage {
  items: XopcCapabilityItem[];
  incomplete?: boolean;
}

interface CapabilityEnvelope {
  ok: boolean;
  payload?: XopcCapabilityPage;
}

export interface XopcConversationMcpCard {
  title: string;
  subtitle?: string;
  phase: string;
  actionLabel: string;
  actionId?: string;
  tone?: string;
}

export interface XopcConversationMcpState {
  available: boolean;
  inlineCard?: XopcConversationMcpCard;
}

interface ConversationMcpEnvelope { ok: boolean; payload?: ConversationMcpAvailability; }
interface ConversationMcpAvailability { available?: boolean; inlineCard?: XopcConversationMcpCard; }

export async function loadConversationMcpState(conversationId: string): Promise<XopcConversationMcpState> {
  const revision = gatewaySession.connectionRevision();
  const locale = encodeURIComponent(appSettings.effectiveLanguage());
  const url = '/api/capabilities/mobile-actions/panel/connections?id=' + encodeURIComponent('conversation:' + conversationId) + '&locale=' + locale;
  const response = JSON.parse(await gatewaySession.request(url)) as ConversationMcpEnvelope;
  gatewaySession.assertConnection(revision);
  const available = response.ok && response.payload?.available === true;
  return { available, inlineCard: available ? response.payload?.inlineCard : undefined };
}

export async function hasConversationMcpSetup(conversationId: string): Promise<boolean> {
  return (await loadConversationMcpState(conversationId)).available;
}

export async function loadCapabilities(category: string): Promise<XopcCapabilityPage> {
  const locale = encodeURIComponent(appSettings.effectiveLanguage());
  const connection = gatewaySession.connectionRevision();
  const path = '/api/capabilities/mobile-catalog?category=' + encodeURIComponent(category) + '&locale=' + locale;
  const response = JSON.parse(await gatewaySession.request(path)) as CapabilityEnvelope;
  gatewaySession.assertConnection(connection);
  const page = response.payload;
  if (!response.ok || !page || !Array.isArray(page.items)) throw new Error('INVALID_CAPABILITY_CATALOG');
  return page;
}

import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';
import { XopcCapabilityItem } from './capabilitiesRepository';

export interface SkillCategory {
  id: string;
  label: string;
}

export interface SkillStorePage {
  items: XopcCapabilityItem[];
  categories: SkillCategory[];
  totalPages: number;
  incomplete: boolean;
}

interface SkillCommand { action: string; values: Record<string, string>; }
interface SkillEnvelope { ok: boolean; payload?: SkillStorePage; }

async function skillCommand(id: string, action: string, values: Record<string, string>): Promise<SkillEnvelope> {
  const revision = gatewaySession.connectionRevision();
  const path = '/api/capabilities/mobile-actions/panel/skills?id=' + encodeURIComponent(id)
    + '&locale=' + encodeURIComponent(appSettings.effectiveLanguage());
  const command: SkillCommand = { action, values };
  const response = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(command))) as SkillEnvelope;
  gatewaySession.assertConnection(revision);
  if (!response.ok) throw new Error('SKILL_COMMAND_FAILED');
  return response;
}

export async function loadSkillStore(category: string, query: string, page: number): Promise<SkillStorePage> {
  const response = await skillCommand('marketplace:browse', 'browse', { 'category': category, 'query': query, 'page': String(page) });
  if (!response.payload || !Array.isArray(response.payload.items)) throw new Error('INVALID_SKILL_STORE');
  return response.payload;
}

export async function setSkillEnabled(id: string, enabled: boolean): Promise<void> {
  await skillCommand(id, 'save', { 'enabled': String(enabled) });
}

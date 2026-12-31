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

export function mergeSkillStorePage(
  current: SkillStorePage | undefined,
  incoming: SkillStorePage,
  page: number,
): SkillStorePage {
  const seen: Set<string> = new Set<string>();
  const items: XopcCapabilityItem[] = [];
  if (page > 1 && current) {
    for (const item of current.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  for (const item of incoming.items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      items.push(item);
    }
  }
  const categories: SkillCategory[] = incoming.categories.length > 0
    ? incoming.categories
    : (current ? current.categories : []);
  const incomplete: boolean = page > 1 && current ? (current.incomplete || incoming.incomplete) : incoming.incomplete;
  return {
    items,
    categories,
    totalPages: incoming.totalPages,
    incomplete,
  };
}

export function hasMoreSkillStorePages(incoming: SkillStorePage, page: number): boolean {
  return incoming.items.length > 0 && page < incoming.totalPages;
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

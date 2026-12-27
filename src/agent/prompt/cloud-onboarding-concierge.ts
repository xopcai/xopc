import { listAutomations } from '../../automations/storage/index.js';
import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';
import { getSqliteDatabase, isXopcDatabaseOpen, listConnectorConnections } from '../../storage/sqlite/index.js';
import type { PromptMode } from './types.js';

const MAX_CONCIERGE_SESSIONS = 3;

export interface CloudOnboardingConciergeInput {
  promptMode: PromptMode;
  ownerId?: string;
}

/**
 * Emits a lightweight Day-1 Onboarding Concierge guide inside Hosted Cloud Cells
 * for brand-new users who have not yet set up their first cloud schedule or connector.
 * Zero output for local/self-hosted gateways and warm Cloud users.
 */
export function buildCloudOnboardingConciergeContext(
  input: CloudOnboardingConciergeInput,
): string | undefined {
  if (!isCloudCellMode()) return undefined;
  if (input.promptMode !== 'full') return undefined;
  if (!isXopcDatabaseOpen()) return undefined;

  try {
    if (listAutomations().length > 0) return undefined;
  } catch {
    return undefined;
  }

  try {
    const connections = listConnectorConnections({ principalId: input.ownerId ?? 'local-owner' });
    if (connections.some((conn) => conn.status === 'active')) return undefined;
  } catch {
    // Ignore if connector tables are absent in minimal test fixtures
  }

  try {
    const row = getSqliteDatabase()
      .prepare('SELECT COUNT(*) AS cnt FROM sessions')
      .get() as { cnt?: number } | undefined;
    if (Number(row?.cnt ?? 0) > MAX_CONCIERGE_SESSIONS) return undefined;
  } catch {
    // Ignore if sessions table is absent in minimal test fixtures
  }

  return [
    '<cloud_onboarding_concierge>',
    'This user is a brand-new XOPC Cloud user on Day 1 (no scheduled briefs or external connectors configured yet).',
    '- If the user starts with a specific request or task, solve their task directly first—never derail them with an onboarding interview. At most add one short, optional sentence at the end if turning it into a daily brief or connecting a tool would clearly help.',
    '- If the user invokes Day-1 setup / asks to set up their Cloud assistant, run a crisp 2-turn Onboarding Concierge flow:',
    '  1. Turn 1: Ask at most 2 brief questions together in one message: (a) what 1–2 topics or work updates they want in a daily morning brief (and preferred time), and (b) which 1 everyday tool (Gmail, Google Calendar, GitHub, Slack, or Notion) they would like to authorize in one click first.',
    '  2. Turn 2: Immediately create their first daily cloud scheduled brief using the automation tool (mentioning that XOPC Cloud wakes automatically on schedule and pushes the brief to their phone), AND initiate or guide 1-click managed OAuth for their chosen connector so they experience real Day-1 delivery immediately.',
    '- Keep replies warm, concise, and action-oriented—zero filler or API-key jargon.',
    '</cloud_onboarding_concierge>',
  ].join('\n');
}

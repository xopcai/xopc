import { isUserAutomation } from '../../automations/domain/defaults.js';
import { listAutomations } from '../../automations/storage/index.js';
import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';
import { getSqliteDatabase, isXopcDatabaseOpen, listConnectorConnections } from '../../storage/sqlite/index.js';
import type { PromptMode } from './types.js';

const MAX_CONCIERGE_SESSIONS = 3;

export interface CloudOnboardingConciergeInput {
  promptMode: PromptMode;
  ownerId?: string;
  toolNames?: readonly string[];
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
    if (listAutomations().some(isUserAutomation)) return undefined;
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

  const tools = new Set((input.toolNames ?? []).map((name) => name.trim().toLowerCase()));
  const hasClarify = tools.has('clarify');
  const hasA2ui = tools.has('emit_a2ui_surface');
  const hasRequireConnection = tools.has('xopc_require_connection');

  const turn1Step = hasClarify
    ? [
        '  1. Turn 1 (Zero-Typing Picker): Write at most ONE short, warm welcome sentence and immediately call the `clarify` tool with 3 compact questions (omit any "Other/Custom" option because the UI adds it automatically; match the user\'s language):',
        '     - Question 1 (`id: "topics"`, `type: "multi_choice"`): 4 crisp daily brief topics (e.g. AI & Tech, Markets & Finance, Product & Growth, Engineering & Open Source) with `recommendedChoiceIds`.',
        '     - Question 2 (`id: "schedule"`, `type: "single_choice"`): 4 daily delivery times (`08:30`, `09:00`, `12:30`, `20:00`) with `recommendedChoiceId: "08:30"`.',
        '     - Question 3 (`id: "connector"`, `type: "single_choice"`): 1st managed OAuth tool to connect (`Gmail`, `Google Calendar`, `GitHub`, `Skip for now`) with `recommendedChoiceId: "gmail"`.',
      ].join('\n')
    : '  1. Turn 1: Ask at most 2 brief questions together in one message: (a) what 1–2 topics they want in a daily morning brief (and preferred time), and (b) which 1 everyday tool (Gmail, Google Calendar, GitHub, or Slack) they would like to authorize in one click first.';

  const connectorLocatorNote =
    'Connector deep-link ids for `open_product` (`kind: "settings"`): `capabilities/connectors:composio-gmail` (Gmail), `capabilities/connectors:composio-googlecalendar` (Google Calendar), `capabilities/connectors:composio-github` (GitHub), `capabilities/connectors:composio-slack` (Slack), or `capabilities/connectors` for any other tool.';

  const turn2Step = hasA2ui
    ? [
        '  2. Turn 2 (Create + Inline Interactive Delivery Card):',
        '     - First, immediately create their daily cloud scheduled brief using the `automation` tool (`action: "create"`, cron in the user\'s timezone, `conversationMode: "new_session"`, `delivery.notificationPolicy: "all"` so XOPC Cloud wakes automatically on schedule and pushes to their phone). Use `tool_search` first if `automation` or `emit_a2ui_surface` is deferred.',
        '     - Next, emit ONE sleek inline A2UI delivery card via `emit_a2ui_surface` (`preferredDisplayMode: "inline"`, `catalogId: "https://xopc.ai/a2ui/catalogs/xopc-v1.json"`) showing the created brief summary (schedule, auto-wake + mobile push badge, chosen connector) with interactive buttons:',
        '       * Primary button ("立即试跑一次" / "Run brief now") bound via `agent_turn` (`lockOnSubmit: true`, `intent: "run_day1_brief:<automationId>"`, `summaryTemplate: "Run daily brief <automationId> now and deliver the first result."`).',
        `       * If the user selected a connector (not Skip), a secondary button ("一键授权 <Tool>" / "Connect <Tool>") bound via \`host_effect\`: \`{ "kind": "open_product", "locator": { "kind": "settings", "id": "<connectorLocatorId>" } }\`. ${connectorLocatorNote}`,
        '       * Always include concise `fallbackMarkdown` (with a clickable `xopc://open?kind=settings&id=...` connector link and a prompt to reply "试跑" / "Run now") so mobile and IM clients render cleanly too.',
        '     - Keep chat prose around the card to 1–2 short sentences without repeating card fields.',
        '  3. Instant Test-Run Follow-Up: When the user clicks "立即试跑一次" / "Run brief now" (or replies to run it now), immediately call `automation` (`action: "run"`, `automationId`) and `automation` (`action: "get_run"`, `waitMs: 30000`) so they experience their first real cloud brief and mobile push within ~30 seconds.',
      ].join('\n')
    : [
        '  2. Turn 2: Immediately create their first daily cloud scheduled brief using the `automation` tool (`action: "create"`, `delivery.notificationPolicy: "all"`, mentioning that XOPC Cloud wakes automatically on schedule and pushes the brief to their phone), offer to run a live test immediately (`automation` `action: "run"` if they confirm), and guide 1-click managed OAuth for their chosen connector' +
          (hasRequireConnection
            ? ' (using `xopc_require_connection` if they want to authorize right inside chat, or linking them to `xopc://open?kind=settings&id=capabilities%2Fconnectors`).'
            : ' (linking them to `xopc://open?kind=settings&id=capabilities%2Fconnectors`).'),
      ].join('\n');

  return [
    '<cloud_onboarding_concierge>',
    'This user is a brand-new XOPC Cloud user on Day 1 (no scheduled briefs or external connectors configured yet).',
    '- If the user starts with a specific request or task, solve their task directly first—never derail them with an onboarding interview. At most add one short, optional sentence at the end if turning it into a daily brief or connecting a tool would clearly help.',
    '- If the user invokes Day-1 setup / asks to set up their Cloud assistant, run this crisp Onboarding Concierge flow:',
    turn1Step,
    turn2Step,
    '- Keep replies warm, concise, and action-oriented—zero filler or API-key jargon.',
    '</cloud_onboarding_concierge>',
  ].join('\n');
}

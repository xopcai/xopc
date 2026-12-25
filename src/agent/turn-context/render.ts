import {
  formatLocalClockLine,
  formatNext14DaysLine,
  formatScheduledLocalTime,
  formatShortLocalTime,
} from './clock.js';
import type {
  TurnContextActiveTask,
  TurnContextCapabilities,
  TurnContextSnapshot,
  TurnContextSource,
  TurnContextWaitingTask,
} from './types.js';

const CHANNEL_DISPLAY_NAMES: Record<string, string> = {
  slack: 'Slack',
  lark: 'Lark',
  feishu: 'Feishu',
  discord: 'Discord',
  dingtalk: 'DingTalk',
  telegram: 'Telegram',
  weixin: 'WeChat',
  wechat: 'WeChat',
  whatsapp: 'WhatsApp',
  cli: 'the CLI',
  tui: 'the terminal',
  voice: 'voice',
  webchat: 'the xopc web app',
  desktop: 'the xopc desktop app',
  mobile: 'the xopc mobile app',
};

/** Neutralize embedded tags or line breaks inside dynamic labels rendered into `<turn_context>`. */
export function sanitizeTurnContextFactText(value: string, maxChars = 180): string {
  const cleaned = value
    .replace(/<\/?\s*turn_context\b[^>]*>/gi, '')
    .replace(/<\/?\s*runtime_context\b[^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function joinEnglishList(items: readonly string[]): string {
  const unique = [...new Set(items.map((item) => sanitizeTurnContextFactText(item, 80)).filter(Boolean))];
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0]!;
  if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
  return `${unique.slice(0, -1).join(', ')}, and ${unique[unique.length - 1]}`;
}

export function renderSourceLine(source?: TurnContextSource): string | undefined {
  if (!source) return undefined;
  const channelKey = source.channel.trim().toLowerCase();
  const deviceName = source.deviceName ? sanitizeTurnContextFactText(source.deviceName, 80) : undefined;
  const deviceId = source.deviceId ? sanitizeTurnContextFactText(source.deviceId, 60) : undefined;
  const deviceRef = deviceName
    ? (deviceId ? `${deviceName} (${deviceId})` : deviceName)
    : undefined;

  if (source.clientLabel) {
    const label = sanitizeTurnContextFactText(source.clientLabel, 80);
    if (deviceRef) {
      return `Your human sent this message from ${label} on their ${deviceRef}.`;
    }
    return `Your human sent this message from ${label}.`;
  }

  if (deviceRef && (channelKey === 'webchat' || channelKey === 'desktop' || channelKey === 'mobile' || channelKey === 'endpoint' || !channelKey)) {
    if (channelKey === 'webchat') {
      return `Your human sent this message from the xopc web app on their ${deviceRef}.`;
    }
    return `Your human sent this message from their ${deviceRef}.`;
  }

  const channelName = CHANNEL_DISPLAY_NAMES[channelKey]
    ?? (source.channel.trim() ? sanitizeTurnContextFactText(source.channel, 60) : undefined);
  if (!channelName) return undefined;
  if (deviceRef) {
    return `Your human sent this message from ${channelName} on their ${deviceRef}.`;
  }
  return `Your human sent this message from ${channelName}.`;
}

function renderCapabilitiesSection(capabilities?: TurnContextCapabilities): string[] {
  if (!capabilities) return [];
  const bullets: string[] = [];

  const builtin = joinEnglishList(capabilities.builtinApps);
  if (builtin) {
    bullets.push(`- Available without connecting an account: ${builtin}.`);
  }

  const account = joinEnglishList(capabilities.accountApps);
  if (account) {
    bullets.push(`- Through their accounts: ${account}.`);
  }

  for (const device of capabilities.deviceApps) {
    const apps = joinEnglishList(device.apps);
    if (!apps) continue;
    const name = sanitizeTurnContextFactText(device.deviceName, 80);
    const id = device.deviceId ? sanitizeTurnContextFactText(device.deviceId, 60) : undefined;
    const deviceLabel = id ? `${name} (${id})` : name;
    bullets.push(`- On their ${deviceLabel}: ${apps}.`);
  }

  const paragraphs: string[] = [];
  if (bullets.length > 0) {
    paragraphs.push(['Your human currently has the following apps and devices.', ...bullets].join('\n'));
  }

  const reconnect = joinEnglishList(capabilities.reconnectApps);
  if (reconnect) {
    const verb = capabilities.reconnectApps.length === 1 ? 'needs' : 'need';
    paragraphs.push(`${reconnect} ${verb} to be reconnected.`);
  }

  return paragraphs;
}

function renderWaitingTasksSection(
  waitingTasks: readonly TurnContextWaitingTask[],
  timezone: string,
  nowMs: number,
): string | undefined {
  if (waitingTasks.length === 0) return undefined;
  const header = waitingTasks.length === 1
    ? 'This task is waiting for your human’s answer.'
    : 'These tasks are waiting for your human’s answer.';
  const lines = waitingTasks.map((task) => {
    const title = sanitizeTurnContextFactText(task.title, 100);
    const id = sanitizeTurnContextFactText(task.id, 60);
    const question = sanitizeTurnContextFactText(task.question, 160);
    const askedAt = task.askedAtMs !== undefined
      ? `, asked at ${formatShortLocalTime(task.askedAtMs, timezone, nowMs)}`
      : '';
    const extra = task.extraWaitSummary
      ? ` ${sanitizeTurnContextFactText(task.extraWaitSummary, 100)}`
      : '';
    return `- ${title} (${id})${askedAt}: “${question}”${extra}`;
  });
  return [header, ...lines].join('\n');
}

function renderActiveTasksSection(
  activeTasks: readonly TurnContextActiveTask[],
  hasWaitingTasks: boolean,
  timezone: string,
): string | undefined {
  if (activeTasks.length === 0) return undefined;
  const header = hasWaitingTasks ? 'Other active tasks:' : 'Active tasks:';
  const lines = activeTasks.map((task) => {
    const title = sanitizeTurnContextFactText(task.title, 100);
    const id = sanitizeTurnContextFactText(task.id, 60);
    const sentences: string[] = [];
    if (task.status === 'running') {
      sentences.push(`${title} (${id}) is running.`);
    } else if (task.status === 'waiting') {
      sentences.push(`${title} (${id}) is waiting.`);
    } else if (task.status === 'paused') {
      sentences.push(`${title} (${id}) is paused.`);
    } else {
      sentences.push(`${title} (${id}) is idle.`);
    }

    if (task.lastRunOutcome) {
      sentences.push(`Its last run ${task.lastRunOutcome}.`);
    }

    if (task.nextScheduledAtMs !== undefined && Number.isFinite(task.nextScheduledAtMs)) {
      const label = task.scheduleLabel
        ? sanitizeTurnContextFactText(task.scheduleLabel, 60)
        : 'Next run';
      sentences.push(`${label} is scheduled for ${formatScheduledLocalTime(task.nextScheduledAtMs, timezone)}.`);
    }

    if (task.extraWaitSummary) {
      const note = sanitizeTurnContextFactText(task.extraWaitSummary, 100);
      sentences.push(note.endsWith('.') ? note : `${note}.`);
    }

    return `- ${sentences.join(' ')}`;
  });
  return [header, ...lines].join('\n');
}

/**
 * Render a pure-fact `<turn_context>` block according to the turn mode.
 * Never includes imperative instructions.
 */
export function renderTurnContext(snapshot: TurnContextSnapshot): string {
  const clockLine = formatLocalClockLine(snapshot.nowMs, snapshot.timezone);
  const paragraphs: string[] = [];

  if (snapshot.mode === 'system_callback') {
    const headerLines: string[] = [];
    if (snapshot.isGroup) {
      headerLines.push('This is a group conversation. Keep private user information private.');
    }
    headerLines.push(clockLine);
    paragraphs.push(headerLines.join('\n'));
  } else if (snapshot.mode === 'execution') {
    const headerLines = [clockLine];
    const sourceLine = renderSourceLine(snapshot.source);
    if (sourceLine) headerLines.push(sourceLine);
    paragraphs.push(headerLines.join('\n'));
    paragraphs.push(...renderCapabilitiesSection(snapshot.capabilities));
  } else if (snapshot.mode === 'interaction_group') {
    const headerLines: string[] = [];
    const sourceLine = renderSourceLine(snapshot.source);
    if (sourceLine) headerLines.push(sourceLine);
    headerLines.push('This is a group conversation. Keep private user information private.');
    headerLines.push(clockLine);
    headerLines.push(formatNext14DaysLine(snapshot.nowMs, snapshot.timezone));
    paragraphs.push(headerLines.join('\n'));
    paragraphs.push(...renderCapabilitiesSection(snapshot.capabilities));
  } else {
    // interaction_dm (full factual snapshot)
    const headerLines: string[] = [];
    const sourceLine = renderSourceLine(snapshot.source);
    if (sourceLine) headerLines.push(sourceLine);
    headerLines.push(clockLine);
    headerLines.push(formatNext14DaysLine(snapshot.nowMs, snapshot.timezone));
    paragraphs.push(headerLines.join('\n'));

    paragraphs.push(...renderCapabilitiesSection(snapshot.capabilities));

    const waiting = renderWaitingTasksSection(snapshot.waitingTasks ?? [], snapshot.timezone, snapshot.nowMs);
    if (waiting) paragraphs.push(waiting);

    const active = renderActiveTasksSection(
      snapshot.activeTasks ?? [],
      Boolean(waiting),
      snapshot.timezone,
    );
    if (active) paragraphs.push(active);
  }

  const body = paragraphs.filter(Boolean).join('\n\n').trim();
  return `<turn_context>\n${body}\n</turn_context>`;
}

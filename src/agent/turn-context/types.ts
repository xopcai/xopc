export type TurnContextMode =
  | 'interaction_dm'
  | 'interaction_group'
  | 'execution'
  | 'system_callback';

export interface TurnContextSource {
  /** Normalized channel identifier (e.g. 'webchat', 'telegram', 'slack', 'lark', 'weixin', 'cli'). */
  channel: string;
  /** Optional human-friendly client/app label (e.g. 'the xopc web app', 'Slack', 'Lark'). */
  clientLabel?: string;
  /** Trusted device display name or nickname if sent from a paired device. */
  deviceName?: string;
  /** Trusted device / endpoint identifier. */
  deviceId?: string;
}

export interface TurnContextDeviceApps {
  deviceName: string;
  deviceId?: string;
  apps: string[];
}

export interface TurnContextCapabilities {
  /** Capabilities available without connecting an external account. */
  builtinApps: string[];
  /** Connected third-party account apps / MCP servers currently usable. */
  accountApps: string[];
  /** Online paired devices and their available tools/apps. */
  deviceApps: TurnContextDeviceApps[];
  /** Apps/connectors whose connection expired, failed, or needs re-authentication. */
  reconnectApps: string[];
}

export interface TurnContextWaitingTask {
  id: string;
  title: string;
  askedAtMs?: number;
  question: string;
  extraWaitSummary?: string;
}

export interface TurnContextActiveTask {
  id: string;
  title: string;
  status: 'running' | 'idle' | 'waiting' | 'paused';
  lastRunOutcome?: 'completed' | 'failed' | 'cancelled';
  nextScheduledAtMs?: number;
  scheduleLabel?: string;
  extraWaitSummary?: string;
}

export interface TurnContextSnapshot {
  mode: TurnContextMode;
  /** Timestamp in ms (wall-clock for interactive/system, anchored run start for execution). */
  nowMs: number;
  /** IANA timezone identifier (e.g. 'Asia/Shanghai', 'UTC'). */
  timezone: string;
  /** Whether the conversation is a group/channel conversation. */
  isGroup: boolean;
  /** Trusted origin metadata for the current message/trigger. */
  source?: TurnContextSource;
  /** Snapshot of currently available apps, connected accounts, online devices, and reconnect alerts. */
  capabilities?: TurnContextCapabilities;
  /** Tasks/clarifications currently waiting for the user's answer (interaction_dm only). */
  waitingTasks?: TurnContextWaitingTask[];
  /** Other active/scheduled/paused tasks (interaction_dm only). */
  activeTasks?: TurnContextActiveTask[];
}

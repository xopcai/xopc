import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Bounded LRU caches & lightweight durable markers for Slack runtime state.
 */
export class BoundedMap<K, V> {
  private readonly store = new Map<K, V>();

  constructor(private readonly maxSize: number) {}

  get(key: K): V | undefined {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, val);
    return val;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, value);
    if (this.store.size > this.maxSize) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
  }

  delete(key: K): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  entries(): IterableIterator<[K, V]> {
    return this.store.entries();
  }
}

export interface SlackUserProfile {
  id: string;
  name?: string;
  displayName?: string;
  realName?: string;
  title?: string;
  tz?: string;
  isBot?: boolean;
  fetchedAt: number;
}

export interface SlackChannelMeta {
  id: string;
  name?: string;
  channelType?: 'im' | 'mpim' | 'channel' | 'group';
  topic?: string;
  purpose?: string;
  isPrivate?: boolean;
  fetchedAt: number;
}

export interface SlackThreadStarter {
  ts: string;
  user?: string;
  botId?: string;
  text: string;
  files?: Array<Record<string, unknown>>;
  fetchedAt: number;
}

export interface SlackAssistantContext {
  channelId?: string;
  teamId?: string;
  enterpriseId?: string | null;
  entities?: unknown[];
  updatedAt: number;
}

export class SlackRuntimeCaches {
  readonly users = new BoundedMap<string, SlackUserProfile>(2000);
  readonly channels = new BoundedMap<string, SlackChannelMeta>(1000);
  readonly dmChannelByUser = new BoundedMap<string, string>(1000);
  readonly threadStarters = new BoundedMap<string, SlackThreadStarter>(1000);
  /** Threads where this bot has posted at least once (`account:team:channel:threadTs`). */
  readonly participatedThreads = new BoundedMap<string, number>(2000);
  /** Threads whose root message was authored by this bot. */
  readonly botAuthoredThreads = new BoundedMap<string, number>(2000);
  /** Recent processed event IDs for Socket/HTTP dedupe. */
  readonly seenEvents = new BoundedMap<string, number>(4096);
  /** Assistant / Agent View active context per conversation (`account:channel:threadTs`). */
  readonly assistantContext = new BoundedMap<string, SlackAssistantContext>(500);
  /** Detected Agent View markers keyed by `accountId:teamId:appId`. */
  readonly agentViewApps = new Set<string>();
  /** Sliding-window timestamps for bot-to-bot loop protection keyed by `account:team:channel:threadTs`. */
  private readonly botTurns = new BoundedMap<string, number[]>(1000);
  /** Ambient channel message buffer (`account:team:channel`). */
  readonly ambientHistory = new BoundedMap<string, Array<{ ts: string; user: string; text: string }>>(200);
  /** Presence cooldown timestamps (`account:team:user`). */
  readonly presenceCooldowns = new BoundedMap<string, number>(2000);
  /** Last observed presence per user (`account:team:user`). */
  readonly lastPresence = new BoundedMap<string, { state: 'active' | 'away'; awaySinceMs?: number }>(2000);

  private agentViewStorePath?: string;

  loadAgentViewMarkers(stateDir: string | undefined): void {
    if (!stateDir) return;
    this.agentViewStorePath = join(stateDir, 'slack', 'agent-view-markers.json');
    try {
      if (!existsSync(this.agentViewStorePath)) return;
      const parsed = JSON.parse(readFileSync(this.agentViewStorePath, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) this.agentViewApps.add(item.trim());
        }
      }
    } catch {
      // Ignore corrupt marker store; process-local detection continues cleanly.
    }
  }

  markAgentViewApp(key: string): void {
    if (!key || this.agentViewApps.has(key)) return;
    this.agentViewApps.add(key);
    if (!this.agentViewStorePath) return;
    try {
      mkdirSync(dirname(this.agentViewStorePath), { recursive: true });
      writeFileSync(this.agentViewStorePath, JSON.stringify([...this.agentViewApps], null, 2), 'utf8');
    } catch {
      // Best-effort persistence.
    }
  }

  isAgentViewApp(key: string): boolean {
    return this.agentViewApps.has(key);
  }

  markThreadParticipated(key: string): void {
    this.participatedThreads.set(key, Date.now());
  }

  hasThreadParticipated(key: string): boolean {
    return this.participatedThreads.has(key);
  }

  markBotAuthoredThread(key: string): void {
    this.botAuthoredThreads.set(key, Date.now());
  }

  isBotAuthoredThread(key: string): boolean {
    return this.botAuthoredThreads.has(key);
  }

  recordAmbientMessage(key: string, entry: { ts: string; user: string; text: string }, maxEntries = 50): void {
    const existing = this.ambientHistory.get(key) ?? [];
    existing.push(entry);
    if (existing.length > maxEntries) existing.splice(0, existing.length - maxEntries);
    this.ambientHistory.set(key, existing);
  }

  /**
   * Returns true if accepting this bot-authored turn stays within the loop protection budget.
   */
  consumeBotLoopBudget(key: string, maxTurns: number, windowMs: number, now = Date.now()): boolean {
    const recent = (this.botTurns.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= maxTurns) {
      this.botTurns.set(key, recent);
      return false;
    }
    recent.push(now);
    this.botTurns.set(key, recent);
    return true;
  }

  clear(): void {
    this.users.clear();
    this.channels.clear();
    this.dmChannelByUser.clear();
    this.threadStarters.clear();
    this.participatedThreads.clear();
    this.botAuthoredThreads.clear();
    this.seenEvents.clear();
    this.assistantContext.clear();
    this.botTurns.clear();
    this.ambientHistory.clear();
    this.presenceCooldowns.clear();
    this.lastPresence.clear();
  }
}

export function scopeCacheKey(accountId: string, teamId: string | undefined, id: string): string {
  return `${accountId}:${teamId ?? '_'}:${id}`;
}

export interface ObservedDingTalkMessage {
  accountId: string;
  chatId: string;
  isGroup: boolean;
  messageId: string;
  senderId: string;
  senderNick?: string;
  msgtype: string;
  text: string;
  timestamp: number;
  isAmbient?: boolean;
}

const MAX_OBSERVED_PER_CHAT = 50;
const MAX_CHATS = 200;
const MAX_SEEN_IDS = 2000;

export class DingTalkRuntimeCaches {
  private readonly observed = new Map<string, ObservedDingTalkMessage[]>();
  private readonly seenIds = new Set<string>();
  private readonly userNames = new Map<string, { name: string; expiresAt: number }>();

  markSeen(messageId: string): boolean {
    if (this.seenIds.has(messageId)) return true;
    this.seenIds.add(messageId);
    if (this.seenIds.size > MAX_SEEN_IDS) {
      const oldest = this.seenIds.values().next().value;
      if (oldest !== undefined) this.seenIds.delete(oldest);
    }
    return false;
  }

  recordObserved(msg: ObservedDingTalkMessage): void {
    const key = `${msg.accountId}:${msg.chatId}`;
    let list = this.observed.get(key);
    if (!list) {
      if (this.observed.size >= MAX_CHATS) {
        const oldestKey = this.observed.keys().next().value;
        if (oldestKey !== undefined) this.observed.delete(oldestKey);
      }
      list = [];
      this.observed.set(key, list);
    }
    list.push(msg);
    if (list.length > MAX_OBSERVED_PER_CHAT) {
      list.splice(0, list.length - MAX_OBSERVED_PER_CHAT);
    }
  }

  readObserved(accountId: string, chatId: string, limit = 20): ObservedDingTalkMessage[] {
    const list = this.observed.get(`${accountId}:${chatId}`) ?? [];
    return list.slice(-Math.max(1, Math.min(limit, MAX_OBSERVED_PER_CHAT)));
  }

  consumeAmbientHistory(accountId: string, chatId: string, limit = 15): ObservedDingTalkMessage[] {
    const list = this.observed.get(`${accountId}:${chatId}`) ?? [];
    const ambient = list.filter((m) => m.isAmbient).slice(-limit);
    return ambient;
  }

  setUserName(userId: string, name: string, ttlMs = 30 * 60_000): void {
    this.userNames.set(userId, { name, expiresAt: Date.now() + ttlMs });
  }

  getUserName(userId: string): string | undefined {
    const entry = this.userNames.get(userId);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.userNames.delete(userId);
      return undefined;
    }
    return entry.name;
  }

  clear(): void {
    this.observed.clear();
    this.seenIds.clear();
    this.userNames.clear();
  }
}

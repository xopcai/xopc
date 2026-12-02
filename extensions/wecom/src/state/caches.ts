export interface ObservedWeComMessage {
  accountId: string;
  chatId: string;
  isGroup: boolean;
  messageId: string;
  senderId: string;
  msgtype: string;
  text: string;
  timestamp: number;
  isAmbient?: boolean;
}

const MAX_OBSERVED_PER_CHAT = 50;
const MAX_CHATS = 200;

export class WeComRuntimeCaches {
  private readonly observed = new Map<string, ObservedWeComMessage[]>();
  private readonly activeReplyIds = new Map<string, { reqId: string; expiresAt: number }>();

  recordObserved(msg: ObservedWeComMessage): void {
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

  readObserved(accountId: string, chatId: string, limit = 20): ObservedWeComMessage[] {
    const list = this.observed.get(`${accountId}:${chatId}`) ?? [];
    return list.slice(-Math.max(1, Math.min(limit, MAX_OBSERVED_PER_CHAT)));
  }

  rememberReplyId(accountId: string, chatId: string, reqId: string, ttlMs = 5 * 60_000): void {
    this.activeReplyIds.set(`${accountId}:${chatId}`, { reqId, expiresAt: Date.now() + ttlMs });
  }

  getActiveReplyId(accountId: string, chatId: string): string | undefined {
    const key = `${accountId}:${chatId}`;
    const entry = this.activeReplyIds.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.activeReplyIds.delete(key);
      return undefined;
    }
    return entry.reqId;
  }

  clearReplyId(accountId: string, chatId: string, reqId?: string): void {
    const key = `${accountId}:${chatId}`;
    const entry = this.activeReplyIds.get(key);
    if (!entry) return;
    if (!reqId || entry.reqId === reqId) {
      this.activeReplyIds.delete(key);
    }
  }

  clear(): void {
    this.observed.clear();
    this.activeReplyIds.clear();
  }
}

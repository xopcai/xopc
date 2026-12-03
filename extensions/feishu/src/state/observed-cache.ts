export interface ObservedFeishuMessage {
  accountId: string;
  chatId: string;
  messageId?: string;
  senderId: string;
  threadId?: string;
  text: string;
  timestamp: number;
}

const MAX_PER_CHAT = 50;
const MAX_CHATS = 200;

class FeishuObservedCache {
  private readonly store = new Map<string, ObservedFeishuMessage[]>();

  record(msg: ObservedFeishuMessage): void {
    const key = `${msg.accountId}:${msg.chatId}`;
    let list = this.store.get(key);
    if (!list) {
      if (this.store.size >= MAX_CHATS) {
        const oldest = this.store.keys().next().value;
        if (oldest !== undefined) this.store.delete(oldest);
      }
      list = [];
      this.store.set(key, list);
    }
    list.push(msg);
    if (list.length > MAX_PER_CHAT) {
      list.splice(0, list.length - MAX_PER_CHAT);
    }
  }

  read(accountId: string, chatId: string, limit = 20): ObservedFeishuMessage[] {
    const list = this.store.get(`${accountId}:${chatId}`) ?? [];
    return list.slice(-Math.max(1, Math.min(limit, MAX_PER_CHAT)));
  }

  clear(): void {
    this.store.clear();
  }
}

export const feishuObservedCache = new FeishuObservedCache();

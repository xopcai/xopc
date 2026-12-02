export class BoundedCache<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly maxSize: number) {}
  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }
  has(key: K): boolean {
    return this.map.has(key);
  }
  set(key: K, val: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, val);
    if (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
  delete(key: K): boolean {
    return this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

export class DiscordRuntimeCaches {
  readonly participatedChannels = new BoundedCache<string, number>(2000);
  readonly dmChannelByUser = new BoundedCache<string, string>(1000);
  readonly userDisplayNames = new BoundedCache<string, string>(2000);
  readonly channelNames = new BoundedCache<string, string>(1000);
  readonly ambientMessages = new BoundedCache<string, Array<{ id: string; author: string; content: string }>>(200);
  private readonly botTurns = new BoundedCache<string, number[]>(1000);

  recordAmbient(channelKey: string, entry: { id: string; author: string; content: string }, max = 50): void {
    const list = this.ambientMessages.get(channelKey) ?? [];
    list.push(entry);
    if (list.length > max) list.splice(0, list.length - max);
    this.ambientMessages.set(channelKey, list);
  }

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
    this.participatedChannels.clear();
    this.dmChannelByUser.clear();
    this.userDisplayNames.clear();
    this.channelNames.clear();
    this.ambientMessages.clear();
    this.botTurns.clear();
  }
}

import { XopcChatModel } from '../model/chat';
import { XopcSecureStore, utf8 } from './secureStore';

export interface XopcCachedModelSelection {
  models: XopcChatModel[];
  modelId: string;
  thinkingLevel: string;
  serviceTier: string;
}

interface XopcCachedAgentCatalog {
  agentId: string;
  defaultId: string;
  models: XopcChatModel[];
  savedAt: number;
}

interface XopcCachedConversationModel {
  conversationId: string;
  modelId: string;
  thinkingLevel: string;
  serviceTier: string;
  savedAt: number;
}

interface XopcCachedModelBucket {
  gatewayId: string;
  deviceId: string;
  agents: XopcCachedAgentCatalog[];
  conversations: XopcCachedConversationModel[];
}

const MODEL_CACHE_KEY: string = 'chat-model-cache.v1';
const MODEL_CACHE_LIMIT: number = 256 * 1024;
const MODEL_CACHE_GATEWAYS: number = 4;
const MODEL_CACHE_AGENTS: number = 16;
const MODEL_CACHE_CONVERSATIONS: number = 64;
const MODEL_CACHE_AGE: number = 7 * 24 * 60 * 60 * 1000;

export class XopcChatModelCache {
  private store: XopcSecureStore;
  private pending: Promise<void> = Promise.resolve();
  private hot: Map<string, XopcCachedModelBucket> = new Map<string, XopcCachedModelBucket>();
  private hydratedGateways: Set<string> = new Set<string>();

  constructor(store: XopcSecureStore = new XopcSecureStore()) { this.store = store; }

  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(job);
    this.pending = operation.then((): void => {}, (_error: Error): void => {});
    return operation;
  }

  private fresh(savedAt: number): boolean {
    const age = Date.now() - savedAt;
    return age >= 0 && age <= MODEL_CACHE_AGE;
  }

  private agentKey(agentId: string): string {
    const trimmed = agentId.trim();
    return trimmed || 'main';
  }

  private sanitizeBucket(bucket: XopcCachedModelBucket): XopcCachedModelBucket {
    const agents = Array.isArray(bucket.agents)
      ? bucket.agents.filter((entry: XopcCachedAgentCatalog): boolean => !!entry
        && typeof entry.agentId === 'string' && !!entry.agentId
        && typeof entry.savedAt === 'number' && this.fresh(entry.savedAt)
        && Array.isArray(entry.models)).slice(-MODEL_CACHE_AGENTS)
      : [];
    const conversations = Array.isArray(bucket.conversations)
      ? bucket.conversations.filter((entry: XopcCachedConversationModel): boolean => !!entry
        && typeof entry.conversationId === 'string' && !!entry.conversationId
        && typeof entry.modelId === 'string' && !!entry.modelId.trim()
        && typeof entry.savedAt === 'number' && this.fresh(entry.savedAt)).slice(-MODEL_CACHE_CONVERSATIONS)
      : [];
    return {
      gatewayId: bucket.gatewayId,
      deviceId: bucket.deviceId,
      agents,
      conversations,
    };
  }

  private async readBuckets(): Promise<XopcCachedModelBucket[]> {
    const raw = await this.store.read(MODEL_CACHE_KEY);
    if (!raw || utf8(raw).length > MODEL_CACHE_LIMIT) return [];
    try {
      const parsed = JSON.parse(raw) as XopcCachedModelBucket[];
      if (!Array.isArray(parsed)) return [];
      const result: XopcCachedModelBucket[] = [];
      for (const item of parsed) {
        if (item && typeof item.gatewayId === 'string' && !!item.gatewayId && typeof item.deviceId === 'string') {
          result.push(this.sanitizeBucket(item));
        }
      }
      return result.slice(-MODEL_CACHE_GATEWAYS);
    } catch (_) {
      return [];
    }
  }

  private rememberBucket(bucket: XopcCachedModelBucket): void {
    this.hot.delete(bucket.gatewayId);
    this.hot.set(bucket.gatewayId, bucket);
    if (this.hot.size > MODEL_CACHE_GATEWAYS) {
      const oldest = Array.from(this.hot.keys())[0];
      if (oldest) this.hot.delete(oldest);
    }
  }

  private resolveFromBucket(
    bucket: XopcCachedModelBucket,
    conversationId: string,
    agentId: string,
  ): XopcCachedModelSelection | undefined {
    const normalizedAgent = this.agentKey(agentId);
    const catalog = bucket.agents.find((entry: XopcCachedAgentCatalog): boolean =>
      entry.agentId === normalizedAgent && this.fresh(entry.savedAt));
    const trimmedConversation = conversationId.trim();
    const conv = trimmedConversation
      ? bucket.conversations.find((entry: XopcCachedConversationModel): boolean =>
        entry.conversationId === trimmedConversation && this.fresh(entry.savedAt))
      : undefined;
    const models = catalog?.models ?? [];
    const modelId = conv?.modelId?.trim() || catalog?.defaultId?.trim() || models[0]?.id?.trim() || '';
    if (!modelId && !models.length) return undefined;
    return {
      models,
      modelId,
      thinkingLevel: conv?.thinkingLevel?.trim() || 'off',
      serviceTier: conv?.serviceTier?.trim() || 'default',
    };
  }

  peek(gatewayId: string, deviceId: string, conversationId: string, agentId: string = ''): XopcCachedModelSelection | undefined {
    if (!gatewayId || !deviceId) return undefined;
    const bucket = this.hot.get(gatewayId);
    if (!bucket || bucket.deviceId !== deviceId) return undefined;
    return this.resolveFromBucket(bucket, conversationId, agentId);
  }

  read(gatewayId: string, deviceId: string, conversationId: string, agentId: string = ''): Promise<XopcCachedModelSelection | undefined> {
    if (!gatewayId || !deviceId) return Promise.resolve(undefined);
    const hotHit = this.peek(gatewayId, deviceId, conversationId, agentId);
    if (hotHit || this.hydratedGateways.has(gatewayId)) return Promise.resolve(hotHit);
    return this.serialize(async (): Promise<XopcCachedModelSelection | undefined> => {
      const buckets = await this.readBuckets();
      const matched = buckets.find((entry: XopcCachedModelBucket): boolean =>
        entry.gatewayId === gatewayId && entry.deviceId === deviceId);
      this.hydratedGateways.add(gatewayId);
      if (matched && !this.hot.has(gatewayId)) {
        this.rememberBucket(matched);
      }
      return this.peek(gatewayId, deviceId, conversationId, agentId);
    });
  }

  private getOrCreateHotBucket(gatewayId: string, deviceId: string): XopcCachedModelBucket {
    const existing = this.hot.get(gatewayId);
    if (existing && existing.deviceId === deviceId) return existing;
    const created: XopcCachedModelBucket = { gatewayId, deviceId, agents: [], conversations: [] };
    this.rememberBucket(created);
    return created;
  }

  saveCatalog(gatewayId: string, deviceId: string, agentId: string, defaultId: string, models: XopcChatModel[]): Promise<void> {
    if (!gatewayId || !deviceId) return Promise.resolve();
    const key = this.agentKey(agentId);
    const entry: XopcCachedAgentCatalog = {
      agentId: key,
      defaultId: defaultId.trim(),
      models: models.slice(0, 200),
      savedAt: Date.now(),
    };
    const hot = this.getOrCreateHotBucket(gatewayId, deviceId);
    hot.agents = hot.agents.filter((item: XopcCachedAgentCatalog): boolean => item.agentId !== key);
    hot.agents.push(entry);
    if (hot.agents.length > MODEL_CACHE_AGENTS) hot.agents = hot.agents.slice(-MODEL_CACHE_AGENTS);
    return this.persistBucket(gatewayId, deviceId);
  }

  saveConversation(
    gatewayId: string,
    deviceId: string,
    conversationId: string,
    modelId: string,
    thinkingLevel: string,
    serviceTier: string,
  ): Promise<void> {
    const cid = conversationId.trim();
    const model = modelId.trim();
    if (!gatewayId || !deviceId || !cid || !model) return Promise.resolve();
    const entry: XopcCachedConversationModel = {
      conversationId: cid,
      modelId: model,
      thinkingLevel: thinkingLevel.trim() || 'off',
      serviceTier: serviceTier.trim() || 'default',
      savedAt: Date.now(),
    };
    const hot = this.getOrCreateHotBucket(gatewayId, deviceId);
    hot.conversations = hot.conversations.filter((item: XopcCachedConversationModel): boolean => item.conversationId !== cid);
    hot.conversations.push(entry);
    if (hot.conversations.length > MODEL_CACHE_CONVERSATIONS) {
      hot.conversations = hot.conversations.slice(-MODEL_CACHE_CONVERSATIONS);
    }
    return this.persistBucket(gatewayId, deviceId);
  }

  private persistBucket(gatewayId: string, deviceId: string): Promise<void> {
    return this.serialize(async (): Promise<void> => {
      const hot = this.hot.get(gatewayId);
      if (!hot || hot.deviceId !== deviceId) return;
      const sanitized = this.sanitizeBucket(hot);
      const retained = (await this.readBuckets()).filter((entry: XopcCachedModelBucket): boolean => entry.gatewayId !== gatewayId);
      retained.push(sanitized);
      const payload = JSON.stringify(retained.slice(-MODEL_CACHE_GATEWAYS));
      if (utf8(payload).length <= MODEL_CACHE_LIMIT) {
        await this.store.write(MODEL_CACHE_KEY, payload);
      }
    });
  }

  remove(gatewayId: string): Promise<void> {
    this.hot.delete(gatewayId);
    this.hydratedGateways.delete(gatewayId);
    return this.serialize(async (): Promise<void> => {
      const retained = (await this.readBuckets()).filter((entry: XopcCachedModelBucket): boolean => entry.gatewayId !== gatewayId);
      if (!retained.length) await this.store.remove(MODEL_CACHE_KEY);
      else await this.store.write(MODEL_CACHE_KEY, JSON.stringify(retained));
    });
  }

  clearMemory(): void {
    this.hot.clear();
    this.hydratedGateways.clear();
  }

  hasMemoryEntries(): boolean {
    return this.hot.size > 0 || this.hydratedGateways.size > 0;
  }

  clearAll(): Promise<void> {
    this.clearMemory();
    return this.serialize(async (): Promise<void> => {
      this.clearMemory();
      await this.store.remove(MODEL_CACHE_KEY);
    });
  }
}

export const chatModelCache: XopcChatModelCache = new XopcChatModelCache();

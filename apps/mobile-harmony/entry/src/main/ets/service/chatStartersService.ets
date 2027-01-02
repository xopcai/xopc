import {
  buildChatStartersPath,
  filterVisibleStarterCards,
  MAX_STARTER_CARDS,
  parseChatStartersResponse,
  parseDismissedStarterIds,
  serializeDismissedStarterIds,
} from '../common/chatStartersProtocol';
import {
  XopcChatStartersResponse,
  XopcStarterCard,
  XopcStarterFeedbackAction,
} from '../model/chatStarters';
import { gatewaySession } from './gatewaySession';
import { activeListScope, XopcListSnapshots } from './listSnapshots';
import { appSettings } from './settings';

const PERSISTED_CACHE_TTL_MS: number = 30 * 60 * 1000;
const DISMISSED_PREF_PREFIX: string = 'chat.starters.dismissed.';
const CACHE_PREF_PREFIX: string = 'chat.starters.cache.';

interface PersistedStarterSnapshot {
  savedAt: number;
  response: XopcChatStartersResponse;
}

interface StarterFeedbackBody {
  cardId: string;
  action: XopcStarterFeedbackAction;
  expectedRevision?: number;
}

interface ProactiveApproveBody {
  action: 'approve';
  idempotencyKey: string;
}

function makeIdempotencyKey(): string {
  return 'starter-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    + '-' + Math.random().toString(36).slice(2, 8);
}

function stablePrefHash(raw: string): string {
  // Deterministic 64-bit FNV-1a-style pair so long gateway/device/query keys never collide on 96-char truncation.
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((code + i * 31) & 0xff), 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function safePrefSuffix(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (clean.length <= 96) return clean;
  return clean.slice(0, 79) + '_' + stablePrefHash(raw);
}

export class XopcChatStartersService {
  private snapshots: XopcListSnapshots<XopcChatStartersResponse> = new XopcListSnapshots<XopcChatStartersResponse>();
  private dismissedCache: Map<string, Set<string>> = new Map<string, Set<string>>();

  private scopeKey(): string {
    const scope = activeListScope();
    return scope || 'local';
  }

  private dismissedPrefKey(scope: string): string {
    return DISMISSED_PREF_PREFIX + safePrefSuffix(scope);
  }

  private cachePrefKey(scope: string, path: string): string {
    return CACHE_PREF_PREFIX + safePrefSuffix(scope + '.' + path);
  }

  dismissedIds(): Set<string> {
    const scope = this.scopeKey();
    const existing = this.dismissedCache.get(scope);
    if (existing) return new Set<string>(existing);
    const saved = parseDismissedStarterIds(appSettings.readPreference(this.dismissedPrefKey(scope)));
    const next = new Set<string>(saved);
    this.dismissedCache.set(scope, next);
    return new Set<string>(next);
  }

  dismissLocalId(id: string): void {
    const trimmed = id.trim();
    if (!trimmed) return;
    const scope = this.scopeKey();
    const current = this.dismissedIds();
    if (current.has(trimmed)) return;
    current.add(trimmed);
    this.dismissedCache.set(scope, current);
    appSettings.writePreference(this.dismissedPrefKey(scope), serializeDismissedStarterIds(Array.from(current)));
  }

  private withVisibleCards(
    response: XopcChatStartersResponse,
    projectId: string,
    nowMs: number = Date.now(),
  ): XopcChatStartersResponse {
    const filtered = filterVisibleStarterCards(response.cards, this.dismissedIds(), nowMs, projectId);
    const copy: XopcChatStartersResponse = {
      greeting: response.greeting,
      scope: response.scope,
      cards: filtered,
      isColdStart: response.isColdStart,
      generatedAt: response.generatedAt,
    };
    return copy;
  }

  private readPersistedSnapshot(scope: string, path: string, nowMs: number): XopcChatStartersResponse | undefined {
    const raw = appSettings.readPreference(this.cachePrefKey(scope, path));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as PersistedStarterSnapshot;
      if (!parsed || typeof parsed.savedAt !== 'number' || nowMs - parsed.savedAt > PERSISTED_CACHE_TTL_MS) {
        return undefined;
      }
      return parseChatStartersResponse(JSON.stringify(parsed.response));
    } catch (_) {
      return undefined;
    }
  }

  private writePersistedSnapshot(scope: string, path: string, response: XopcChatStartersResponse, savedAt: number): void {
    try {
      const entry: PersistedStarterSnapshot = { savedAt, response };
      appSettings.writePreference(this.cachePrefKey(scope, path), JSON.stringify(entry));
    } catch (_) {
      // Best-effort local SWR persistence.
    }
  }

  cached(language: string, projectId: string = '', nowMs: number = Date.now()): XopcChatStartersResponse | undefined {
    const scope = activeListScope();
    if (!scope) return undefined;
    const path = buildChatStartersPath(language, projectId, MAX_STARTER_CARDS);
    const memory = this.snapshots.read(scope, path);
    if (memory) return this.withVisibleCards(memory, projectId, nowMs);
    const disk = this.readPersistedSnapshot(scope, path, nowMs);
    if (!disk) return undefined;
    this.snapshots.write(scope, path, disk, nowMs);
    return this.withVisibleCards(disk, projectId, nowMs);
  }

  async load(language: string, projectId: string = ''): Promise<XopcChatStartersResponse> {
    const scope = activeListScope();
    const path = buildChatStartersPath(language, projectId, MAX_STARTER_CARDS);
    const requestedAt = Date.now();
    const raw = await gatewaySession.request(path, 'GET');
    const parsed = parseChatStartersResponse(raw);
    if (scope && activeListScope() === scope) {
      this.snapshots.write(scope, path, parsed, requestedAt);
      this.writePersistedSnapshot(scope, path, parsed, requestedAt);
    }
    return this.withVisibleCards(parsed, projectId, Date.now());
  }

  async refresh(language: string, projectId: string = ''): Promise<XopcChatStartersResponse> {
    const scope = activeListScope();
    const cachePath = buildChatStartersPath(language, projectId, MAX_STARTER_CARDS, '', false);
    const refreshPath = buildChatStartersPath(language, projectId, MAX_STARTER_CARDS, '', true);
    const requestedAt = Date.now();
    let raw: string;
    try {
      raw = await gatewaySession.request(refreshPath, 'POST', '{}');
    } catch (_) {
      raw = await gatewaySession.request(cachePath, 'GET');
    }
    const parsed = parseChatStartersResponse(raw);
    if (scope && activeListScope() === scope) {
      this.snapshots.write(scope, cachePath, parsed, requestedAt);
      this.writePersistedSnapshot(scope, cachePath, parsed, requestedAt);
    }
    return this.withVisibleCards(parsed, projectId, Date.now());
  }

  removeCardFromCache(cardId: string, language: string, projectId: string = ''): void {
    const scope = activeListScope();
    if (!scope || !cardId) return;
    const path = buildChatStartersPath(language, projectId, MAX_STARTER_CARDS);
    const cached = this.snapshots.read(scope, path);
    if (!cached) return;
    const remaining = cached.cards.filter((item: XopcStarterCard): boolean => item.id !== cardId);
    const next: XopcChatStartersResponse = {
      greeting: cached.greeting,
      scope: cached.scope,
      cards: remaining,
      isColdStart: cached.isColdStart,
      generatedAt: cached.generatedAt,
    };
    const nowMs = Date.now();
    this.snapshots.write(scope, path, next, nowMs);
    this.writePersistedSnapshot(scope, path, next, nowMs);
  }

  hasCachedSnapshots(): boolean {
    return this.snapshots.hasEntries();
  }

  async clearAllCaches(): Promise<void> {
    // Only clear starter response caches; never touch dismissed starter ids.
    this.snapshots.clear();
    await appSettings.removePreferencesByPrefix(CACHE_PREF_PREFIX);
  }

  async submitFeedback(
    card: XopcStarterCard,
    action: XopcStarterFeedbackAction,
    language: string = 'en',
    projectId: string = '',
  ): Promise<void> {
    this.removeCardFromCache(card.id, language, projectId);
    const target = card.feedbackTarget;
    if (target?.kind === 'readiness_idea' && (action === 'already_done' || action === 'less_like_this')) {
      this.dismissLocalId(target.targetId);
      this.dismissLocalId(card.id);
    }
    const body: StarterFeedbackBody = {
      cardId: card.id, action: action, expectedRevision: target?.expectedRevision,
    };
    await gatewaySession.request('/api/chat/starters/feedback', 'POST', JSON.stringify(body));
  }

  async runBackgroundAction(
    card: XopcStarterCard,
    language: string = 'en',
    projectId: string = '',
  ): Promise<void> {
    const action = card.backgroundAction;
    if (!action) return;
    const idempotencyKey = makeIdempotencyKey();
    const encodedId = encodeURIComponent(action.targetId);

    if (action.kind === 'approve_proactive_item') {
      const body: ProactiveApproveBody = {
        action: 'approve',
        idempotencyKey,
      };
      await gatewaySession.request(
        '/api/proactive/inbox/' + encodedId + '/act',
        'POST',
        JSON.stringify(body),
        idempotencyKey,
      );
      this.removeCardFromCache(card.id, language, projectId);
    }
  }
}

export const chatStartersService: XopcChatStartersService = new XopcChatStartersService();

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

const SNOOZE_DURATION_MS: number = 4 * 60 * 60 * 1000;
const DISCUSSED_SNOOZE_MS: number = 24 * 60 * 60 * 1000;
const PERSISTED_CACHE_TTL_MS: number = 30 * 60 * 1000;
const DISMISSED_PREF_PREFIX: string = 'chat.starters.dismissed.';
const CACHE_PREF_PREFIX: string = 'chat.starters.cache.';

interface PersistedStarterSnapshot {
  savedAt: number;
  response: XopcChatStartersResponse;
}

interface OpportunityFeedbackBody {
  idempotencyKey: string;
  expectedRevision: number;
  kind: 'already_done' | 'snoozed' | 'less_like_this';
  reasonCode?: string;
  snoozedUntil?: number;
}

interface OpportunityActionBody {
  mode: 'start' | 'discuss';
  expectedRevision: number;
  idempotencyKey: string;
}

interface AttentionSyncBody {
  itemKey: string;
  surface: string;
  action: string;
  untilMs?: number;
}

interface ProactiveSnoozeBody {
  action: 'snooze';
  idempotencyKey: string;
  untilMs: number;
}

interface ProactiveMuteBody {
  action: 'mute_rule';
  idempotencyKey: string;
  mode: 'digest_only';
}

interface ProactiveApproveBody {
  action: 'approve';
  idempotencyKey: string;
}

interface FollowUpMatterPatchBody {
  expectedRevision?: number;
  status: 'paused' | 'resolved';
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
    if (response.clarification) copy.clarification = response.clarification;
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
    if (cached.clarification) next.clarification = cached.clarification;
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

  private async syncAttentionConsumption(cardId: string, action: XopcStarterFeedbackAction): Promise<void> {
    const syncAction = action === 'discussed'
      ? 'consumed'
      : action === 'already_done'
        ? 'done'
        : action === 'snoozed'
          ? 'snoozed'
          : 'muted';
    const bodyObj: AttentionSyncBody = {
      itemKey: cardId,
      surface: 'mobile_starter',
      action: syncAction,
    };
    if (action === 'snoozed') {
      bodyObj.untilMs = Date.now() + SNOOZE_DURATION_MS;
    }
    try {
      await gatewaySession.request('/api/proactivity/attention-sync/consume', 'POST', JSON.stringify(bodyObj));
    } catch (_) {
      // Best-effort cross-surface sync.
    }
  }

  async submitFeedback(
    card: XopcStarterCard,
    action: XopcStarterFeedbackAction,
    language: string = 'en',
    projectId: string = '',
  ): Promise<void> {
    this.removeCardFromCache(card.id, language, projectId);
    const target = card.feedbackTarget;
    if (!target) {
      this.dismissLocalId(card.id);
      await this.syncAttentionConsumption(card.id, action);
      return;
    }

    if (target.kind === 'readiness_idea') {
      this.dismissLocalId(target.targetId);
      this.dismissLocalId(card.id);
      await this.syncAttentionConsumption(card.id, action);
      return;
    }

    const idempotencyKey = makeIdempotencyKey();
    const encodedId = encodeURIComponent(target.targetId);

    if (target.kind === 'home_opportunity') {
      const expectedRevision = target.expectedRevision ?? 1;
      if (action === 'discussed') {
        const discussBody: OpportunityActionBody = {
          mode: 'discuss',
          expectedRevision,
          idempotencyKey,
        };
        await gatewaySession.request(
          '/api/home/opportunities/' + encodedId + '/action',
          'POST',
          JSON.stringify(discussBody),
          idempotencyKey,
        );
      } else {
        const body: OpportunityFeedbackBody = {
          idempotencyKey,
          expectedRevision,
          kind: action,
        };
        if (action === 'snoozed') {
          body.snoozedUntil = Date.now() + SNOOZE_DURATION_MS;
        }
        await gatewaySession.request(
          '/api/home/opportunities/' + encodedId + '/feedback',
          'POST',
          JSON.stringify(body),
          idempotencyKey,
        );
      }
      await this.syncAttentionConsumption(card.id, action);
      return;
    }

    if (target.kind === 'proactive_item') {
      if (action === 'less_like_this') {
        const muteBody: ProactiveMuteBody = {
          action: 'mute_rule',
          idempotencyKey,
          mode: 'digest_only',
        };
        await gatewaySession.request(
          '/api/proactive/inbox/' + encodedId + '/act',
          'POST',
          JSON.stringify(muteBody),
          idempotencyKey,
        );
      } else {
        const snoozeBody: ProactiveSnoozeBody = {
          action: 'snooze',
          idempotencyKey,
          untilMs: Date.now() + (action === 'snoozed' ? SNOOZE_DURATION_MS : DISCUSSED_SNOOZE_MS),
        };
        await gatewaySession.request(
          '/api/proactive/inbox/' + encodedId + '/act',
          'POST',
          JSON.stringify(snoozeBody),
          idempotencyKey,
        );
      }
      await this.syncAttentionConsumption(card.id, action);
      return;
    }

    if (target.kind === 'follow_up_matter') {
      if (action !== 'discussed') {
        const patchBody: FollowUpMatterPatchBody = {
          status: action === 'already_done' ? 'resolved' : 'paused',
        };
        if (target.expectedRevision !== undefined) {
          patchBody.expectedRevision = target.expectedRevision;
        }
        await gatewaySession.request(
          '/api/proactivity/matters/' + encodedId,
          'PATCH',
          JSON.stringify(patchBody),
          idempotencyKey,
        );
      }
      await this.syncAttentionConsumption(card.id, action);
    }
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

    if (action.kind === 'start_opportunity') {
      const body: OpportunityActionBody = {
        mode: 'start',
        expectedRevision: action.expectedRevision ?? 1,
        idempotencyKey,
      };
      await gatewaySession.request(
        '/api/home/opportunities/' + encodedId + '/action',
        'POST',
        JSON.stringify(body),
        idempotencyKey,
      );
      this.removeCardFromCache(card.id, language, projectId);
      return;
    }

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

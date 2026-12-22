import { XopcSecureStore } from './secureStore';

export const NEW_SESSION_PREFERENCES_VERSION: number = 1;

export interface XopcChatProjectScope {
  kind: string;
  projectId?: string;
}

export interface XopcAgentModelPreference {
  modelRef: string;
  thinkingLevel?: string;
  thinkingByModel?: Record<string, string>;
}

export type XopcLastChatTab = 'conversations' | 'ada';

export interface XopcLastConversationReference {
  id: string;
  title?: string;
  agentId?: string;
  projectId?: string;
}

export interface XopcNewSessionPreferences {
  version: number;
  selectedAgentId?: string;
  modelByAgent: Record<string, XopcAgentModelPreference>;
  lastChatScope: XopcChatProjectScope;
  lastConversation?: XopcLastConversationReference;
  lastChatTab?: XopcLastChatTab;
}

export interface XopcNewSessionProjectIntent {
  kind: string;
  projectId?: string;
}

export interface XopcNewSessionContext {
  currentAgentId?: string;
  currentProjectId?: string;
  projectDefaultAgentId?: string;
  selectedAgentId?: string;
  defaultAgentId?: string;
  lastChatScope?: XopcChatProjectScope;
}

export function normalizePrefValue(value?: string | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeAgentId(value?: string | null): string {
  return normalizePrefValue(value).toLowerCase();
}

export function createDefaultNewSessionPreferences(): XopcNewSessionPreferences {
  return {
    version: NEW_SESSION_PREFERENCES_VERSION,
    modelByAgent: {},
    lastChatScope: { kind: 'none' },
  };
}

function parseProjectScope(scope?: XopcChatProjectScope): XopcChatProjectScope {
  if (scope && scope.kind === 'project') {
    const projectId = normalizePrefValue(scope.projectId);
    if (projectId) return { kind: 'project', projectId };
  }
  return { kind: 'none' };
}

export function normalizeLastChatTab(value?: string | null): XopcLastChatTab | undefined {
  const normalized = normalizePrefValue(value).toLowerCase();
  if (normalized === 'ada') return 'ada';
  if (normalized === 'conversations') return 'conversations';
  return undefined;
}

export function parseLastConversation(
  source?: XopcLastConversationReference,
): XopcLastConversationReference | undefined {
  if (!source) return undefined;
  const id = normalizePrefValue(source.id);
  if (!id) return undefined;
  const result: XopcLastConversationReference = { id };
  const title = normalizePrefValue(source.title);
  if (title) result.title = title;
  const agentId = normalizeAgentId(source.agentId);
  if (agentId) result.agentId = agentId;
  const projectId = normalizePrefValue(source.projectId);
  if (projectId) result.projectId = projectId;
  return result;
}

function copyThinkingByModel(source?: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  if (!source) return result;
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = normalizePrefValue(keys[i]);
    const level = normalizePrefValue(source[keys[i]]);
    if (key && level) result[key] = level;
  }
  return result;
}

export function parseNewSessionPreferences(raw?: string): XopcNewSessionPreferences {
  const fallback = createDefaultNewSessionPreferences();
  if (!raw || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw) as XopcNewSessionPreferences;
    if (!parsed || parsed.version !== NEW_SESSION_PREFERENCES_VERSION) return fallback;
    const selectedAgentId = normalizeAgentId(parsed.selectedAgentId);
    const modelByAgent: Record<string, XopcAgentModelPreference> = {};
    if (parsed.modelByAgent && typeof parsed.modelByAgent === 'object') {
      const agentKeys = Object.keys(parsed.modelByAgent);
      for (let i = 0; i < agentKeys.length; i++) {
        const rawKey = agentKeys[i];
        const agentKey = normalizeAgentId(rawKey);
        const entry = parsed.modelByAgent[rawKey];
        if (!agentKey || !entry) continue;
        const modelRef = normalizePrefValue(entry.modelRef);
        if (!modelRef) continue;
        const thinkingLevel = normalizePrefValue(entry.thinkingLevel);
        const thinkingByModel = copyThinkingByModel(entry.thinkingByModel);
        const normalizedEntry: XopcAgentModelPreference = { modelRef };
        if (thinkingLevel) normalizedEntry.thinkingLevel = thinkingLevel;
        if (Object.keys(thinkingByModel).length > 0) normalizedEntry.thinkingByModel = thinkingByModel;
        modelByAgent[agentKey] = normalizedEntry;
      }
    }
    const result: XopcNewSessionPreferences = {
      version: NEW_SESSION_PREFERENCES_VERSION,
      modelByAgent,
      lastChatScope: parseProjectScope(parsed.lastChatScope),
    };
    if (selectedAgentId) result.selectedAgentId = selectedAgentId;
    const lastConversation = parseLastConversation(parsed.lastConversation);
    if (lastConversation) result.lastConversation = lastConversation;
    const lastChatTab = normalizeLastChatTab(parsed.lastChatTab);
    if (lastChatTab) result.lastChatTab = lastChatTab;
    return result;
  } catch (_) {
    return fallback;
  }
}

function cloneModelByAgent(source: Record<string, XopcAgentModelPreference>): Record<string, XopcAgentModelPreference> {
  const copy: Record<string, XopcAgentModelPreference> = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const entry = source[key];
    if (!entry) continue;
    const cloned: XopcAgentModelPreference = { modelRef: entry.modelRef };
    if (entry.thinkingLevel) cloned.thinkingLevel = entry.thinkingLevel;
    const byModel = copyThinkingByModel(entry.thinkingByModel);
    if (Object.keys(byModel).length > 0) cloned.thinkingByModel = byModel;
    copy[key] = cloned;
  }
  return copy;
}

function copyBasePreferences(preferences: XopcNewSessionPreferences): XopcNewSessionPreferences {
  const next: XopcNewSessionPreferences = {
    version: NEW_SESSION_PREFERENCES_VERSION,
    modelByAgent: cloneModelByAgent(preferences.modelByAgent),
    lastChatScope: parseProjectScope(preferences.lastChatScope),
  };
  if (preferences.selectedAgentId) next.selectedAgentId = preferences.selectedAgentId;
  const lastConversation = parseLastConversation(preferences.lastConversation);
  if (lastConversation) next.lastConversation = lastConversation;
  const lastChatTab = normalizeLastChatTab(preferences.lastChatTab);
  if (lastChatTab) next.lastChatTab = lastChatTab;
  return next;
}

export function withSelectedAgent(
  preferences: XopcNewSessionPreferences,
  agentId?: string | null,
): XopcNewSessionPreferences {
  const normalized = normalizeAgentId(agentId);
  const next = copyBasePreferences(preferences);
  if (normalized) next.selectedAgentId = normalized;
  else delete next.selectedAgentId;
  return next;
}

export function withLastChatScope(
  preferences: XopcNewSessionPreferences,
  projectId?: string | null,
): XopcNewSessionPreferences {
  const normalized = normalizePrefValue(projectId);
  const next = copyBasePreferences(preferences);
  next.lastChatScope = normalized ? { kind: 'project', projectId: normalized } : { kind: 'none' };
  return next;
}

export function withLastConversation(
  preferences: XopcNewSessionPreferences,
  reference?: XopcLastConversationReference,
): XopcNewSessionPreferences {
  const next = copyBasePreferences(preferences);
  const sanitized = parseLastConversation(reference);
  if (sanitized) next.lastConversation = sanitized;
  else delete next.lastConversation;
  return next;
}

export function withUpdatedLastConversationTitle(
  preferences: XopcNewSessionPreferences,
  id: string,
  title?: string | null,
): XopcNewSessionPreferences {
  const normalizedId = normalizePrefValue(id);
  const existing = parseLastConversation(preferences.lastConversation);
  if (!normalizedId || !existing || existing.id !== normalizedId) return preferences;
  const updated: XopcLastConversationReference = { id: existing.id };
  const normalizedTitle = normalizePrefValue(title);
  if (normalizedTitle) updated.title = normalizedTitle;
  if (existing.agentId) updated.agentId = existing.agentId;
  if (existing.projectId) updated.projectId = existing.projectId;
  return withLastConversation(preferences, updated);
}

export function clearingLastConversation(
  preferences: XopcNewSessionPreferences,
  matchingId: string,
): XopcNewSessionPreferences {
  const normalizedId = normalizePrefValue(matchingId);
  if (!normalizedId || preferences.lastConversation?.id !== normalizedId) return preferences;
  return withLastConversation(preferences, undefined);
}

export function withLastChatTab(
  preferences: XopcNewSessionPreferences,
  tab?: XopcLastChatTab,
): XopcNewSessionPreferences {
  const next = copyBasePreferences(preferences);
  const normalized = normalizeLastChatTab(tab);
  if (normalized) next.lastChatTab = normalized;
  else delete next.lastChatTab;
  return next;
}

export function withAgentModelPreference(
  preferences: XopcNewSessionPreferences,
  agentId: string,
  modelRef?: string | null,
  thinkingLevel?: string | null,
): XopcNewSessionPreferences {
  const agentKey = normalizeAgentId(agentId);
  if (!agentKey) return preferences;
  const modelByAgent = cloneModelByAgent(preferences.modelByAgent);
  const normalizedModel = normalizePrefValue(modelRef);
  if (!normalizedModel) {
    const filtered: Record<string, XopcAgentModelPreference> = {};
    const keys = Object.keys(modelByAgent);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== agentKey) filtered[keys[i]] = modelByAgent[keys[i]];
    }
    const nextRemoved = copyBasePreferences(preferences);
    nextRemoved.modelByAgent = filtered;
    return nextRemoved;
  }
  const existing = modelByAgent[agentKey];
  const normalizedThinking = normalizePrefValue(thinkingLevel);
  const thinkingByModel = copyThinkingByModel(existing?.thinkingByModel);
  if (existing && existing.thinkingLevel) {
    const prevThinking = normalizePrefValue(existing.thinkingLevel);
    if (prevThinking) thinkingByModel[existing.modelRef] = prevThinking;
  }
  if (normalizedThinking) {
    thinkingByModel[normalizedModel] = normalizedThinking;
  }
  const entry: XopcAgentModelPreference = { modelRef: normalizedModel };
  if (normalizedThinking) entry.thinkingLevel = normalizedThinking;
  if (Object.keys(thinkingByModel).length > 0) entry.thinkingByModel = thinkingByModel;
  modelByAgent[agentKey] = entry;
  const next = copyBasePreferences(preferences);
  next.modelByAgent = modelByAgent;
  return next;
}

export function modelPreferenceForAgent(
  preferences: XopcNewSessionPreferences,
  agentId: string,
): XopcAgentModelPreference | undefined {
  const agentKey = normalizeAgentId(agentId);
  return agentKey ? preferences.modelByAgent[agentKey] : undefined;
}

export function thinkingForModel(
  preference: XopcAgentModelPreference | undefined,
  modelId: string,
): string | undefined {
  if (!preference) return undefined;
  const target = normalizePrefValue(modelId);
  if (!target) return normalizePrefValue(preference.thinkingLevel) || undefined;
  const byModel = preference.thinkingByModel?.[target];
  if (byModel && byModel.trim()) return byModel.trim();
  if (preference.modelRef === target && preference.thinkingLevel?.trim()) {
    return preference.thinkingLevel.trim();
  }
  return undefined;
}

export function resolveProjectScope(
  intent: XopcNewSessionProjectIntent,
  context: XopcNewSessionContext,
): XopcChatProjectScope {
  if (intent.kind === 'project') {
    const projectId = normalizePrefValue(intent.projectId);
    return projectId ? { kind: 'project', projectId } : { kind: 'none' };
  }
  if (intent.kind === 'none') return { kind: 'none' };
  if (intent.kind === 'inherit-current') {
    const projectId = normalizePrefValue(context.currentProjectId);
    return projectId ? { kind: 'project', projectId } : { kind: 'none' };
  }
  return parseProjectScope(context.lastChatScope);
}

export function resolveNewSessionAgentId(
  intentProject: XopcNewSessionProjectIntent,
  explicitAgentId: string | undefined,
  context: XopcNewSessionContext,
): string {
  const explicit = normalizeAgentId(explicitAgentId);
  if (explicit) return explicit;
  if (intentProject.kind === 'inherit-current') {
    const current = normalizeAgentId(context.currentAgentId);
    if (current) return current;
  }
  const projectDefault = normalizeAgentId(context.projectDefaultAgentId);
  if (projectDefault) return projectDefault;
  const selected = normalizeAgentId(context.selectedAgentId);
  if (selected) return selected;
  const fallback = normalizeAgentId(context.defaultAgentId);
  if (fallback) return fallback;
  return 'main';
}

export function chooseModelThinking(
  options: string[],
  initialValue?: string,
  current?: string,
  remembered?: string,
): string {
  const candidates = [normalizePrefValue(remembered), normalizePrefValue(current)];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate && options.includes(candidate)) return candidate;
  }
  const initial = normalizePrefValue(initialValue);
  if (initial && (options.length === 0 || options.includes(initial))) return initial;
  return options.length > 0 ? options[0] : 'off';
}

const PREFS_KEY_PREFIX: string = 'new-session-prefs.v1.';

export class XopcNewSessionPreferencesStore {
  private store: XopcSecureStore;
  private hot: Map<string, XopcNewSessionPreferences> = new Map<string, XopcNewSessionPreferences>();
  private pending: Promise<void> = Promise.resolve();

  constructor(store: XopcSecureStore = new XopcSecureStore()) {
    this.store = store;
  }

  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(job);
    this.pending = operation.then((): void => {}, (_error: Error): void => {});
    return operation;
  }

  private storageKey(gatewayId: string): string {
    return PREFS_KEY_PREFIX + gatewayId;
  }

  peek(gatewayId: string): XopcNewSessionPreferences | undefined {
    const scope = normalizePrefValue(gatewayId);
    return scope ? this.hot.get(scope) : undefined;
  }

  peekModelPreference(gatewayId: string, agentId: string): XopcAgentModelPreference | undefined {
    const cached = this.peek(gatewayId);
    return cached ? modelPreferenceForAgent(cached, agentId) : undefined;
  }

  async read(gatewayId: string): Promise<XopcNewSessionPreferences> {
    const scope = normalizePrefValue(gatewayId);
    if (!scope) return createDefaultNewSessionPreferences();
    const cached = this.hot.get(scope);
    if (cached) return cached;
    if (typeof this.store.read !== 'function') {
      const empty = createDefaultNewSessionPreferences();
      this.hot.set(scope, empty);
      return empty;
    }
    const raw = await this.store.read(this.storageKey(scope));
    const parsed = parseNewSessionPreferences(raw);
    this.hot.set(scope, parsed);
    return parsed;
  }

  async rememberSelectedAgent(gatewayId: string, agentId?: string | null): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withSelectedAgent(current, agentId));
  }

  async rememberLastChatScope(gatewayId: string, projectId?: string | null): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withLastChatScope(current, projectId));
  }

  async rememberLastConversation(
    gatewayId: string,
    reference?: XopcLastConversationReference,
  ): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withLastConversation(current, reference));
  }

  async updateLastConversationTitle(
    gatewayId: string,
    id: string,
    title?: string | null,
  ): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withUpdatedLastConversationTitle(current, id, title));
  }

  async clearLastConversation(gatewayId: string, matchingId: string): Promise<XopcNewSessionPreferences> {
    const scope = normalizePrefValue(gatewayId);
    if (scope) {
      const cached = this.hot.get(scope);
      if (cached) {
        this.hot.set(scope, clearingLastConversation(cached, matchingId));
      }
    }
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      clearingLastConversation(current, matchingId));
  }

  async rememberLastChatTab(gatewayId: string, tab?: XopcLastChatTab): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withLastChatTab(current, tab));
  }

  async rememberAgentModel(
    gatewayId: string,
    agentId: string,
    modelRef?: string | null,
    thinkingLevel?: string | null,
  ): Promise<XopcNewSessionPreferences> {
    return this.update(gatewayId, (current: XopcNewSessionPreferences): XopcNewSessionPreferences =>
      withAgentModelPreference(current, agentId, modelRef, thinkingLevel));
  }

  async remove(gatewayId: string): Promise<void> {
    const scope = normalizePrefValue(gatewayId);
    if (!scope) return;
    this.hot.delete(scope);
    await this.serialize(async (): Promise<void> => {
      if (typeof this.store.remove === 'function') {
        await this.store.remove(this.storageKey(scope));
      }
    });
  }

  private async update(
    gatewayId: string,
    mutate: (current: XopcNewSessionPreferences) => XopcNewSessionPreferences,
  ): Promise<XopcNewSessionPreferences> {
    const scope = normalizePrefValue(gatewayId);
    if (!scope) return createDefaultNewSessionPreferences();
    return this.serialize(async (): Promise<XopcNewSessionPreferences> => {
      const current = await this.read(scope);
      const next = mutate(current);
      this.hot.set(scope, next);
      if (typeof this.store.write === 'function') {
        await this.store.write(this.storageKey(scope), JSON.stringify(next));
      }
      return next;
    });
  }
}

export const newSessionPreferences: XopcNewSessionPreferencesStore = new XopcNewSessionPreferencesStore();

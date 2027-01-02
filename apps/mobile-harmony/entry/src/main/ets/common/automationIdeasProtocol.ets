import {
  XopcAutomationIdea,
  XopcAutomationIdeaActivationMode,
  XopcAutomationIdeaCapability,
  XopcAutomationIdeaCategory,
  XopcAutomationIdeaDraft,
  XopcAutomationIdeaSource,
  XopcAutomationIdeasResponse,
} from '../model/automationIdeas';

interface RawDraft {
  name?: string;
  description?: string;
  cron?: string;
  tz?: string;
  cadenceLabel?: string;
  instruction?: string;
  projectId?: string;
}

interface RawCapability {
  id?: string;
  label?: string;
  connected?: boolean;
  setupHref?: string;
}

interface RawIdea {
  id?: string;
  intentKey?: string;
  source?: string;
  category?: string;
  icon?: string;
  title?: string;
  summary?: string;
  cadenceLabel?: string;
  reason?: string;
  prompt?: string;
  activationMode?: string;
  draft?: RawDraft;
  requiredCapabilities?: RawCapability[];
  projectId?: string;
  projectName?: string;
  graduated?: boolean;
  score?: number;
}

interface RawCategory {
  id?: string;
  label?: string;
  count?: number;
}

interface RawScope {
  kind?: string;
  projectId?: string;
  projectName?: string;
}

interface RawPayload {
  scope?: RawScope;
  catalogSource?: string;
  featured?: RawIdea[];
  catalog?: RawIdea[];
  categories?: RawCategory[];
  personalizedCount?: number;
  generatedAt?: number;
}

interface RawEnvelope {
  ok?: boolean;
  payload?: RawPayload;
}

const VALID_PROJECT_ID: RegExp = /^[A-Za-z0-9_.:-]{1,128}$/;

export function normalizeAutomationIdeasLocale(language: string): string {
  return language.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function buildAutomationIdeasPath(
  language: string,
  projectId: string = '',
  limit: number = 3,
  refresh: boolean = false,
): string {
  const locale = normalizeAutomationIdeasLocale(language);
  const clamped = Math.min(Math.max(Math.floor(limit), 1), 6);
  const base = refresh ? '/api/automations/ideas/refresh' : '/api/automations/ideas';
  let path = base + '?locale=' + encodeURIComponent(locale) + '&limit=' + String(clamped);
  const cleanProject = projectId.trim();
  if (cleanProject && VALID_PROJECT_ID.test(cleanProject)) {
    path += '&projectId=' + encodeURIComponent(cleanProject);
  }
  return path;
}

function cleanStr(raw?: string): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function parseSource(raw?: string): XopcAutomationIdeaSource {
  if (raw === 'personalized' || raw === 'autonomy_promotion' || raw === 'store') return raw;
  return 'builtin';
}

function parseActivationMode(raw?: string): XopcAutomationIdeaActivationMode {
  if (raw === 'quick_create' || raw === 'connect_capability') return raw;
  return 'chat_setup';
}

function parseDraft(raw?: RawDraft): XopcAutomationIdeaDraft | undefined {
  if (!raw) return undefined;
  const name = cleanStr(raw.name);
  const cron = cleanStr(raw.cron);
  const instruction = cleanStr(raw.instruction);
  if (!name || !cron || !instruction) return undefined;
  const draft: XopcAutomationIdeaDraft = {
    name,
    cron,
    cadenceLabel: cleanStr(raw.cadenceLabel),
    instruction,
  };
  const description = cleanStr(raw.description);
  if (description) draft.description = description;
  const tz = cleanStr(raw.tz);
  if (tz) draft.tz = tz;
  const projectId = cleanStr(raw.projectId);
  if (projectId) draft.projectId = projectId;
  return draft;
}

function parseIdea(raw?: RawIdea): XopcAutomationIdea | undefined {
  if (!raw) return undefined;
  const id = cleanStr(raw.id);
  const title = cleanStr(raw.title);
  const prompt = cleanStr(raw.prompt);
  if (!id || !title || !prompt) return undefined;
  const caps: XopcAutomationIdeaCapability[] = [];
  if (Array.isArray(raw.requiredCapabilities)) {
    for (const item of raw.requiredCapabilities) {
      const capId = cleanStr(item?.id);
      if (!capId) continue;
      const cap: XopcAutomationIdeaCapability = {
        id: capId,
        label: cleanStr(item?.label) || capId,
        connected: item?.connected === true,
      };
      const setupHref = cleanStr(item?.setupHref);
      if (setupHref) cap.setupHref = setupHref;
      caps.push(cap);
    }
  }
  const idea: XopcAutomationIdea = {
    id,
    intentKey: cleanStr(raw.intentKey) || id,
    source: parseSource(raw.source),
    category: cleanStr(raw.category) || 'daily',
    icon: cleanStr(raw.icon) || 'sparkles',
    title,
    summary: cleanStr(raw.summary) || prompt,
    cadenceLabel: cleanStr(raw.cadenceLabel),
    prompt,
    activationMode: parseActivationMode(raw.activationMode),
    requiredCapabilities: caps,
    graduated: raw.graduated === true,
    score: typeof raw.score === 'number' ? raw.score : 0,
  };
  const reason = cleanStr(raw.reason);
  if (reason) idea.reason = reason;
  const draft = parseDraft(raw.draft);
  if (draft) idea.draft = draft;
  const projectId = cleanStr(raw.projectId);
  if (projectId) idea.projectId = projectId;
  const projectName = cleanStr(raw.projectName);
  if (projectName) idea.projectName = projectName;
  return idea;
}

export function parseAutomationIdeasResponse(rawJson: string): XopcAutomationIdeasResponse {
  const envelope = JSON.parse(rawJson) as RawEnvelope;
  const payload = envelope?.payload ?? (envelope as RawPayload);
  const featured: XopcAutomationIdea[] = [];
  if (Array.isArray(payload?.featured)) {
    for (const item of payload.featured) {
      const parsed = parseIdea(item);
      if (parsed) featured.push(parsed);
    }
  }
  const catalog: XopcAutomationIdea[] = [];
  if (Array.isArray(payload?.catalog)) {
    for (const item of payload.catalog) {
      const parsed = parseIdea(item);
      if (parsed) catalog.push(parsed);
    }
  }
  const categories: XopcAutomationIdeaCategory[] = [];
  if (Array.isArray(payload?.categories)) {
    for (const item of payload.categories) {
      const id = cleanStr(item?.id);
      if (!id) continue;
      categories.push({
        id,
        label: cleanStr(item?.label) || id,
        count: typeof item?.count === 'number' ? item.count : 0,
      });
    }
  }
  const scopeKind = payload?.scope?.kind === 'project' ? 'project' : 'workspace';
  const catalogSource = payload?.catalogSource === 'store' || payload?.catalogSource === 'cache'
    ? payload.catalogSource
    : 'builtin';
  return {
    scope: {
      kind: scopeKind,
      projectId: cleanStr(payload?.scope?.projectId) || undefined,
      projectName: cleanStr(payload?.scope?.projectName) || undefined,
    },
    catalogSource,
    featured,
    catalog,
    categories,
    personalizedCount: typeof payload?.personalizedCount === 'number' ? payload.personalizedCount : 0,
    generatedAt: typeof payload?.generatedAt === 'number' ? payload.generatedAt : 0,
  };
}

export function selectAutomationIdeaBatch(
  response: XopcAutomationIdeasResponse | undefined,
  dismissedIds: Set<string>,
  batchIndex: number,
  pageSize: number = 3,
): XopcAutomationIdea[] {
  if (!response) return [];
  const actionable = response.catalog.filter((item: XopcAutomationIdea): boolean =>
    !dismissedIds.has(item.id) && item.activationMode !== 'connect_capability');
  const pool = actionable.length > 0
    ? actionable
    : response.catalog.filter((item: XopcAutomationIdea): boolean => !dismissedIds.has(item.id));
  if (batchIndex === 0) {
    const featured = response.featured.filter((item: XopcAutomationIdea): boolean => !dismissedIds.has(item.id));
    if (featured.length > 0) {
      const seen = new Set<string>(featured.map((item: XopcAutomationIdea): string => item.id));
      const extras = pool.filter((item: XopcAutomationIdea): boolean => !seen.has(item.id));
      return featured.concat(extras).slice(0, pageSize);
    }
  }
  if (pool.length <= pageSize) return pool;
  const start = (batchIndex * pageSize) % pool.length;
  const out: XopcAutomationIdea[] = [];
  for (let i = 0; i < pageSize; i++) {
    out.push(pool[(start + i) % pool.length]);
  }
  return out;
}

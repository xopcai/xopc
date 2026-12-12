import {
  XopcChatStartersResponse,
  XopcStarterBackgroundAction,
  XopcStarterBackgroundActionKind,
  XopcStarterCard,
  XopcStarterCitation,
  XopcStarterCitationSourceType,
  XopcStarterClarification,
  XopcStarterClarificationOption,
  XopcStarterContextBinding,
  XopcStarterFeedbackKind,
  XopcStarterFeedbackTarget,
  XopcStarterGreeting,
  XopcStarterGreetingCopy,
  XopcStarterIconKind,
  XopcStarterScope,
  XopcStarterSource,
  XopcStarterSummarySegment,
  XopcStarterSummarySplit,
} from '../model/chatStarters';

const STARTER_SOURCES: string[] = [
  'project_context',
  'proactive_inbox',
  'follow_up_matter',
  'home_opportunity',
  'pulse_digest',
  'welcome_readiness',
];

const STARTER_ICON_KINDS: string[] = [
  'integration',
  'code_change',
  'mail',
  'calendar',
  'risk',
  'research',
  'digest',
  'project',
  'setup',
];

const CITATION_SOURCE_TYPES: string[] = [
  'project',
  'task',
  'conversation',
  'calendar',
  'mail',
  'communication',
  'github',
  'local_git',
  'local_folder',
  'web_watch',
  'file',
  'user_model',
];

const BACKGROUND_ACTION_KINDS: string[] = ['start_opportunity', 'approve_proactive_item'];

const FEEDBACK_KINDS: string[] = [
  'home_opportunity',
  'proactive_item',
  'follow_up_matter',
  'readiness_idea',
];

export const MAX_STARTER_CARDS: number = 5;
const MAX_DISMISSED_IDS: number = 100;

interface RawStarterEnvelope {
  ok?: boolean;
  payload?: RawStarterPayload;
}

interface RawStarterGreeting {
  callName?: string;
  timezone?: string;
}

interface RawStarterScope {
  kind?: string;
  projectId?: string;
  projectName?: string;
}

interface RawStarterCitation {
  anchorText?: string;
  sourceType?: string;
  sourceLabel?: string;
  excerpt?: string;
  observedAt?: number;
  href?: string;
}

interface RawStarterContextBinding {
  projectId?: string;
  projectName?: string;
  evidenceCount?: number;
}

interface RawStarterBackgroundAction {
  kind?: string;
  targetId?: string;
  expectedRevision?: number;
  label?: string;
}

interface RawStarterFeedbackTarget {
  kind?: string;
  targetId?: string;
  expectedRevision?: number;
}

interface RawStarterCard {
  id?: string;
  source?: string;
  iconKind?: string;
  title?: string;
  teaser?: string;
  summary?: string;
  citations?: RawStarterCitation[];
  ctaLabel?: string;
  prefillPrompt?: string;
  contextBinding?: RawStarterContextBinding;
  backgroundAction?: RawStarterBackgroundAction;
  feedbackTarget?: RawStarterFeedbackTarget;
  expiresAt?: number;
}

interface RawStarterClarificationOption {
  id?: string;
  label?: string;
}

interface RawStarterClarification {
  id?: string;
  revision?: number;
  question?: string;
  options?: RawStarterClarificationOption[];
  evidenceIds?: string[];
}

interface RawStarterPayload {
  greeting?: RawStarterGreeting;
  scope?: RawStarterScope;
  cards?: RawStarterCard[];
  clarification?: RawStarterClarification;
  isColdStart?: boolean;
  generatedAt?: number;
}

interface CitationMatch {
  start: number;
  end: number;
  citation: XopcStarterCitation;
  order: number;
}

function nonEmptyString(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalPositiveInt(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function optionalNonNegativeInt(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function normalizeStarterLocale(language: string): 'zh' | 'en' {
  return language.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function buildChatStartersPath(locale: string, projectId: string = '', limit: number = MAX_STARTER_CARDS): string {
  const normalizedLocale = normalizeStarterLocale(locale);
  const clampedLimit = Number.isInteger(limit) && limit >= 1 && limit <= MAX_STARTER_CARDS ? limit : MAX_STARTER_CARDS;
  const trimmedProject = projectId.trim();
  const projectPart = trimmedProject ? '&projectId=' + encodeURIComponent(trimmedProject) : '';
  return '/api/home/starters?locale=' + normalizedLocale + projectPart + '&limit=' + clampedLimit.toString();
}

function parseCitation(raw: RawStarterCitation | undefined): XopcStarterCitation | undefined {
  if (!raw) return undefined;
  const anchorText = nonEmptyString(raw.anchorText);
  const sourceType = nonEmptyString(raw.sourceType);
  const sourceLabel = nonEmptyString(raw.sourceLabel);
  const excerpt = nonEmptyString(raw.excerpt);
  if (!anchorText || !sourceLabel || !excerpt || !CITATION_SOURCE_TYPES.includes(sourceType)) {
    return undefined;
  }
  const result: XopcStarterCitation = {
    anchorText,
    sourceType: sourceType as XopcStarterCitationSourceType,
    sourceLabel,
    excerpt,
  };
  const observedAt = optionalNonNegativeInt(raw.observedAt);
  if (observedAt !== undefined) result.observedAt = observedAt;
  const href = nonEmptyString(raw.href);
  if (href) result.href = href;
  return result;
}

function parseContextBinding(raw: RawStarterContextBinding | undefined): XopcStarterContextBinding | undefined {
  if (!raw) return undefined;
  const evidenceCount = optionalNonNegativeInt(raw.evidenceCount);
  if (evidenceCount === undefined) return undefined;
  const binding: XopcStarterContextBinding = { evidenceCount };
  const projectId = nonEmptyString(raw.projectId);
  if (projectId) binding.projectId = projectId;
  const projectName = nonEmptyString(raw.projectName);
  if (projectName) binding.projectName = projectName;
  return binding;
}

function parseBackgroundAction(raw: RawStarterBackgroundAction | undefined): XopcStarterBackgroundAction | undefined {
  if (!raw) return undefined;
  const kind = nonEmptyString(raw.kind);
  const targetId = nonEmptyString(raw.targetId);
  const label = nonEmptyString(raw.label);
  if (!targetId || !label || !BACKGROUND_ACTION_KINDS.includes(kind)) return undefined;
  const action: XopcStarterBackgroundAction = {
    kind: kind as XopcStarterBackgroundActionKind,
    targetId,
    label,
  };
  const revision = optionalPositiveInt(raw.expectedRevision);
  if (revision !== undefined) action.expectedRevision = revision;
  return action;
}

function parseFeedbackTarget(raw: RawStarterFeedbackTarget | undefined): XopcStarterFeedbackTarget | undefined {
  if (!raw) return undefined;
  const kind = nonEmptyString(raw.kind);
  const targetId = nonEmptyString(raw.targetId);
  if (!targetId || !FEEDBACK_KINDS.includes(kind)) return undefined;
  const target: XopcStarterFeedbackTarget = {
    kind: kind as XopcStarterFeedbackKind,
    targetId,
  };
  const revision = optionalPositiveInt(raw.expectedRevision);
  if (revision !== undefined) target.expectedRevision = revision;
  return target;
}

function parseCard(raw: RawStarterCard | undefined): XopcStarterCard | undefined {
  if (!raw) return undefined;
  const id = nonEmptyString(raw.id);
  const source = nonEmptyString(raw.source);
  const iconKind = nonEmptyString(raw.iconKind);
  const title = nonEmptyString(raw.title);
  const teaser = nonEmptyString(raw.teaser);
  const summary = nonEmptyString(raw.summary);
  const ctaLabel = nonEmptyString(raw.ctaLabel);
  const prefillPrompt = nonEmptyString(raw.prefillPrompt);
  if (!id || !title || !teaser || !summary || !ctaLabel || !prefillPrompt) return undefined;
  if (!STARTER_SOURCES.includes(source) || !STARTER_ICON_KINDS.includes(iconKind)) return undefined;

  const citations: XopcStarterCitation[] = [];
  if (Array.isArray(raw.citations)) {
    for (let i = 0; i < raw.citations.length && citations.length < 6; i++) {
      const citation = parseCitation(raw.citations[i]);
      if (citation) citations.push(citation);
    }
  }

  const card: XopcStarterCard = {
    id,
    source: source as XopcStarterSource,
    iconKind: iconKind as XopcStarterIconKind,
    title,
    teaser,
    summary,
    citations,
    ctaLabel,
    prefillPrompt,
  };
  const contextBinding = parseContextBinding(raw.contextBinding);
  if (contextBinding) card.contextBinding = contextBinding;
  const backgroundAction = parseBackgroundAction(raw.backgroundAction);
  if (backgroundAction) card.backgroundAction = backgroundAction;
  const feedbackTarget = parseFeedbackTarget(raw.feedbackTarget);
  if (feedbackTarget) card.feedbackTarget = feedbackTarget;
  const expiresAt = optionalNonNegativeInt(raw.expiresAt);
  if (expiresAt !== undefined) card.expiresAt = expiresAt;
  return card;
}

function parseClarification(raw: RawStarterClarification | undefined): XopcStarterClarification | undefined {
  if (!raw) return undefined;
  const id = nonEmptyString(raw.id);
  const question = nonEmptyString(raw.question);
  const revision = optionalPositiveInt(raw.revision);
  if (!id || !question || revision === undefined || !Array.isArray(raw.options)) return undefined;
  const options: XopcStarterClarificationOption[] = [];
  for (let i = 0; i < raw.options.length; i++) {
    const entry = raw.options[i];
    const optId = nonEmptyString(entry?.id);
    const label = nonEmptyString(entry?.label);
    if (optId && label) options.push({ id: optId, label });
  }
  if (options.length === 0) return undefined;
  const clarification: XopcStarterClarification = { id, revision, question, options };
  if (Array.isArray(raw.evidenceIds)) {
    const evidenceIds: string[] = [];
    for (let i = 0; i < raw.evidenceIds.length; i++) {
      const evidenceId = nonEmptyString(raw.evidenceIds[i]);
      if (evidenceId) evidenceIds.push(evidenceId);
    }
    if (evidenceIds.length > 0) clarification.evidenceIds = evidenceIds;
  }
  return clarification;
}

export function parseChatStartersResponse(raw: string): XopcChatStartersResponse {
  let parsed: RawStarterEnvelope | RawStarterPayload | undefined;
  try {
    parsed = JSON.parse(raw) as RawStarterEnvelope | RawStarterPayload;
  } catch (_) {
    throw new Error('INVALID_CHAT_STARTERS');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('INVALID_CHAT_STARTERS');
  }

  let payload: RawStarterPayload | undefined;
  const envelope = parsed as RawStarterEnvelope;
  if (typeof envelope.ok === 'boolean') {
    if (!envelope.ok || !envelope.payload || typeof envelope.payload !== 'object') {
      throw new Error('INVALID_CHAT_STARTERS');
    }
    payload = envelope.payload;
  } else {
    payload = parsed as RawStarterPayload;
  }

  if (!payload.scope || !Array.isArray(payload.cards) || typeof payload.isColdStart !== 'boolean') {
    throw new Error('INVALID_CHAT_STARTERS');
  }
  const generatedAt = optionalNonNegativeInt(payload.generatedAt);
  if (generatedAt === undefined) {
    throw new Error('INVALID_CHAT_STARTERS');
  }
  const scopeKind = payload.scope.kind === 'project' ? 'project' : payload.scope.kind === 'global' ? 'global' : '';
  if (!scopeKind) {
    throw new Error('INVALID_CHAT_STARTERS');
  }

  const greeting: XopcStarterGreeting = {};
  const callName = nonEmptyString(payload.greeting?.callName);
  if (callName) greeting.callName = callName;
  const timezone = nonEmptyString(payload.greeting?.timezone);
  if (timezone) greeting.timezone = timezone;

  const scope: XopcStarterScope = { kind: scopeKind };
  const scopeProjectId = nonEmptyString(payload.scope.projectId);
  if (scopeProjectId) scope.projectId = scopeProjectId;
  const scopeProjectName = nonEmptyString(payload.scope.projectName);
  if (scopeProjectName) scope.projectName = scopeProjectName;

  const cards: XopcStarterCard[] = [];
  const seenIds: Set<string> = new Set<string>();
  for (let i = 0; i < payload.cards.length && cards.length < MAX_STARTER_CARDS; i++) {
    const card = parseCard(payload.cards[i]);
    if (card && !seenIds.has(card.id)) {
      seenIds.add(card.id);
      cards.push(card);
    }
  }

  const result: XopcChatStartersResponse = {
    greeting,
    scope,
    cards,
    isColdStart: payload.isColdStart,
    generatedAt,
  };
  const clarification = parseClarification(payload.clarification);
  if (clarification) result.clarification = clarification;
  return result;
}

export function filterVisibleStarterCards(
  cards: XopcStarterCard[],
  dismissedIds: ReadonlySet<string>,
  nowMs: number = Date.now(),
  expectedProjectId: string = '',
): XopcStarterCard[] {
  const normalizedProjectId = expectedProjectId.trim();
  const visible: XopcStarterCard[] = [];
  for (let i = 0; i < cards.length && visible.length < MAX_STARTER_CARDS; i++) {
    const card = cards[i];
    if (card.expiresAt !== undefined && card.expiresAt <= nowMs) continue;
    if (dismissedIds.has(card.id)) continue;
    if (card.feedbackTarget && card.feedbackTarget.kind === 'readiness_idea'
      && dismissedIds.has(card.feedbackTarget.targetId)) {
      continue;
    }
    if (normalizedProjectId) {
      if (card.source === 'welcome_readiness') continue;
      if (card.contextBinding?.projectId && card.contextBinding.projectId !== normalizedProjectId) {
        continue;
      }
    }
    visible.push(card);
  }
  return visible;
}

export function resolveHourInTimezone(nowMs: number, timezone?: string): number {
  const date = new Date(nowMs);
  const tz = nonEmptyString(timezone);
  if (tz) {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        hourCycle: 'h23',
      });
      const text = formatter.format(date).trim();
      const parsed = Number.parseInt(text, 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 23) {
        return parsed;
      }
    } catch (_) {
      // Fall back to device local hour when timezone is unrecognized.
    }
  }
  return date.getHours();
}

export function formatStarterGreeting(
  greeting: XopcStarterGreeting | undefined,
  language: string,
  nowMs: number = Date.now(),
  projectName: string = '',
): XopcStarterGreetingCopy {
  const zh = normalizeStarterLocale(language) === 'zh';
  const name = nonEmptyString(greeting?.callName);
  const hour = resolveHourInTimezone(nowMs, greeting?.timezone);
  const trimmedProject = projectName.trim();

  if (zh) {
    let timeSalutation: string;
    let timePrompt: string;
    if (hour >= 5 && hour < 12) {
      timeSalutation = '早上好';
      timePrompt = '今早想推进什么？';
    } else if (hour >= 12 && hour < 18) {
      timeSalutation = '下午好';
      timePrompt = '下午想推进什么？';
    } else if (hour >= 18 && hour <= 23) {
      timeSalutation = '晚上好';
      timePrompt = '今晚想推进什么？';
    } else {
      timeSalutation = '夜深了';
      timePrompt = '今晚想推进什么？';
    }
    const headline = name ? name + '，' + timeSalutation : timeSalutation;
    const subtitle = trimmedProject ? '在「' + trimmedProject + '」中想推进什么？' : timePrompt;
    return { headline, subtitle };
  }

  let salutation: string;
  if (hour >= 5 && hour < 12) {
    salutation = 'Good morning';
  } else if (hour >= 12 && hour < 18) {
    salutation = 'Good afternoon';
  } else {
    salutation = 'Good evening';
  }
  const headline = name ? salutation + ', ' + name : salutation;
  const subtitle = trimmedProject
    ? 'What would you like to move forward in ' + trimmedProject + '?'
    : 'What would you like to move forward?';
  return { headline, subtitle };
}

export function splitSummaryWithCitations(
  summary: string,
  citations: XopcStarterCitation[],
): XopcStarterSummarySplit {
  if (!summary) {
    return { segments: [], unmatchedCitations: citations.slice() };
  }
  if (!citations.length) {
    return {
      segments: [{ key: 'plain-0', text: summary }],
      unmatchedCitations: [],
    };
  }

  const lowerSummary = summary.toLowerCase();
  const candidates: CitationMatch[] = [];
  const unmatched: XopcStarterCitation[] = [];

  for (let i = 0; i < citations.length; i++) {
    const citation = citations[i];
    const anchor = citation.anchorText.trim();
    if (!anchor) {
      unmatched.push(citation);
      continue;
    }
    let idx = summary.indexOf(anchor);
    if (idx < 0) {
      idx = lowerSummary.indexOf(anchor.toLowerCase());
    }
    if (idx < 0) {
      unmatched.push(citation);
      continue;
    }
    candidates.push({
      start: idx,
      end: idx + anchor.length,
      citation,
      order: i,
    });
  }

  candidates.sort((left: CitationMatch, right: CitationMatch): number => {
    if (left.start !== right.start) return left.start - right.start;
    if (left.end !== right.end) return right.end - left.end;
    return left.order - right.order;
  });

  const accepted: CitationMatch[] = [];
  let cursor = 0;
  for (let i = 0; i < candidates.length; i++) {
    const match = candidates[i];
    if (match.start < cursor) {
      unmatched.push(match.citation);
      continue;
    }
    accepted.push(match);
    cursor = match.end;
  }

  const segments: XopcStarterSummarySegment[] = [];
  let pos = 0;
  for (let i = 0; i < accepted.length; i++) {
    const match = accepted[i];
    if (match.start > pos) {
      segments.push({
        key: 'plain-' + pos.toString(),
        text: summary.slice(pos, match.start),
      });
    }
    segments.push({
      key: 'cite-' + i.toString() + '-' + match.start.toString(),
      text: summary.slice(match.start, match.end),
      citation: match.citation,
    });
    pos = match.end;
  }
  if (pos < summary.length) {
    segments.push({
      key: 'plain-' + pos.toString(),
      text: summary.slice(pos),
    });
  }

  return { segments, unmatchedCitations: unmatched };
}

export function parseDismissedStarterIds(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as string[];
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    const seen: Set<string> = new Set<string>();
    for (let i = 0; i < parsed.length && unique.length < MAX_DISMISSED_IDS; i++) {
      const value = nonEmptyString(parsed[i]);
      if (value && !seen.has(value)) {
        seen.add(value);
        unique.push(value);
      }
    }
    return unique;
  } catch (_) {
    return [];
  }
}

export function serializeDismissedStarterIds(ids: string[]): string {
  const unique: string[] = [];
  const seen: Set<string> = new Set<string>();
  const start = ids.length > MAX_DISMISSED_IDS ? ids.length - MAX_DISMISSED_IDS : 0;
  for (let i = start; i < ids.length; i++) {
    const value = nonEmptyString(ids[i]);
    if (value && !seen.has(value)) {
      seen.add(value);
      unique.push(value);
    }
  }
  return JSON.stringify(unique);
}

export function formatCitationObservedAt(
  observedAt: number | undefined,
  language: string,
  nowMs: number = Date.now(),
): string {
  if (observedAt === undefined || !Number.isFinite(observedAt) || observedAt <= 0) return '';
  const zh = normalizeStarterLocale(language) === 'zh';
  const diffMs = nowMs - observedAt;
  if (diffMs >= 0 && diffMs < 60 * 1000) {
    return zh ? '刚刚' : 'Just now';
  }
  if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
    const minutes = Math.max(1, Math.floor(diffMs / 60000));
    return zh ? minutes.toString() + ' 分钟前' : minutes.toString() + 'm ago';
  }
  if (diffMs >= 0 && diffMs < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(diffMs / 3600000);
    return zh ? hours.toString() + ' 小时前' : hours.toString() + 'h ago';
  }
  const date = new Date(observedAt);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hh = date.getHours().toString().padStart(2, '0');
  const mm = date.getMinutes().toString().padStart(2, '0');
  if (zh) {
    return month.toString() + '月' + day.toString() + '日 ' + hh + ':' + mm;
  }
  return month.toString() + '/' + day.toString() + ' ' + hh + ':' + mm;
}

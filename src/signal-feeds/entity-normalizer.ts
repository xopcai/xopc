import { createHash } from 'node:crypto';

import type {
  CanonicalEntityKind,
  CanonicalSignalEntity,
  InboundHookProviderPreset,
} from './types.js';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readStr(value: unknown, maxLen = 400): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function readNumOrStrId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return readStr(value, 200);
}

function normalizeSegment(value: string, maxLen = 180): string {
  return value.trim().toLowerCase().replace(/\s+/gu, '_').slice(0, maxLen);
}

/**
 * Extracts a canonical cross-channel EntityKey so push webhooks and pull deltas
 * targeting the same PR, issue, email thread, or meeting fold together cleanly.
 */
export function extractCanonicalSignalEntity(input: {
  sourceFamily: string;
  payload: Record<string, unknown>;
  fallbackId?: string;
  hookId?: string;
}): CanonicalSignalEntity {
  const family = normalizeSegment(input.sourceFamily || 'generic', 48);
  const p = input.payload;
  const repoObj = asRecord(p.repository);
  const repoName = readStr(repoObj.full_name)
    ?? readStr(p.repositoryFullName)
    ?? readStr(p.repo)
    ?? readStr(repoObj.name);

  const prObj = asRecord(p.pull_request);
  const issueObj = asRecord(p.issue);
  const dataObj = asRecord(p.data);

  // Explicit canonical hint from generic push payloads.
  const explicitKind = readStr(p.entityKind, 32)?.toLowerCase();
  const explicitId = readNumOrStrId(p.entityId);
  if (explicitKind && explicitId) {
    const entityKind: CanonicalEntityKind =
      explicitKind === 'pr' || explicitKind === 'pull_request' ? 'pr'
      : explicitKind === 'issue' ? 'issue'
      : explicitKind === 'thread' ? 'thread'
      : explicitKind === 'meeting' || explicitKind === 'calendar' ? 'meeting'
      : explicitKind === 'task' ? 'task'
      : 'event';
    const prefix = input.hookId && family === 'generic' ? `hook:${normalizeSegment(input.hookId, 64)}` : family;
    const normId = normalizeSegment(explicitId, 180);
    return {
      entityKind,
      entityId: explicitId,
      entityKey: `${prefix}:${entityKind}:${normId}`.slice(0, 260),
      sourceFamily: family,
    };
  }

  // GitHub PR / Issue (push webhook or connector payload).
  if (family === 'github' || Object.keys(prObj).length > 0 || (repoName && (p.prNumber !== undefined || issueObj.number !== undefined))) {
    const prNumber = readNumOrStrId(prObj.number ?? p.prNumber ?? p.prId ?? (issueObj.pull_request ? issueObj.number : undefined));
    if (prNumber) {
      const qualified = repoName ? `${repoName}#${prNumber}` : `#${prNumber}`;
      return {
        entityKind: 'pr',
        entityId: qualified,
        entityKey: `github:pr:${normalizeSegment(qualified, 180)}`.slice(0, 260),
        sourceFamily: 'github',
      };
    }
    const issueNumber = readNumOrStrId(issueObj.number ?? p.issueNumber);
    if (issueNumber) {
      const qualified = repoName ? `${repoName}#${issueNumber}` : `#${issueNumber}`;
      return {
        entityKind: 'issue',
        entityId: qualified,
        entityKey: `github:issue:${normalizeSegment(qualified, 180)}`.slice(0, 260),
        sourceFamily: 'github',
      };
    }
  }

  // Linear Issue.
  if (family === 'linear' || readStr(dataObj.identifier) || readStr(p.issueIdentifier)) {
    const identifier = readStr(p.issueIdentifier)
      ?? readStr(dataObj.identifier)
      ?? readStr(asRecord(dataObj.issue).identifier)
      ?? readStr(p.issueId)
      ?? readStr(dataObj.issueId)
      ?? readStr(dataObj.id);
    if (identifier) {
      return {
        entityKind: 'issue',
        entityId: identifier,
        entityKey: `linear:issue:${normalizeSegment(identifier, 180)}`.slice(0, 260),
        sourceFamily: 'linear',
      };
    }
  }

  // Email / Slack / Feishu threads.
  const threadId = readStr(p.threadId)
    ?? readStr(p.thread_id)
    ?? readStr(p.thread_ts)
    ?? readStr(asRecord(p.event).thread_ts)
    ?? readStr(asRecord(p.event).root_id)
    ?? readStr(p.messageId);
  if (threadId) {
    return {
      entityKind: 'thread',
      entityId: threadId,
      entityKey: `${family}:thread:${normalizeSegment(threadId, 180)}`.slice(0, 260),
      sourceFamily: family,
    };
  }

  // Calendar meetings.
  const meetingId = readStr(p.meetingId) ?? readStr(p.calendarEventId) ?? readStr(p.iCalUID);
  if (meetingId) {
    return {
      entityKind: 'meeting',
      entityId: meetingId,
      entityKey: `${family}:meeting:${normalizeSegment(meetingId, 180)}`.slice(0, 260),
      sourceFamily: family,
    };
  }

  const fallback = input.fallbackId ?? createHash('sha256').update(JSON.stringify(p)).digest('hex').slice(0, 16);
  const scope = input.hookId ? `hook:${normalizeSegment(input.hookId, 64)}` : family;
  return {
    entityKind: 'event',
    entityId: fallback,
    entityKey: `${scope}:event:${normalizeSegment(fallback, 180)}`.slice(0, 260),
    sourceFamily: family,
  };
}

export interface ParsedInboundHookEvent {
  challengeResponse?: Record<string, unknown>;
  deliveryId: string;
  eventType: string;
  title: string;
  summary: string;
  actor?: string;
  urgencyHint?: 'low' | 'normal' | 'high';
  externalUrl?: string;
  occurredAtMs: number;
  entity: CanonicalSignalEntity;
  data: Record<string, unknown>;
}

function parseTimestampMs(raw: unknown, fallbackNow: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.trunc(raw) : Math.trunc(raw * 1000);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackNow;
}

function fallbackDeliveryId(hookId: string, rawBody: string, nowMs: number): string {
  const minuteBucket = Math.floor(nowMs / 60_000);
  return createHash('sha256').update(`${hookId}:${minuteBucket}:${rawBody}`).digest('hex').slice(0, 32);
}

/** Normalizes provider-specific or generic webhook payloads into a uniform inbound signal shape. */
export function parseInboundHookPayload(input: {
  hookId: string;
  hookName: string;
  preset: InboundHookProviderPreset;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  rawBody: string;
  nowMs: number;
}): ParsedInboundHookEvent {
  const { hookId, hookName, preset, headers, body, rawBody, nowMs } = input;
  const headerDelivery = readStr(
    headers['idempotency-key']
    ?? headers['x-github-delivery']
    ?? headers['linear-delivery']
    ?? headers['x-request-id'],
    200,
  );

  // Feishu / Slack URL verification challenge.
  if (
    (preset === 'feishu' || preset === 'slack')
    && readStr(body.type) === 'url_verification'
    && readStr(body.challenge)
  ) {
    return {
      challengeResponse: { challenge: readStr(body.challenge) },
      deliveryId: headerDelivery ?? fallbackDeliveryId(hookId, rawBody, nowMs),
      eventType: 'url_verification',
      title: 'Webhook URL verification',
      summary: 'Challenge handshake',
      occurredAtMs: nowMs,
      entity: { entityKind: 'event', entityId: 'challenge', entityKey: `hook:${hookId}:challenge`, sourceFamily: preset },
      data: body,
    };
  }

  if (preset === 'github') {
    const ghEvent = readStr(headers['x-github-event'], 80) ?? readStr(body.event, 80) ?? 'event';
    const action = readStr(body.action, 40);
    const eventType = action ? `github.${ghEvent}.${action}` : `github.${ghEvent}`;
    const repo = asRecord(body.repository);
    const pr = asRecord(body.pull_request);
    const issue = asRecord(body.issue);
    const review = asRecord(body.review);
    const comment = asRecord(body.comment);
    const sender = asRecord(body.sender);
    const actor = readStr(sender.login) ?? readStr(asRecord(review.user).login) ?? readStr(asRecord(comment.user).login);
    const repoName = readStr(repo.full_name) ?? readStr(repo.name) ?? 'repository';
    const num = readNumOrStrId(pr.number ?? issue.number);
    const subjectTitle = readStr(pr.title) ?? readStr(issue.title) ?? `${ghEvent} on ${repoName}`;
    const bodyText = readStr(review.body, 1_200)
      ?? readStr(comment.body, 1_200)
      ?? readStr(pr.body, 800)
      ?? readStr(issue.body, 800)
      ?? `${actor ?? 'Someone'} triggered ${eventType}`;
    const reviewState = readStr(review.state)?.toLowerCase();
    const urgencyHint: 'low' | 'normal' | 'high' =
      reviewState === 'changes_requested' || ghEvent === 'check_suite' || action === 'review_requested'
        ? 'high'
        : 'normal';
    const externalUrl = readStr(comment.html_url) ?? readStr(review.html_url) ?? readStr(pr.html_url) ?? readStr(issue.html_url) ?? readStr(repo.html_url);
    const deliveryId = headerDelivery ?? fallbackDeliveryId(hookId, rawBody, nowMs);
    const entity = extractCanonicalSignalEntity({ sourceFamily: 'github', payload: body, fallbackId: deliveryId, hookId });
    return {
      deliveryId,
      eventType,
      title: num ? `${repoName} #${num}: ${subjectTitle}`.slice(0, 200) : subjectTitle.slice(0, 200),
      summary: bodyText,
      ...(actor ? { actor } : {}),
      urgencyHint,
      ...(externalUrl ? { externalUrl } : {}),
      occurredAtMs: parseTimestampMs(comment.updated_at ?? review.submitted_at ?? pr.updated_at ?? issue.updated_at, nowMs),
      entity,
      data: {
        repositoryFullName: repoName,
        ...(num ? { prNumber: Number.isFinite(Number(num)) ? Number(num) : num } : {}),
        ...(reviewState ? { reviewState } : {}),
        githubEvent: ghEvent,
        ...(action ? { action } : {}),
        excerpt: bodyText,
      },
    };
  }

  if (preset === 'linear') {
    const typeName = (readStr(body.type, 60) ?? 'event').toLowerCase();
    const action = (readStr(body.action, 40) ?? 'updated').toLowerCase();
    const eventType = `linear.${typeName}.${action}`;
    const data = asRecord(body.data);
    const issue = asRecord(data.issue);
    const actor = readStr(asRecord(body.actor).name) ?? readStr(asRecord(data.user).name);
    const identifier = readStr(data.identifier) ?? readStr(issue.identifier);
    const issueTitle = readStr(data.title) ?? readStr(issue.title) ?? hookName;
    const summary = readStr(data.body, 1_200)
      ?? readStr(data.description, 1_000)
      ?? `${actor ?? 'Linear'} ${action} ${identifier ?? typeName}`;
    const externalUrl = readStr(body.url) ?? readStr(data.url);
    const deliveryId = headerDelivery ?? readStr(body.webhookId, 200) ?? fallbackDeliveryId(hookId, rawBody, nowMs);
    const entity = extractCanonicalSignalEntity({ sourceFamily: 'linear', payload: body, fallbackId: deliveryId, hookId });
    return {
      deliveryId,
      eventType,
      title: identifier ? `${identifier}: ${issueTitle}`.slice(0, 200) : issueTitle.slice(0, 200),
      summary,
      ...(actor ? { actor } : {}),
      urgencyHint: typeName === 'comment' || Number(data.priority) === 1 ? 'high' : 'normal',
      ...(externalUrl ? { externalUrl } : {}),
      occurredAtMs: parseTimestampMs(body.createdAt ?? data.updatedAt, nowMs),
      entity,
      data: {
        ...(identifier ? { issueIdentifier: identifier } : {}),
        linearType: typeName,
        action,
        excerpt: summary,
      },
    };
  }

  // Slack Events API (event_callback) & Feishu v2 (header + event) extraction.
  const nestedEvent = asRecord(body.event);
  const feishuHeader = asRecord(body.header);
  const feishuMsg = asRecord(nestedEvent.message);
  let feishuText: string | undefined;
  if (typeof feishuMsg.content === 'string') {
    try {
      const parsedContent = JSON.parse(feishuMsg.content) as { text?: unknown };
      feishuText = readStr(parsedContent.text, 1_600) ?? readStr(feishuMsg.content, 1_600);
    } catch {
      feishuText = readStr(feishuMsg.content, 1_600);
    }
  }

  const eventType = preset === 'slack' && readStr(nestedEvent.type, 80)
    ? `slack.${readStr(nestedEvent.type, 80)}`
    : preset === 'feishu' && readStr(feishuHeader.event_type, 100)
      ? `feishu.${readStr(feishuHeader.event_type, 100)}`
      : (readStr(body.eventType ?? body.type ?? feishuHeader.event_type, 100) ?? 'event');
  const title = readStr(body.title ?? body.subject, 200) ?? `${hookName}: ${eventType}`;
  const summary = readStr(body.summary ?? body.message ?? body.text ?? body.body ?? nestedEvent.text ?? feishuText, 1_600)
    ?? JSON.stringify(body).slice(0, 600);
  const actor = readStr(
    body.actor
    ?? body.sender
    ?? body.from
    ?? body.author
    ?? nestedEvent.user
    ?? asRecord(asRecord(nestedEvent.sender).sender_id).open_id,
    160,
  );
  const rawUrgency = readStr(body.urgencyHint ?? body.urgency ?? body.severity, 32)?.toLowerCase();
  const urgencyHint: 'low' | 'normal' | 'high' =
    rawUrgency === 'high' || rawUrgency === 'critical' || rawUrgency === 'urgent' || body.urgent === true
      ? 'high'
      : rawUrgency === 'low'
        ? 'low'
        : 'normal';
  const externalUrl = readStr(body.externalUrl ?? body.url ?? body.link, 500);
  const deliveryId = headerDelivery
    ?? readStr(feishuHeader.event_id ?? body.event_id ?? body.dedupeKey ?? body.deliveryId ?? body.eventId ?? body.id, 200)
    ?? fallbackDeliveryId(hookId, rawBody, nowMs);
  const entity = extractCanonicalSignalEntity({
    sourceFamily: preset,
    payload: body,
    fallbackId: deliveryId,
    hookId,
  });
  return {
    deliveryId,
    eventType,
    title,
    summary,
    ...(actor ? { actor } : {}),
    urgencyHint,
    ...(externalUrl ? { externalUrl } : {}),
    occurredAtMs: parseTimestampMs(body.occurredAt ?? body.timestamp, nowMs),
    entity,
    data: asRecord(body.data && typeof body.data === 'object' ? body.data : body),
  };
}

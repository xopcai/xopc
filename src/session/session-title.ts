/**
 * Session title formatting, early LLM generation, post-turn LLM refinement,
 * and external runtime title synchronization.
 */

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { type UserMessage } from '@earendil-works/pi-ai/compat';
import {
  formatReadableProvisionalTitle,
  humanizeRawReferencesForTitle,
  isOpaquePromptForTitle,
  isRawUnrefinedTitle,
  sanitizeGeneratedSessionTitle,
  sanitizeSessionTitle,
  shouldGenerateEarlySessionTitle,
  stripExpandedSkillBlockForTitle,
  stripMediaClaimCheck,
  stripSkillCommandForTitle,
  stripUserTurnDocumentTokens,
} from '@xopcai/gateway-contract';

import { readAgentMessageContent } from '../agent/compaction/agent-message-access.js';
import { resolveModelRouteForRole } from '../config/agent-model-intents.js';
import { getAgentDefaultModelRef, type Config } from '../config/schema.js';
import { resolveModel } from '../providers/index.js';
import { completeWithResolvedCredentials } from '../providers/model-call.js';
import { getAssistantMessageErrorReason } from '../providers/model-response.js';
import { isProviderUsageScopeError } from '../providers/model-usage.js';
import { getConversationRouting, isCronConversationId } from '../routing/session-key.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { createLogger } from '../utils/logger.js';
import type { SessionStore } from './store.js';
import { stripRuntimeContextFromUserMessage } from './user-message-display.js';

export { sanitizeGeneratedSessionTitle, sanitizeSessionTitle };

const log = createLogger('SessionAutoTitle');

const EARLY_TITLE_TIMEOUT_MS = 15_000;
const POST_TURN_TITLE_TIMEOUT_MS = 25_000;

const GENERIC_HEADING_RE = /^(?:summary|overview|review|code\s+review|pr\s+review|result|results|analysis|report|notes?|conclusion|tl;dr|总结|概述|概要|摘要|代码评审|代码审查|评审结果|评审总结|分析|结论|结果|回复)$/i;

const inFlightTitleTasks = new Map<string, Promise<void>>();

/** Serialize async title work per conversation so early/post-turn/external updates never race. */
function runSerializedTitleTask(conversationId: string, task: () => Promise<void>): Promise<void> {
  const key = conversationId.trim();
  if (!key) return task();
  const prev = inFlightTitleTasks.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(task)
    .finally(() => {
      if (inFlightTitleTasks.get(key) === next) {
        inFlightTitleTasks.delete(key);
      }
    });
  inFlightTitleTasks.set(key, next);
  return next;
}

/** Collect visible text from any content block that exposes `text` (pi-ai / OpenAI / Anthropic shapes). */
function extractTextFromMessage(m: AgentMessage): string {
  const raw = readAgentMessageContent(m);
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const c of raw) {
      if (c && typeof c === 'object') {
        const o = c as unknown as Record<string, unknown>;
        const type = typeof o.type === 'string' ? o.type : '';
        if (type === 'toolCall' || type === 'tool_use' || type === 'tool_result' || type === 'thinking') continue;
        if (typeof o.text === 'string' && o.text.trim()) {
          parts.push(o.text.trim());
        }
      }
    }
    return parts.join(' ').trim();
  }
  return '';
}

/** Strip runtime envelopes/media claim checks while keeping slash commands and URLs intact for LLM context. */
function cleanUserTextForLlm(raw: string): string {
  return stripExpandedSkillBlockForTitle(
    stripUserTurnDocumentTokens(
      stripMediaClaimCheck(
        stripRuntimeContextFromUserMessage(raw),
      ),
    ),
  ).trim();
}

function firstUserRawText(messages: AgentMessage[]): string {
  const u = messages.find((m) => m.role === 'user');
  if (!u) return '';
  const raw = extractTextFromMessage(u);
  return cleanUserTextForLlm(raw);
}

/** First assistant message that has visible text (skips tool-only assistant rows). */
function firstAssistantText(messages: AgentMessage[]): string {
  for (const m of messages) {
    if (m.role === 'assistant') {
      const t = extractTextFromMessage(m);
      if (t.length > 0) return t;
    }
  }
  return '';
}

/** Compact summary of early tool activity (commands/files/queries) when no assistant text exists yet. */
function extractToolActivitySummary(messages: AgentMessage[]): string {
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const raw = readAgentMessageContent(m);
    if (!Array.isArray(raw)) continue;
    for (const block of raw) {
      if (!block || typeof block !== 'object') continue;
      const rec = block as unknown as Record<string, unknown>;
      const type = typeof rec.type === 'string' ? rec.type : '';
      if (type !== 'toolCall' && type !== 'tool_use') continue;
      const args = (rec.arguments ?? rec.input) as Record<string, unknown> | undefined;
      if (!args || typeof args !== 'object') continue;
      const candidate =
        (typeof args.command === 'string' && args.command.trim())
        || (typeof args.cmd === 'string' && args.cmd.trim())
        || (typeof args.query === 'string' && args.query.trim())
        || (typeof args.path === 'string' && args.path.trim())
        || (typeof args.file_path === 'string' && args.file_path.trim())
        || (typeof args.url === 'string' && args.url.trim())
        || '';
      if (!candidate) continue;
      const compact = candidate.replace(/\s+/g, ' ').slice(0, 90);
      if (seen.has(compact)) continue;
      seen.add(compact);
      hints.push(compact);
      if (hints.length >= 4) break;
    }
    if (hints.length >= 4) break;
  }
  return hints.join(' | ').slice(0, 320);
}

/** Extract a concise, non-generic Markdown heading from the start of an assistant reply if present. */
function extractAssistantHeadingForTitle(assistantText: string): string | null {
  const lines = assistantText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 4);
  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (!headingMatch) continue;
    const cleaned = sanitizeSessionTitle(humanizeRawReferencesForTitle(headingMatch[1] ?? ''));
    if (cleaned && !GENERIC_HEADING_RE.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export function isWebchatConversationId(conversationId: string): boolean {
  const p = getConversationRouting(conversationId);
  return p?.source === 'webchat';
}

/** Whether to run LLM/fallback session naming for this key (excludes cron, heartbeat). */
export function shouldAutoTitleConversationId(conversationId: string): boolean {
  const raw = (conversationId ?? '').trim();
  if (!raw) return false;
  if (isCronConversationId(raw)) return false;
  if (getConversationRouting(raw)?.source === 'heartbeat') return false;
  return true;
}

export type SessionTitleSource = 'provisional' | 'llm_early' | 'llm' | 'external' | 'user';

export function getSessionTitleSource(
  meta: { customData?: Record<string, unknown> } | null | undefined,
): SessionTitleSource | null {
  const raw = meta?.customData?.titleSource;
  if (
    raw === 'provisional'
    || raw === 'llm_early'
    || raw === 'llm'
    || raw === 'external'
    || raw === 'user'
  ) {
    return raw;
  }
  return null;
}

/** Title from a single user message (concise, readable), for immediate sidebar/header labels. */
export function provisionalTitleFromUserText(raw: string): string | null {
  const stripped = stripMediaClaimCheck(stripRuntimeContextFromUserMessage((raw ?? '').trim()));
  return formatReadableProvisionalTitle(stripped);
}

/** Non-LLM title: readable user prompt, upgraded with assistant heading when user prompt is opaque or missing. */
export function fallbackTitleFromMessages(messages: AgentMessage[]): string | null {
  const userRaw = firstUserRawText(messages);
  const assistantText = firstAssistantText(messages);

  const userTitle = userRaw ? formatReadableProvisionalTitle(userRaw) : null;
  if (!userTitle) {
    if (!assistantText) return null;
    const heading = extractAssistantHeadingForTitle(assistantText);
    if (heading) return heading;
    const firstLine = assistantText.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    return firstLine ? sanitizeSessionTitle(humanizeRawReferencesForTitle(firstLine)) || null : null;
  }

  if (assistantText && isOpaquePromptForTitle(userRaw)) {
    const heading = extractAssistantHeadingForTitle(assistantText);
    if (heading) return heading;
  }

  return userTitle;
}

/** Resolve ordered, deduplicated model refs for session title generation (background/fast preferred). */
export function resolveSessionTitleModelRefs(options: {
  config?: Config;
  agentId?: string;
  fallbackModelRef?: string;
  sessionModelRef?: string;
}): string[] {
  const refs: string[] = [];
  const push = (ref: string | undefined) => {
    const trimmed = ref?.trim();
    if (trimmed && !refs.includes(trimmed)) refs.push(trimmed);
  };

  if (isXopcDatabaseOpen()) {
    if (options.agentId) {
      try {
        const route = resolveModelRouteForRole(options.config, options.agentId, 'background');
        push(route.primary);
        for (const fb of route.fallbacks) push(fb);
      } catch {
        // External or unavailable agent falls through to global background/default route.
      }
    }
    try {
      const globalRoute = resolveModelRouteForRole(options.config, undefined, 'background');
      push(globalRoute.primary);
      for (const fb of globalRoute.fallbacks) push(fb);
    } catch {
      // Catalog tables may not be initialized in lightweight unit tests.
    }
  }

  try {
    push(getAgentDefaultModelRef());
  } catch {
    // Ignore when static config is not initialized.
  }
  push(options.fallbackModelRef);
  push(options.sessionModelRef);

  return refs;
}

const TITLE_PROMPT_RULES = [
  'You label chat sessions with ONE ultra-concise, human-readable title.',
  'Rules:',
  '- Length: 4-14 Chinese characters for Chinese, or 2-6 words (max 36 characters) for English.',
  '- Summarize the core task or topic clearly so it is easy to scan in a sidebar.',
  '- Do NOT copy raw slash commands (like /today-cloud-code-review), raw URLs (https://...), long file paths, or polite filler ("帮我看下", "请帮我", "Can you help me").',
  '- When referencing a repo/PR/issue URL, keep only the concise identifier + task (e.g. "today-cloud PR #13841 代码评审" or "Review today-cloud PR #13841").',
  '- Use the user language; if the user only provided a slash command or URL, match the assistant reply language when available.',
  '- Output ONLY the title text. No quotes, no markdown, no prefixes like "Title:", no trailing punctuation.',
].join('\n');

function buildTitlePrompt(input: {
  userText: string;
  assistantText: string;
  toolActivity?: string;
}): string {
  const { userText, assistantText, toolActivity } = input;
  const sections: string[] = [TITLE_PROMPT_RULES];

  if (userText) {
    sections.push(`User: ${userText.slice(0, 1600)}`);
  }
  if (assistantText) {
    sections.push(`Assistant: ${assistantText.slice(0, 1600)}`);
  } else if (toolActivity) {
    sections.push(`Tool activity: ${toolActivity}`);
  }
  sections.push('Title:');
  return sections.join('\n\n');
}

function normalizeModelRefList(modelRef: string | readonly string[] | undefined): string[] {
  if (!modelRef) return [];
  const raw = typeof modelRef === 'string' ? [modelRef] : modelRef;
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item?.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

async function generateTitleWithModelChain(
  modelRefs: readonly string[],
  prompt: string,
  signal?: AbortSignal,
  conversationId?: string,
): Promise<string | null> {
  if (modelRefs.length === 0) return null;
  const userMsg: UserMessage = { role: 'user', content: prompt, timestamp: Date.now() };

  for (const ref of modelRefs) {
    if (signal?.aborted) return null;

    let model: ReturnType<typeof resolveModel>;
    try {
      model = resolveModel(ref);
    } catch (err) {
      log.warn({ err, modelRef: ref, conversationId }, 'Cannot resolve model for session title');
      continue;
    }

    try {
      const result = await completeWithResolvedCredentials(
        model,
        { messages: [userMsg] },
        {
          maxTokens: model.reasoning ? 512 : 128,
          ...(model.reasoning ? {} : { temperature: 0.2 }),
          signal: signal as AbortSignal,
        },
        undefined,
        { operation: 'session.generate_title', ...(conversationId ? { conversationId } : {}) },
      );

      const errorReason = getAssistantMessageErrorReason(result);
      if (errorReason) {
        log.warn({ modelRef: ref, errorMessage: errorReason, conversationId }, `Session title LLM returned error: ${errorReason}`);
        continue;
      }

      let text = '';
      if (Array.isArray(result.content)) {
        for (const c of result.content) {
          if (c && typeof c === 'object' && (c as { type?: string }).type === 'text') {
            text += String((c as { text?: string }).text || '');
          }
        }
      }

      const cleaned = sanitizeGeneratedSessionTitle(text);
      if (cleaned.length > 0) {
        return cleaned;
      }
    } catch (err) {
      if (signal?.aborted) return null;
      if (isProviderUsageScopeError(err)) {
        log.debug({ err, modelRef: ref, conversationId }, 'Session title skipped due to provider usage scope');
        return null;
      }
      log.warn({ err, modelRef: ref, conversationId }, 'Session title LLM call failed');
    }
  }

  return null;
}

/**
 * Returns an LLM-generated concise title string, or null if generation should be skipped or failed.
 */
export async function generateSessionTitleFromMessages(
  modelRef: string | readonly string[],
  messages: AgentMessage[],
  signal?: AbortSignal,
  conversationId?: string,
): Promise<string | null> {
  const userText = firstUserRawText(messages);
  const assistantText = firstAssistantText(messages);
  const toolActivity = assistantText ? '' : extractToolActivitySummary(messages);
  if (!userText && !assistantText) return null;

  const modelRefs = normalizeModelRefList(modelRef);
  if (modelRefs.length === 0) return null;

  const prompt = buildTitlePrompt({ userText, assistantText, toolActivity });
  return generateTitleWithModelChain(modelRefs, prompt, signal, conversationId);
}

export type SessionTitleUpdatedHook = (conversationId: string, name: string) => void | Promise<void>;

/** Whether post-turn LLM refine may run (provisional, early LLM, unnamed, or broken LLM; not user-locked). */
export function shouldRefineSessionTitleWithLlm(
  meta: { name?: string; customData?: Record<string, unknown> } | null | undefined,
): boolean {
  if (!meta) return false;
  const source = getSessionTitleSource(meta);
  if (source === 'user') return false;
  if (meta.name?.trim()) {
    if (source === 'provisional' || source === 'llm_early') return true;
    if (source === 'llm') return sanitizeGeneratedSessionTitle(meta.name).length === 0;
    if (source === 'external') return isRawUnrefinedTitle(meta.name);
    return false;
  }
  return true;
}

function canAutoWriteProvisionalTitle(meta: { name?: string; customData?: Record<string, unknown> } | null): boolean {
  if (!meta) return false;
  const source = getSessionTitleSource(meta);
  if (source === 'user') return false;
  return !meta.name?.trim();
}

function canWriteEarlyLlmTitle(meta: { name?: string; customData?: Record<string, unknown> } | null): boolean {
  if (!meta) return false;
  const source = getSessionTitleSource(meta);
  if (source === 'user' || source === 'llm' || source === 'llm_early') return false;
  if (source === 'external' && meta.name?.trim() && !isRawUnrefinedTitle(meta.name)) return false;
  if (meta.name?.trim() && source !== 'provisional' && source !== 'external') return false;
  return true;
}

/**
 * Set provisional title from first user text when session is still unnamed.
 * Skips cron/heartbeat keys and user-locked titles.
 */
export async function maybeSetProvisionalSessionTitle(
  sessionStore: SessionStore,
  conversationId: string,
  userText?: string,
  onUpdated?: SessionTitleUpdatedHook,
): Promise<void> {
  if (!shouldAutoTitleConversationId(conversationId)) return;

  await runSerializedTitleTask(conversationId, async () => {
    const meta = await sessionStore.getMetadata(conversationId);
    if (!meta || !canAutoWriteProvisionalTitle(meta)) return;

    let title: string | null = null;
    if (userText?.trim()) {
      title = provisionalTitleFromUserText(userText);
    }
    if (!title) {
      const messages = await sessionStore.load(conversationId);
      if (!messages.length) return;
      title = fallbackTitleFromMessages(messages);
    }
    if (!title) return;

    try {
      await sessionStore.updateMetadata(conversationId, {
        name: title,
        customData: { ...(meta.customData ?? {}), titleSource: 'provisional' },
      });
      await onUpdated?.(conversationId, title);
    } catch (err) {
      log.warn({ err, conversationId }, 'Session title: provisional updateMetadata failed');
    }
  });
}

/**
 * Early LLM title generation triggered at the start of the first substantive turn
 * (runs in parallel while a long native or external agent turn is executing).
 */
export async function maybeGenerateEarlySessionTitle(
  sessionStore: SessionStore,
  conversationId: string,
  userText: string,
  modelRef: string | readonly string[] | undefined,
  onUpdated?: SessionTitleUpdatedHook,
): Promise<void> {
  if (!shouldAutoTitleConversationId(conversationId)) return;
  const cleanedUserText = cleanUserTextForLlm(userText);
  if (!cleanedUserText || !shouldGenerateEarlySessionTitle(cleanedUserText)) return;

  const modelRefs = normalizeModelRefList(modelRef);
  if (modelRefs.length === 0) return;

  await runSerializedTitleTask(conversationId, async () => {
    const metaBefore = await sessionStore.getMetadata(conversationId);
    if (!metaBefore || !canWriteEarlyLlmTitle(metaBefore)) return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), EARLY_TITLE_TIMEOUT_MS);
    timeout.unref?.();
    let title: string | null = null;
    try {
      const prompt = buildTitlePrompt({ userText: cleanedUserText, assistantText: '' });
      title = await generateTitleWithModelChain(modelRefs, prompt, controller.signal, conversationId);
    } finally {
      clearTimeout(timeout);
    }
    if (!title) return;

    // Re-check latest metadata so we never overwrite a user rename or a title finalized mid-flight.
    const metaLatest = await sessionStore.getMetadata(conversationId);
    if (!metaLatest || !canWriteEarlyLlmTitle(metaLatest)) return;

    const nextSource: SessionTitleSource = isOpaquePromptForTitle(cleanedUserText) ? 'llm_early' : 'llm';
    const existing = metaLatest.name?.trim();
    if (existing === title && getSessionTitleSource(metaLatest) === nextSource) return;

    try {
      await sessionStore.updateMetadata(conversationId, {
        name: title,
        customData: { ...(metaLatest.customData ?? {}), titleSource: nextSource },
      });
      await onUpdated?.(conversationId, title);
    } catch (err) {
      log.warn({ err, conversationId }, 'Session title: early LLM updateMetadata failed');
    }
  });
}

/**
 * Post-turn LLM refine when title is empty, provisional, or early-LLM (not user-locked).
 */
export async function maybeRefineSessionTitleWithLlm(
  sessionStore: SessionStore,
  conversationId: string,
  modelRef: string | readonly string[] | undefined,
  onUpdated?: SessionTitleUpdatedHook,
): Promise<void> {
  if (!shouldAutoTitleConversationId(conversationId)) return;

  await runSerializedTitleTask(conversationId, async () => {
    const messages = await sessionStore.load(conversationId);
    if (!messages.length) return;

    let meta = await sessionStore.getMetadata(conversationId);
    if (!meta) {
      await sessionStore.saveMessages(conversationId, messages);
      meta = await sessionStore.getMetadata(conversationId);
    }
    if (!meta) {
      log.warn({ conversationId }, 'Session title: metadata missing after save');
      return;
    }
    if (!shouldRefineSessionTitleWithLlm(meta)) return;

    const source = getSessionTitleSource(meta);
    const hasAssistantReply = firstAssistantText(messages).length > 0;
    const hasToolActivity = extractToolActivitySummary(messages).length > 0;

    // If early LLM already titled the session and the turn added neither reply text nor tool hints,
    // keep the early title without spending another LLM call.
    if (source === 'llm_early' && !hasAssistantReply && !hasToolActivity) {
      return;
    }

    const modelRefs = normalizeModelRefList(modelRef);
    let llmTitle: string | null = null;
    if (modelRefs.length > 0) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), POST_TURN_TITLE_TIMEOUT_MS);
      timeout.unref?.();
      try {
        llmTitle = await generateSessionTitleFromMessages(
          modelRefs,
          messages,
          controller.signal,
          conversationId,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    // Re-check latest metadata after awaiting LLM so user renames or concurrent finalizations win.
    const metaLatest = await sessionStore.getMetadata(conversationId);
    if (!metaLatest || !shouldRefineSessionTitleWithLlm(metaLatest)) return;

    if (llmTitle) {
      const existing = metaLatest.name?.trim();
      const latestSource = getSessionTitleSource(metaLatest);
      if (existing === llmTitle && latestSource === 'llm') return;
      try {
        await sessionStore.updateMetadata(conversationId, {
          name: llmTitle,
          customData: { ...(metaLatest.customData ?? {}), titleSource: 'llm' },
        });
        await onUpdated?.(conversationId, llmTitle);
      } catch (err) {
        log.warn({ err, conversationId }, 'Session title: refine updateMetadata failed');
      }
      return;
    }

    // LLM unavailable or failed: never downgrade an early LLM title and never mark fallback as 'llm'.
    if (getSessionTitleSource(metaLatest) === 'llm_early') return;
    const fallbackTitle = fallbackTitleFromMessages(messages);
    if (!fallbackTitle) return;

    const existing = metaLatest.name?.trim();
    if (existing === fallbackTitle && getSessionTitleSource(metaLatest) === 'provisional') return;
    try {
      await sessionStore.updateMetadata(conversationId, {
        name: fallbackTitle,
        customData: { ...(metaLatest.customData ?? {}), titleSource: 'provisional' },
      });
      await onUpdated?.(conversationId, fallbackTitle);
    } catch (err) {
      log.warn({ err, conversationId }, 'Session title: fallback updateMetadata failed');
    }
  });
}

/**
 * Apply a session title supplied natively by an external runtime
 * (e.g. Codex `thread/name/updated` or ACP `session_info_update`).
 * Respects user-locked (`user`) and finalized LLM (`llm`) titles.
 */
export async function maybeApplyExternalSessionTitle(
  sessionStore: SessionStore,
  conversationId: string,
  rawTitle: string,
  onUpdated?: SessionTitleUpdatedHook,
): Promise<void> {
  if (!shouldAutoTitleConversationId(conversationId)) return;

  const trimmedRaw = rawTitle.trim();
  if (!trimmedRaw) return;
  const rawWasUnrefined = isRawUnrefinedTitle(trimmedRaw);
  const title = rawWasUnrefined
    ? formatReadableProvisionalTitle(trimmedRaw)
    : sanitizeGeneratedSessionTitle(trimmedRaw);
  if (!title) return;

  await runSerializedTitleTask(conversationId, async () => {
    const meta = await sessionStore.getMetadata(conversationId);
    if (!meta) return;
    const source = getSessionTitleSource(meta);
    if (source === 'user') return;
    // Do not let a raw/unrefined external title overwrite an LLM-generated title.
    if (source === 'llm' && sanitizeGeneratedSessionTitle(meta.name ?? '').length > 0) return;
    if (rawWasUnrefined && source === 'llm_early') return;

    const nextSource: SessionTitleSource = rawWasUnrefined ? 'provisional' : 'external';
    if (meta.name?.trim() === title && source === nextSource) return;

    try {
      await sessionStore.updateMetadata(conversationId, {
        name: title,
        customData: { ...(meta.customData ?? {}), titleSource: nextSource },
      });
      await onUpdated?.(conversationId, title);
    } catch (err) {
      log.warn({ err, conversationId }, 'Session title: external updateMetadata failed');
    }
  });
}

export { stripSkillCommandForTitle };

import {
  BrowserInputFormViewSchema,
  BrowserTakeoverViewSchema,
  type BrowserInputFormView,
  type BrowserTakeoverView,
} from '@xopcai/gateway-contract';
import { useMemo } from 'react';

import type { Message, ToolUseContent } from '@/features/chat/messages/messages.types';

import { BrowserInputCard } from './browser-input-card';
import { useBrowserInteractionStore } from './browser-interaction-store';
import { BrowserTakeoverCard } from './browser-takeover-card';

type ExtractedInteraction =
  | { kind: 'input_form'; formId: string; fallbackView: BrowserInputFormView }
  | { kind: 'takeover'; assistanceId: string; fallbackView: BrowserTakeoverView };

function classifyInteractionToolBlock(block: ToolUseContent): 'input_form' | 'takeover' | null {
  const name = block.name.toLowerCase();
  if (
    name === 'browser_request_input'
    || name === 'xopc_browser_request_input'
    || name === 'xopc.browser.request_input'
    || name.endsWith('__xopc_browser_request_input')
  ) {
    return 'input_form';
  }
  if (
    name === 'browser_takeover'
    || name === 'xopc_browser_takeover'
    || name === 'xopc.browser.takeover'
    || name.endsWith('__xopc_browser_takeover')
  ) {
    return 'takeover';
  }
  if (name === 'xopc_call' || name.endsWith('__xopc_call')) {
    const cap = typeof (block.input as { capability?: unknown } | undefined)?.capability === 'string'
      ? ((block.input as { capability: string }).capability).toLowerCase()
      : '';
    if (cap === 'xopc.browser.request_input' || cap === 'xopc_browser_request_input') return 'input_form';
    if (cap === 'xopc.browser.takeover' || cap === 'xopc_browser_takeover') return 'takeover';
  }
  return null;
}

function parseReceiptObject(block: ToolUseContent): Record<string, unknown> | null {
  if (block.details && typeof block.details === 'object' && !Array.isArray(block.details)) {
    return block.details as Record<string, unknown>;
  }
  if (block.result && typeof block.result === 'object' && !Array.isArray(block.result)) {
    const obj = block.result as Record<string, unknown>;
    if (obj.structuredContent && typeof obj.structuredContent === 'object' && !Array.isArray(obj.structuredContent)) {
      return obj.structuredContent as Record<string, unknown>;
    }
    if (typeof obj.ok === 'boolean') return obj;
  }
  const raw = typeof block.result === 'string'
    ? block.result
    : Array.isArray((block.result as { content?: unknown[] } | undefined)?.content)
      ? ((block.result as { content: Array<{ text?: string }> }).content.find((c) => typeof c.text === 'string')?.text ?? '')
      : '';
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to first-line JSON receipt parsing.
    }
  }
  const firstLine = trimmed.split('\n')[0]?.trim() ?? '';
  if (!firstLine.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(firstLine) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractInputFormFallback(
  block: ToolUseContent,
  conversationId: string,
  runId: string,
  messageTimestamp: number,
): Extract<ExtractedInteraction, { kind: 'input_form' }> | null {
  const details = parseReceiptObject(block);
  if (!details || details.ok !== true) return null;
  // Auto-filled credentials complete silently without rendering a blocking chat card.
  if (details.status === 'auto_filled') return null;

  const parsedEmbedded = BrowserInputFormViewSchema.safeParse(details.formView);
  if (parsedEmbedded.success) {
    return {
      kind: 'input_form',
      formId: parsedEmbedded.data.formId,
      fallbackView: parsedEmbedded.data,
    };
  }

  const formId = typeof details.formId === 'string' ? details.formId : '';
  if (!formId) return null;

  const inputObj = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>;
  const siteObj = (details.site && typeof details.site === 'object' ? details.site : {}) as Record<string, unknown>;
  const siteOrigin = typeof siteObj.origin === 'string' && siteObj.origin ? siteObj.origin : 'https://browser';
  const siteHost = typeof siteObj.host === 'string' && siteObj.host ? siteObj.host : siteOrigin;
  const mode = details.mode === 'selection' ? 'selection' : 'form';
  const category = details.category === 'personal_info' ? 'personal_info' : 'credential';
  const expiresAt = typeof details.expiresAt === 'number' && details.expiresAt > 0
    ? details.expiresAt
    : messageTimestamp + 15 * 60_000;

  return {
    kind: 'input_form',
    formId,
    fallbackView: {
      formId,
      conversationId,
      runId,
      toolCallId: block.toolCallId ?? block.id,
      revision: 1,
      title: typeof inputObj.title === 'string' && inputObj.title.trim() ? inputObj.title.trim() : 'Browser input',
      ...(typeof inputObj.message === 'string' && inputObj.message.trim() ? { message: inputObj.message.trim() } : {}),
      siteOrigin,
      siteHost,
      category,
      mode,
      status: Date.now() > expiresAt ? 'expired' : 'init',
      saveOffered: false,
      expiresAt,
      createdAt: messageTimestamp,
      updatedAt: messageTimestamp,
    },
  };
}

function extractTakeoverFallback(
  block: ToolUseContent,
  conversationId: string,
  runId: string,
  messageTimestamp: number,
): Extract<ExtractedInteraction, { kind: 'takeover' }> | null {
  const details = parseReceiptObject(block);
  if (!details || details.ok !== true) return null;

  const parsedEmbedded = BrowserTakeoverViewSchema.safeParse(details.takeoverView);
  if (parsedEmbedded.success) {
    return {
      kind: 'takeover',
      assistanceId: parsedEmbedded.data.assistanceId,
      fallbackView: parsedEmbedded.data,
    };
  }

  const assistanceId = typeof details.assistanceId === 'string'
    ? details.assistanceId
    : typeof details.waitId === 'string'
      ? details.waitId
      : '';
  if (!assistanceId) return null;

  const inputObj = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>;
  const rawKind = details.takeoverKind ?? inputObj.kind;
  const kind = rawKind === 'payment' || rawKind === 'captcha' || rawKind === 'login' ? rawKind : 'other';
  const url = typeof details.url === 'string' ? details.url : undefined;
  let site: string | undefined;
  if (url) {
    try {
      site = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      site = undefined;
    }
  }
  const expiresAt = messageTimestamp + 15 * 60_000;

  return {
    kind: 'takeover',
    assistanceId,
    fallbackView: {
      assistanceId,
      conversationId,
      runId,
      toolCallId: block.toolCallId ?? block.id,
      revision: 1,
      kind,
      title: typeof details.title === 'string'
        ? details.title
        : typeof inputObj.title === 'string'
          ? inputObj.title
          : 'Take over browser',
      message: typeof inputObj.message === 'string' ? inputObj.message : '',
      ...(typeof details.amountText === 'string' ? { amountText: details.amountText } : {}),
      phase: Date.now() > expiresAt ? 'expired' : 'pending',
      ...(site ? { site } : {}),
      ...(url ? { url } : {}),
      browserSessionId: typeof details.browserSessionId === 'string' ? details.browserSessionId : 'default',
      expiresAt,
      createdAt: messageTimestamp,
      updatedAt: messageTimestamp,
    },
  };
}

/**
 * Renders ONLY `browser_request_input` and `browser_takeover` interactive cards for a turn.
 * Normal `browser` execution produces zero chat cards.
 */
export function TurnBrowserInteractions({
  message,
  conversationId,
  readonly = false,
  zh,
}: {
  message: Message;
  conversationId?: string | null;
  readonly?: boolean;
  zh: boolean;
}) {
  const inputFormsById = useBrowserInteractionStore((state) => state.inputFormsById);
  const takeoversById = useBrowserInteractionStore((state) => state.takeoversById);

  const items = useMemo<ExtractedInteraction[]>(() => {
    if (!conversationId || message.role !== 'assistant' || !message.content?.length) return [];
    const runId = message.turnId ?? message.renderKey ?? 'turn';
    const ts = message.timestamp || Date.now();
    const seenIds = new Set<string>();
    const list: ExtractedInteraction[] = [];

    for (const block of message.content) {
      if (block.type !== 'tool_use') continue;
      const interactionKind = classifyInteractionToolBlock(block);
      if (interactionKind === 'input_form') {
        const extracted = extractInputFormFallback(block, conversationId, runId, ts);
        if (extracted && !seenIds.has(`form:${extracted.formId}`)) {
          seenIds.add(`form:${extracted.formId}`);
          list.push(extracted);
        }
      } else if (interactionKind === 'takeover') {
        const extracted = extractTakeoverFallback(block, conversationId, runId, ts);
        if (extracted && !seenIds.has(`tk:${extracted.assistanceId}`)) {
          seenIds.add(`tk:${extracted.assistanceId}`);
          list.push(extracted);
        }
      }
    }
    return list;
  }, [conversationId, message.content, message.renderKey, message.role, message.timestamp, message.turnId]);

  if (items.length === 0) return null;

  return (
    <div data-turn-browser-interactions className="mt-2.5 flex flex-col gap-2">
      {items.map((item) => {
        if (item.kind === 'input_form') {
          const live = inputFormsById[item.formId] ?? item.fallbackView;
          return (
            <BrowserInputCard
              key={`form:${item.formId}`}
              form={live}
              readonly={readonly}
              zh={zh}
            />
          );
        }
        const live = takeoversById[item.assistanceId] ?? item.fallbackView;
        return (
          <BrowserTakeoverCard
            key={`tk:${item.assistanceId}`}
            takeover={live}
            readonly={readonly}
            zh={zh}
          />
        );
      })}
    </div>
  );
}

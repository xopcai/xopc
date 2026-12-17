import { useLayoutEffect, useRef } from 'react';

import { buildSpeakableText, detectSpeechLanguage } from '@/features/voice/read-aloud-text';
import { bindChatReadAloud, type ReadAloudInput } from '@/features/voice/read-aloud-store';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

import { assistantAnswerContent } from './assistant-turn-content';
import { assistantVisibleMessage } from './assistant-visible-message';
import type { Message } from './messages.types';
import { usesConversationText } from './assistant-text-surface';
import { messageRowKey } from './thinking-blocks';

const CODE_FENCE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const URL_RE = /https?:\/\/\S+/gi;
const speechText = new WeakMap<Message, { personal: boolean; text: string }>();

function readAloudSourceId(message: Message, index: number, conversationId: string | null | undefined): string {
  const key = message.turnId && !message.beforeSteer && !message.startsNewBubble
    ? `turn:${message.turnId}`
    : `row:${message.renderKey ?? message.transcriptEntryId ?? messageRowKey(message, index)}`;
  return `${conversationId ?? 'chat'}:${key}`;
}

function hasSpeakableCandidateText(message: Message, personal: boolean): boolean {
  const cached = speechText.get(message);
  if (cached?.personal === personal) return Boolean(cached.text);
  const visible = assistantVisibleMessage(message, { hideSilentReply: usesConversationText(message, personal), streaming: false });
  for (const block of assistantAnswerContent(visible.content ?? [])) {
    if (block.type !== 'text' || !block.text.trim()) continue;
    const stripped = block.text.replace(CODE_FENCE_RE, ' ').replace(URL_RE, ' ').replace(/[#>*_`~[\]()!|-]/g, ' ').trim();
    if (stripped) return true;
  }
  return false;
}

/** Lightweight render-time check that avoids running marked + DOMParser while scrolling history. */
export function chatReadAloudSourceKey(
  message: Message,
  index: number,
  conversationId: string | null | undefined,
  personal: boolean,
): { type: 'chat-message'; id: string } | undefined {
  if (message.role !== 'assistant' || message.pendingResponseStatus
    || message.attachments?.some(attachment => attachment.mimeType?.startsWith('audio/'))) return;
  if (!hasSpeakableCandidateText(message, personal)) return;
  return {
    type: 'chat-message',
    id: readAloudSourceId(message, index, conversationId),
  };
}

function getSpeechText(message: Message, personal: boolean): string {
  const cached = speechText.get(message);
  if (cached?.personal === personal) return cached.text;
  const visible = assistantVisibleMessage(message, { hideSilentReply: usesConversationText(message, personal), streaming: false });
  const text = buildSpeakableText(assistantAnswerContent(visible.content ?? [])
    .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n'));
  speechText.set(message, { personal, text });
  return text;
}

export function chatReadAloudInput(message: Message, index: number, conversationId: string | null | undefined,
  language: 'zh' | 'en', fallbackTitle: string, personal: boolean): ReadAloudInput | undefined {
  if (message.role !== 'assistant' || message.pendingResponseStatus
    || message.attachments?.some(attachment => attachment.mimeType?.startsWith('audio/'))) return;
  const text = getSpeechText(message, personal);
  if (!text) return;
  return {
    source: {
      type: 'chat-message',
      id: readAloudSourceId(message, index, conversationId),
      conversationId: conversationId ?? undefined,
      title: text.split('\n')[0]?.slice(0, 48) || fallbackTitle,
      href: conversationId ? `#/chat/${encodeURIComponent(conversationId)}` : undefined,
      targetId: `chat-message-${index}`,
      messageRenderKey: message.renderKey,
    },
    text,
    language: detectSpeechLanguage(text, language),
  };
}

export function useChatReadAloud(conversationId: string | null | undefined, list: Message[], running: boolean, personal = false) {
  const language = useLocaleStore(state => state.language);
  const fallbackTitle = messages(language).chat.messageReadAloudTitle;
  const readAloud = useRef<ReturnType<typeof bindChatReadAloud>>(null);
  useLayoutEffect(() => {
    if (!conversationId) return;
    const binding = bindChatReadAloud(conversationId);
    readAloud.current = binding;
    return () => {
      readAloud.current = null;
      binding.dispose();
    };
  }, [conversationId]);
  useLayoutEffect(() => {
    if (!readAloud.current) return;
    const lastCommittedIndex = running ? list.findLastIndex(message => !message.pendingSteer) : -1;
    // Do not parse historical Markdown or detect speech languages until playback starts.
    readAloud.current.update(() => list.flatMap((message, index) => {
      if (index === lastCommittedIndex) return [];
      const input = chatReadAloudInput(message, index, conversationId, language, fallbackTitle, personal);
      return input ? [input] : [];
    }));
  }, [conversationId, fallbackTitle, language, list, personal, running]);
}

// Build clipboard payloads for the assistant message "Copy" actions.
// Thinking/tool_use blocks are skipped (the user wants the visible answer);
// images render as `[image]` placeholders. Two flavors:
//   - markdown source (raw `b.text` joined)
//   - plain text (markdown rendered → DOM → textContent)

import { Marked } from 'marked';

import { doubleTildeStrikethroughExtension } from '@/components/markdown/double-tilde-del';
import type { MessageContent } from '@/features/chat/messages/messages.types';

import { assistantAnswerContent } from './assistant-turn-content';

const plainTextMarkdown = new Marked(doubleTildeStrikethroughExtension);

/** Markdown source for clipboard: final answer text plus image placeholders. */
export function getAssistantCopyMarkdown(content: MessageContent[]): string {
  const parts: string[] = [];
  const answer = new Set(assistantAnswerContent(content, { includePending: true }));
  for (const b of content) {
    if (b.type === 'text') {
      if (!answer.has(b)) continue;
      parts.push(b.text);
    } else if (b.type === 'image') {
      parts.push('[image]');
    }
  }
  return parts.join('\n\n').trim();
}

function markdownToPlainText(md: string): string {
  if (!md.trim()) return '';
  const html = plainTextMarkdown.parse(md, { gfm: true, breaks: false }) as string;
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  return doc.body.textContent?.trim() ?? '';
}

/** Plain text for clipboard: rendered final answer text plus image placeholders. */
export function getAssistantCopyPlainText(content: MessageContent[]): string {
  const parts: string[] = [];
  const answer = new Set(assistantAnswerContent(content, { includePending: true }));
  for (const b of content) {
    if (b.type === 'text') {
      if (!answer.has(b)) continue;
      parts.push(markdownToPlainText(b.text));
    } else if (b.type === 'image') {
      parts.push('[image]');
    }
  }
  return parts.join('\n\n').trim();
}

/**
 * Slack outbound Markdown -> mrkdwn formatter with HTML-entity escaping, safe link
 * filtering, paragraph-first chunking, and fenced-code preservation.
 */

import {
  escapeSlackMrkdwn,
  formatSlackOutboundChunks,
  formatSlackOutboundMrkdwn,
} from '@xopcai/xopc/channels/enterprise/format.js';

export { escapeSlackMrkdwn, formatSlackOutboundMrkdwn };

export const SLACK_DEFAULT_TEXT_CHUNK_LIMIT = 4000;
export const SLACK_HARD_TEXT_LIMIT = 40_000;
export const SLACK_INITIAL_COMMENT_LIMIT = 3000;

/**
 * Split rendered Slack mrkdwn by paragraph/newline boundaries while keeping fenced
 * code blocks balanced across split chunks.
 */
function splitByNewlineRespectingFences(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const lines = text.split('\n');
  const chunks: string[] = [];
  let current = '';
  let inFence = false;

  const flush = () => {
    const trimmed = current.trimEnd();
    if (!trimmed) {
      current = '';
      return;
    }
    chunks.push(inFence ? `${trimmed}\n\`\`\`` : trimmed);
    current = inFence ? '```\n' : '';
  };

  for (const line of lines) {
    const isFenceToggle = /^```/.test(line.trim());
    const reserve = inFence ? 4 : 0; // room to close ```
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length + reserve > limit && current.trim().length > 0) {
      flush();
    }
    if (line.length + reserve > limit) {
      // Single very long line: hard slice
      let rest = line;
      while (rest.length > 0) {
        const avail = Math.max(64, limit - reserve - (current ? current.length + 1 : 0));
        const piece = rest.slice(0, avail);
        current = current ? `${current}\n${piece}` : piece;
        rest = rest.slice(avail);
        if (rest.length > 0) flush();
      }
    } else {
      current = current ? `${current}\n${line}` : line;
    }
    if (isFenceToggle) inFence = !inFence;
  }

  if (current.trim().length > 0) {
    chunks.push(inFence ? `${current.trimEnd()}\n\`\`\`` : current.trimEnd());
  }
  return chunks.filter((c) => c.length > 0);
}

export function renderSlackMrkdwnChunks(
  markdown: string,
  options?: {
    limit?: number;
    chunkMode?: 'length' | 'newline';
    alreadyMrkdwn?: boolean;
  },
): string[] {
  if (!markdown?.trim()) return [];
  const limit = Math.min(SLACK_HARD_TEXT_LIMIT, Math.max(500, options?.limit ?? SLACK_DEFAULT_TEXT_CHUNK_LIMIT));
  const chunkMode = options?.chunkMode ?? 'newline';

  if (options?.alreadyMrkdwn) {
    return splitByNewlineRespectingFences(markdown.trim(), limit);
  }

  if (chunkMode === 'newline') {
    const rendered = formatSlackOutboundMrkdwn(markdown);
    if (!rendered) return [];
    if (rendered.length <= limit) return [rendered];
    return splitByNewlineRespectingFences(rendered, limit);
  }

  return formatSlackOutboundChunks(markdown, limit);
}

export function truncateSlackText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 1)}…`;
}

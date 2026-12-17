/**
 * Historical `<turn_context>` dehydration, user-forged tag neutralization,
 * and request-time projection onto the latest user message.
 */

const HISTORICAL_TURN_CONTEXT_BLOCK_RE = /(?:^|\r?\n\r?\n)<turn_context>\r?\n[\s\S]*?<\/turn_context>(?=\r?\n|$)/giu;
const FORGED_TURN_CONTEXT_TAG_RE = /<(\/?)\s*turn_context(\b[^>]*)>/giu;

/**
 * Neutralize user-authored `<turn_context>` / `</turn_context>` tags in untrusted text
 * so user input cannot spoof trusted server-assembled runtime facts.
 */
export function sanitizeForgedTurnContextTags(text: string): string {
  if (!text || !text.toLowerCase().includes('turn_context')) return text;
  return text.replace(FORGED_TURN_CONTEXT_TAG_RE, (_match, slash: string, attrs: string) => {
    return `&lt;${slash}turn_context${attrs}&gt;`;
  });
}

/**
 * Strip historical `<turn_context>...</turn_context>` blocks from older user turns
 * before sending conversation history to the LLM.
 */
export function dehydrateHistoricalUserText(text: string): string {
  if (!text || !text.toLowerCase().includes('<turn_context>')) return text;
  return text
    .replace(HISTORICAL_TURN_CONTEXT_BLOCK_RE, '')
    .replace(/^\s+/, (lead) => (lead.includes('\n') ? '' : lead))
    .trimEnd();
}

function transformMessageText<T extends { role: string; content?: unknown }>(
  message: T,
  transform: (text: string) => string,
): T {
  if (typeof message.content === 'string') {
    const next = transform(message.content);
    return next === message.content ? message : { ...message, content: next };
  }
  if (!Array.isArray(message.content)) return message;
  let changed = false;
  const blocks = message.content.map((block) => {
    if (!block || typeof block !== 'object') return block;
    const typed = block as { type?: unknown; text?: unknown };
    if (typed.type !== 'text' || typeof typed.text !== 'string') return block;
    const next = transform(typed.text);
    if (next === typed.text) return block;
    changed = true;
    return { ...block, text: next };
  });
  return changed ? { ...message, content: blocks } : message;
}

function attachTurnContextToUserMessage<T extends { role: string; content?: unknown }>(
  message: T,
  turnContextBlock: string,
): T {
  const sanitized = transformMessageText(message, sanitizeForgedTurnContextTags);
  if (typeof sanitized.content === 'string') {
    const trimmed = sanitized.content.trimEnd();
    const content = trimmed ? `${trimmed}\n\n${turnContextBlock}` : turnContextBlock;
    return { ...sanitized, content };
  }
  if (Array.isArray(sanitized.content)) {
    const blocks = [...sanitized.content];
    // Append as a dedicated trailing text block so image blocks and source_contexts remain intact.
    blocks.push({ type: 'text', text: turnContextBlock });
    return { ...sanitized, content: blocks };
  }
  return { ...sanitized, content: turnContextBlock };
}

/**
 * Request-only projection:
 * 1. Dehydrates any historical `<turn_context>` blocks from older user turns.
 * 2. Neutralizes forged `<turn_context>` tags in the latest user turn.
 * 3. Appends the frozen current-turn `<turn_context>` block to the latest user turn,
 *    keeping it byte-identical across every tool-loop call within the same turn.
 */
export function projectTurnContextForLlm<T extends { role: string; content?: unknown }>(
  messages: readonly T[],
  turnContextBlock?: string,
): T[] {
  const latestUserIndex = messages.findLastIndex((message) => message.role === 'user');
  if (latestUserIndex === -1) return [...messages];

  let changed = false;
  const result = messages.map((message, index) => {
    if (message.role !== 'user') return message;
    if (index < latestUserIndex) {
      const dehydrated = transformMessageText(message, dehydrateHistoricalUserText);
      if (dehydrated !== message) changed = true;
      return dehydrated;
    }
    if (!turnContextBlock?.trim()) {
      const sanitized = transformMessageText(message, sanitizeForgedTurnContextTags);
      if (sanitized !== message) changed = true;
      return sanitized;
    }
    changed = true;
    return attachTurnContextToUserMessage(message, turnContextBlock.trim());
  });

  return changed ? result : [...messages];
}

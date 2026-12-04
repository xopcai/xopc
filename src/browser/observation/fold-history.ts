import type { AgentMessage } from '@earendil-works/pi-agent-core';

const DEFAULT_KEEP_FULL_OBSERVATIONS = 1;

function extractLine(text: string, prefix: string): string | undefined {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`^${escaped}\\s*(.+)$`, 'm'));
  return match?.[1]?.trim();
}

/**
 * Summarize an older `browser_use` observation into a compact 3-line breadcrumb
 * while preserving Session/Tab/Revision/URL/Title metadata and dropping large
 * DOM element lists, text excerpts, and stale base64 screenshots.
 */
function foldBrowserObservationText(text: string): string {
  const session = extractLine(text, 'Session:') ?? 'unknown';
  const tab = extractLine(text, 'Tab:') ?? 'unknown';
  const revision = extractLine(text, 'Revision:') ?? '?';
  const url = extractLine(text, 'URL:') ?? 'unknown';
  const title = extractLine(text, 'Title:') ?? '';
  const errorLine = text.startsWith('[') ? text.split('\n', 1)[0] : undefined;

  return [
    '[Earlier browser observation folded to save context]',
    ...(errorLine ? [`Outcome: ${errorLine}`] : []),
    `Session: ${session} | Tab: ${tab} | Revision: ${revision}`,
    `URL: ${url}${title ? ` | Title: ${title}` : ''}`,
    '(Stale DOM refs omitted; use the latest observation for current elements and page text.)',
  ].join('\n');
}

function isFoldableBrowserResult(message: AgentMessage): boolean {
  if (message.role !== 'toolResult' || message.toolName !== 'browser_use') return false;
  if (!Array.isArray(message.content)) return false;
  return message.content.some(
    (part) =>
      part.type === 'text'
      && (part.text.includes('<untrusted_page_observation>') || part.text.includes('Interactive elements:')),
  );
}

/**
 * Collapse older `browser_use` tool results before sending messages to the LLM.
 * - Keeps the most recent `keepFull` observations completely intact.
 * - Drops base64 screenshots from any `browser_use` result older than the single most recent one.
 * - Rewrites older observations into a ~40-token breadcrumb so 15–30 step browser runs
 *   avoid O(N^2) cumulative token blowup.
 */
export function foldOlderBrowserObservations(
  messages: AgentMessage[],
  keepFull = DEFAULT_KEEP_FULL_OBSERVATIONS,
): AgentMessage[] {
  const browserIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (isFoldableBrowserResult(messages[i]!)) {
      browserIndices.push(i);
    }
  }
  if (browserIndices.length <= 1) return messages;

  const latestIdx = browserIndices[browserIndices.length - 1]!;
  const keepFullCutoff = browserIndices[Math.max(0, browserIndices.length - keepFull)]!;

  let mutated = false;
  const next = messages.map((message, index) => {
    if (!isFoldableBrowserResult(message) || message.role !== 'toolResult') return message;

    // Older than the keepFull window: fold text AND drop images.
    if (index < keepFullCutoff) {
      const fullText = message.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      mutated = true;
      return {
        ...message,
        content: [{ type: 'text' as const, text: foldBrowserObservationText(fullText) }],
      };
    }

    // Within keepFull window, but NOT the latest observation: keep text, drop stale base64 images.
    if (index < latestIdx && message.content.some((part) => part.type === 'image')) {
      mutated = true;
      return {
        ...message,
        content: message.content.filter((part) => part.type !== 'image'),
      };
    }

    return message;
  });

  return mutated ? next : messages;
}

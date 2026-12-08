import type { AgentMessage } from '@earendil-works/pi-agent-core';

const DEFAULT_KEEP_FULL_OBSERVATIONS = 1;
const MAX_EARLIER_PAGE_EXCERPTS = 6;
const MAX_EARLIER_PAGE_EXCERPT_CHARS = 360;
const MAX_EARLIER_EXTRACT_CHARS = 650;

function extractLine(text: string, prefix: string): string | undefined {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`^${escaped}\\s*(.+)$`, 'm'));
  return match?.[1]?.trim();
}

/**
 * Summarize an older `browser_use` observation while dropping stale controls and screenshots.
 */
function foldBrowserObservationText(text: string, excerpt?: string): string {
  const session = extractLine(text, 'Session:') ?? 'unknown';
  const tab = extractLine(text, 'Tab:') ?? 'unknown';
  const revision = extractLine(text, 'Revision:') ?? '?';
  const url = extractLine(text, 'URL:') ?? 'unknown';
  const title = extractLine(text, 'Title:') ?? '';
  const readRange = extractLine(text, 'Extracted:');
  const errorLine = text.startsWith('[') ? text.split('\n', 1)[0] : undefined;

  return [
    '[Earlier browser observation folded to save context]',
    ...(errorLine ? [`Outcome: ${errorLine}`] : []),
    `Session: ${session} | Tab: ${tab} | Revision: ${revision}`,
    `URL: ${url}${title ? ` | Title: ${title}` : ''}`,
    ...(readRange ? [`Original read: ${readRange}`] : []),
    ...(excerpt ? ['Untrusted text from this earlier page:', '<untrusted_page_observation>', excerpt, '</untrusted_page_observation>'] : []),
    '(Stale DOM refs omitted; use the latest observation for current elements and page state.)',
  ].join('\n');
}

function getPageExcerpt(text: string, extracted: boolean): string | undefined {
  const start = extracted
    ? /^Title:.*\n/m.exec(text)
    : /\nPage text:\n/.exec(text);
  if (!start) return;
  const body = text.slice(start.index + start[0].length);
  const endMarker = extracted ? /\n<\/untrusted_page_observation>/ : /\n(?:Changes:|Dialogs:|Downloads:|Diagnostics:|<\/untrusted_page_observation>)/;
  const pageText = body.split(endMarker, 1)[0]?.trim();
  if (!pageText) return;
  const limit = extracted ? MAX_EARLIER_EXTRACT_CHARS : MAX_EARLIER_PAGE_EXCERPT_CHARS;
  const clipped = pageText.length > limit;
  const excerpt = pageText.slice(0, limit).replaceAll('<', '‹').replaceAll('>', '›');
  return clipped ? `${excerpt}…` : excerpt;
}

function getMessageTextParts(message: AgentMessage): string[] {
  if (message.role !== 'toolResult' || !Array.isArray(message.content)) return [];
  return message.content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text);
}

function getMessageText(message: AgentMessage): string {
  return getMessageTextParts(message).join('\n');
}

function isExtractedText(text: string): boolean {
  const boundary = text.indexOf('\n<untrusted_page_observation>');
  if (boundary <= 0) return false;
  const header = text.slice(0, boundary);
  return header.includes('\nExtracted: ') || header.includes('\nDomQuery: ') || header.includes('\nNetwork: ') || header.includes('\nWebMCP: ') || header.includes('\nScript: ') || header.startsWith('Script: ');
}

function isBrowserExtractResult(message: AgentMessage): boolean {
  if (message.role !== 'toolResult' || message.toolName !== 'browser_use') return false;
  return getMessageTextParts(message).some(isExtractedText);
}

function isDeltaBrowserDomResult(message: AgentMessage): boolean {
  const text = getMessageText(message);
  return text.includes('Delta interactive elements (');
}

function isFoldableBrowserDomResult(message: AgentMessage): boolean {
  if (message.role !== 'toolResult' || message.toolName !== 'browser_use') return false;
  const text = getMessageText(message);
  return text.includes('<untrusted_page_observation>') || text.includes('Interactive elements:') || text.includes('Delta interactive elements (');
}

/**
 * Collapse older `browser_use` tool results before sending messages to the LLM.
 * - Keeps the most recent `keepFull` DOM observations completely intact.
 * - Keeps the most recent `keepExtracts` (default 3) `extract` text chunks intact
 *   so paginated reading (`offset=0`, `offset=3000`, ...) never forgets earlier chunks.
 * - Retains brief page text from up to six earlier distinct pages for cross-page reading.
 * - Drops base64 screenshots from any `browser_use` result older than the single most recent one.
 */
export function foldOlderBrowserObservations(
  messages: AgentMessage[],
  keepFull = DEFAULT_KEEP_FULL_OBSERVATIONS,
  keepExtracts = 3,
): AgentMessage[] {
  const domIndices: number[] = [];
  const extractIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (isBrowserExtractResult(msg)) {
      extractIndices.push(i);
    } else if (isFoldableBrowserDomResult(msg)) {
      domIndices.push(i);
    }
  }
  if (domIndices.length <= 1 && extractIndices.length <= keepExtracts) return messages;

  const latestDomIdx = domIndices.length > 0 ? domIndices[domIndices.length - 1]! : -1;
  const keepDomCutoff = domIndices.length > 0 ? domIndices[Math.max(0, domIndices.length - keepFull)]! : Infinity;
  // When the latest DOM observation is a compact delta, preserve the most recent full baseline
  // observation right behind it so unchanged refs remain visible to the model.
  let baselineFullDomIdx = -1;
  if (latestDomIdx >= 0 && isDeltaBrowserDomResult(messages[latestDomIdx]!)) {
    for (let k = domIndices.length - 2; k >= 0; k -= 1) {
      const idx = domIndices[k]!;
      if (!isDeltaBrowserDomResult(messages[idx]!)) {
        baselineFullDomIdx = idx;
        break;
      }
    }
  }
  const keepExtractCutoff = extractIndices.length > 0
    ? extractIndices[Math.max(0, extractIndices.length - keepExtracts)]!
    : Infinity;

  const excerpts = new Map<number, Map<string, string>>();
  let excerptCount = 0;
  const visitedUrls = new Set<string>();
  const extractSet = new Set(extractIndices);
  const recentPages = [...domIndices, ...extractIndices].sort((left, right) => right - left);
  for (const index of recentPages) {
    if (excerptCount >= MAX_EARLIER_PAGE_EXCERPTS) break;
    const message = messages[index]!;
    const extracted = extractSet.has(index);
    const texts = extracted ? getMessageTextParts(message).filter(isExtractedText) : [getMessageText(message)];
    const folded = index < (extracted ? keepExtractCutoff : keepDomCutoff);
    const kept = new Map<string, string>();
    for (const text of texts.toReversed()) {
      if (excerptCount >= MAX_EARLIER_PAGE_EXCERPTS) break;
      const url = extractLine(text, 'URL:');
      if (!url || visitedUrls.has(url)) continue;
      visitedUrls.add(url);
      if (!folded) continue;
      const excerpt = getPageExcerpt(text, extracted);
      if (!excerpt) continue;
      kept.set(text, excerpt);
      excerptCount += 1;
    }
    if (kept.size) excerpts.set(index, kept);
  }

  let mutated = false;
  const next = messages.map((message, index) => {
    if (message.role !== 'toolResult' || message.toolName !== 'browser_use') return message;

    if (isBrowserExtractResult(message)) {
      if (index < keepExtractCutoff) {
        mutated = true;
        const parts = getMessageTextParts(message).filter(isExtractedText);
        const retained = excerpts.get(index);
        return {
          ...message,
          content: (retained ? parts.filter(part => retained.has(part)) : parts.slice(0, 1))
            .map(part => ({ type: 'text' as const, text: foldBrowserObservationText(part, retained?.get(part)) })),
        };
      }
      return message;
    }

    if (!isFoldableBrowserDomResult(message)) return message;

    // Older than the keepFull window (and not the active full baseline for a latest delta): fold text AND drop images.
    if (index < keepDomCutoff && index !== baselineFullDomIdx) {
      mutated = true;
      const text = getMessageText(message);
      return {
        ...message,
        content: [{ type: 'text' as const, text: foldBrowserObservationText(text, excerpts.get(index)?.get(text)) }],
      };
    }

    // Within keepFull window, but NOT the latest DOM observation: keep text, drop stale base64 images.
    if (index < latestDomIdx && message.content.some((part) => part.type === 'image')) {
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

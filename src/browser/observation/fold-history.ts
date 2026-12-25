import type { AgentMessage } from '@earendil-works/pi-agent-core';

const DEFAULT_KEEP_FULL_OBSERVATIONS = 1;
const MAX_EARLIER_PAGE_EXCERPTS = 6;
const MAX_DEFERRED_DOM_BYTES = 3072;
const MAX_EARLIER_PAGE_EXCERPT_CHARS = 360;
const MAX_EARLIER_EXTRACT_CHARS = 650;
// KV-cache-safe stride hysteresis thresholds for CodeAct `browser` observations:
// - Images: keep up to K_max=4; once >4, mask oldest down to K_min=2 (stride 3 turns).
// - Large (>6 KiB) text outputs: keep up to M_max=5; once >5, fold oldest down to M_min=3
//   retaining 1200 chars head + 600 chars tail so URL/header/first-screen items AND footer totals survive.
const MAX_UNMASKED_BROWSER_IMAGES = 4;
const MIN_UNMASKED_BROWSER_IMAGES = 2;
const MAX_UNMASKED_LARGE_BROWSER_TEXTS = 5;
const MIN_UNMASKED_LARGE_BROWSER_TEXTS = 3;
const LARGE_BROWSER_TEXT_BYTES = 6144;
const ARCHIVED_BROWSER_HEAD_CHARS = 1200;
const ARCHIVED_BROWSER_TAIL_CHARS = 600;

function strideMaskCount(total: number, maxKeep: number, minKeep: number): number {
  if (total <= maxKeep) return 0;
  const stride = Math.max(1, maxKeep - minKeep + 1);
  return Math.floor((total - minKeep) / stride) * stride;
}

function foldBrowserScriptText(text: string, callId?: string): string {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (text.length <= ARCHIVED_BROWSER_HEAD_CHARS + ARCHIVED_BROWSER_TAIL_CHARS + 160) {
    return text;
  }
  const head = text.slice(0, ARCHIVED_BROWSER_HEAD_CHARS);
  const tail = text.slice(-ARCHIVED_BROWSER_TAIL_CHARS);
  const idPart = callId ? ` call_id=${callId}` : '';
  return `${head}\n...[archived browser observation:${idPart} bytes=${totalBytes}]...\n${tail}`;
}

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
    'Stale refs omitted. Use current controls only.',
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
  return header.includes('\nExtracted: ') || header.includes('\nDomQuery: ') || header.includes('\nNetwork: ');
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

const DOM_HEADER = /^(?:Browser: [^\n]+\n)?Session: ([^\n]+)\nTab: ([^\n]+)\nRevision: (\d+)\b/;

// Pair short, consecutive text observations. Never defer a screenshot, a delta
// or an error, and never bring back a result already retired by another tool.
function canPairDom(messages: AgentMessage[], previous: number, current: number): boolean {
  const older = messages[previous]!;
  const newer = messages[current]!;
  if (older.role !== 'toolResult' || newer.role !== 'toolResult' || older.isError || newer.isError
    || older.content.length !== 1 || older.content[0]?.type !== 'text'
    || newer.content.some(part => part.type === 'image')) return false;
  const text = older.content[0].text;
  if (Buffer.byteLength(text) > MAX_DEFERRED_DOM_BYTES || isDeltaBrowserDomResult(older)
    || isDeltaBrowserDomResult(newer)) return false;
  const nextText = getMessageText(newer);
  const a = DOM_HEADER.exec(text);
  const b = DOM_HEADER.exec(nextText);
  if (!a || !b || a[1] !== b[1] || a[2] !== b[2] || Number(a[3]) >= Number(b[3])) return false;
  const url = extractLine(text, 'URL:');
  // Same-page reads don't invalidate a control snapshot. A new user turn,
  // a write, a batch or a different source always ends the pair.
  for (let i = previous + 1; i < current; i++) {
    const between = messages[i]!;
    if (between.role === 'assistant') continue;
    if (between.role !== 'toolResult' || between.toolName !== 'browser_use' || between.isError
      || between.content.length !== 1 || between.content[0]?.type !== 'text') return false;
    const body = between.content[0].text;
    const read = /^(?:Browser: [^\n]+\n)?Session: ([^\n]+)\nTab: ([^\n]+)\nRevision: \d+\n(?:Extracted|DomQuery): /.exec(body);
    if (!read || read[1] !== a[1] || read[2] !== a[2] || extractLine(body, 'URL:') !== url) return false;
  }
  const origin = URL.parse(url ?? '')?.origin;
  return !!origin && origin !== 'null' && origin === URL.parse(extractLine(nextText, 'URL:') ?? '')?.origin;
}

// Only a newer extraction on the same tab can retire its current DOM baseline.
// Match the host header, never a line embedded in page text.
const READ_HEADER = /^Session: ([^\n]+)\nTab: ([^\n]+)\nRevision: (\d+)\nExtracted: /;
function supersedesDom(read: string, dom: string): boolean {
  const next = READ_HEADER.exec(read);
  const prior = DOM_HEADER.exec(dom);
  return Boolean(next && prior && next[1] === prior[1] && next[2] === prior[2]
    && Number(next[3]) > Number(prior[3]) && extractLine(read, 'URL:') !== extractLine(dom, 'URL:'));
}

// A short structured result can stay one extra turn. Never retire partial reads early.
function smallQuery(message: AgentMessage): boolean {
  if (message.role !== 'toolResult' || message.isError || message.content.length !== 1) return false;
  const [text] = getMessageTextParts(message);
  return !!text && text.length <= 2048 && /^Session: [^\n]+\nTab: [^\n]+\nRevision: \d+\nDomQuery: /.test(text);
}

function repeatedReads(messages: AgentMessage[], indices: number[], cutoff: number, preservePrefix: boolean) {
  const seen = new Map<string, boolean>();
  const duplicates = new Map<number, Set<string>>();
  for (const index of indices.toReversed()) {
    if (index < cutoff) break;
    const message = messages[index]!;
    if (message.role !== 'toolResult' || message.isError) continue;
    const keys = new Map<string, boolean>();
    for (const text of getMessageTextParts(message)) {
      if (text.length < 512 || !READ_HEADER.test(text)) continue;
      // Include scope, offset, URL and all evidence. Never infer equality from a URL alone.
      const key = text.replace(/\nRevision: \d+\n/, '\n');
      const later = seen.get(key);
      // A single unchanged read can point backwards once we know the source survived pruning.
      if (later !== undefined && !(preservePrefix && message.content.length === 1 && later)) {
        const parts = duplicates.get(index) ?? new Set<string>();
        parts.add(text);
        duplicates.set(index, parts);
      }
      keys.set(key, message.content.length === 1);
    }
    for (const [key, single] of keys) seen.set(key, single);
  }
  return duplicates;
}

/**
 * Fold independent page reads in pairs. Advancing the cutoff on every request
 * invalidates the KV prefix of every subsequent tool call, even an unchanged one.
 * Keep the normal three-result window for batches, partial reads and failures.
 */
function groupableRead(message: AgentMessage): boolean {
  if (message.role !== 'toolResult' || message.isError || message.content.length !== 1) return false;
  const [text] = getMessageTextParts(message);
  if (!text || !isExtractedText(text)) return false;
  const header = text.slice(0, text.indexOf('\n<untrusted_page_observation>'));
  const range = /\nExtracted: chars 0-(\d+) of (\d+)\b/.exec(header);
  return !!range && range[1] === range[2] && !/next offset|source scan limit/.test(header);
}

/**
 * Collapse older `browser` and legacy `browser_use` tool results before sending messages to the LLM.
 * - For `browser`: drops base64 screenshots from any result older than the single most recent `browser` call,
 *   and folds verbose outputs older than the recent window while keeping short return values intact.
 * - For legacy `browser_use`: keeps the most recent `keepFull` DOM observations, `keepExtracts` (default 3) reads,
 *   retains brief page text from up to six earlier distinct pages, and drops stale base64 screenshots.
 */
export function foldOlderBrowserObservations(
  messages: AgentMessage[],
  keepFull = DEFAULT_KEEP_FULL_OBSERVATIONS,
  keepExtracts = 3,
  groupReads = false,
): AgentMessage[] {
  const domIndices: number[] = [];
  const extractIndices: number[] = [];
  const scriptIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (msg.role === 'toolResult' && msg.toolName === 'browser') {
      scriptIndices.push(i);
    } else if (isBrowserExtractResult(msg)) {
      extractIndices.push(i);
    } else if (isFoldableBrowserDomResult(msg)) {
      domIndices.push(i);
    }
  }
  if (domIndices.length + extractIndices.length <= 1 && scriptIndices.length <= 1) return messages;

  const scriptImageIndices: number[] = [];
  const scriptLargeTextIndices: number[] = [];
  for (const idx of scriptIndices) {
    const msg = messages[idx]!;
    if (msg.role !== 'toolResult') continue;
    if (msg.content.some((part) => part.type === 'image')) {
      scriptImageIndices.push(idx);
    }
    if (!msg.isError && Buffer.byteLength(getMessageText(msg), 'utf8') > LARGE_BROWSER_TEXT_BYTES) {
      scriptLargeTextIndices.push(idx);
    }
  }
  const maskedImageCount = strideMaskCount(
    scriptImageIndices.length,
    MAX_UNMASKED_BROWSER_IMAGES,
    MIN_UNMASKED_BROWSER_IMAGES,
  );
  const maskedLargeTextCount = strideMaskCount(
    scriptLargeTextIndices.length,
    MAX_UNMASKED_LARGE_BROWSER_TEXTS,
    MIN_UNMASKED_LARGE_BROWSER_TEXTS,
  );
  const maskedScriptImages = new Set(scriptImageIndices.slice(0, maskedImageCount));
  const maskedScriptLargeTexts = new Set(scriptLargeTextIndices.slice(0, maskedLargeTextCount));

  const latestDomIdx = domIndices.length > 0 ? domIndices[domIndices.length - 1]! : -1;
  const latestRead = extractIndices.at(-1) ?? -1;
  const latestDom = latestDomIdx >= 0 && latestRead > latestDomIdx ? getMessageText(messages[latestDomIdx]!) : '';
  // Retirement is monotonic even when a later query has no navigation header.
  const retired = Boolean(latestDom) && extractIndices.some(index => index > latestDomIdx
    && getMessageTextParts(messages[index]!).some(part => supersedesDom(part, latestDom)));
  let firstDom = Math.max(0, domIndices.length - keepFull);
  if (groupReads && !retired && keepFull === 1 && firstDom % 2 === 1
    && canPairDom(messages, domIndices[firstDom - 1]!, latestDomIdx)) {
    firstDom--;
  }
  const keepDomCutoff = !retired ? domIndices[firstDom] ?? Infinity : Infinity;
  // When the latest DOM observation is a compact delta, preserve the most recent full baseline
  // observation right behind it so unchanged refs remain visible to the model.
  let baselineFullDomIdx = -1;
  if (!retired && latestDomIdx >= 0 && isDeltaBrowserDomResult(messages[latestDomIdx]!)) {
    for (let k = domIndices.length - 2; k >= 0; k -= 1) {
      const idx = domIndices[k]!;
      if (!isDeltaBrowserDomResult(messages[idx]!)) {
        baselineFullDomIdx = idx;
        break;
      }
    }
  }
  let firstKept = Math.max(0, extractIndices.length - keepExtracts);
  if (groupReads && keepExtracts >= 3 && firstKept % 2 === 1
    && groupableRead(messages[extractIndices[firstKept]!]!)) {
    firstKept++;
  } else if (groupReads && keepExtracts >= 3 && firstKept % 2 === 1
    && smallQuery(messages[extractIndices[firstKept - 1]!]!)) {
    firstKept--;
  }
  const keepExtractCutoff = extractIndices[firstKept] ?? Infinity;

  const duplicates = repeatedReads(messages, extractIndices, keepExtractCutoff, groupReads);
  if (
    !retired
    && !duplicates.size
    && domIndices.length <= 1
    && extractIndices.length <= keepExtracts
    && maskedScriptImages.size === 0
    && maskedScriptLargeTexts.size === 0
  ) {
    return messages;
  }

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
    if (message.role !== 'toolResult') return message;

    if (message.toolName === 'browser') {
      const maskImg = maskedScriptImages.has(index);
      const maskTxt = maskedScriptLargeTexts.has(index);
      if (!maskImg && !maskTxt) return message;
      mutated = true;
      const callId = message.toolCallId;
      let imgNoteAdded = false;
      const nextContent: typeof message.content = [];
      for (const part of message.content) {
        if (maskImg && part.type === 'image') {
          if (!imgNoteAdded) {
            nextContent.push({
              type: 'text',
              text: `[archived browser observation image: call_id=${callId}]`,
            });
            imgNoteAdded = true;
          }
          continue;
        }
        if (maskTxt && part.type === 'text' && Buffer.byteLength(part.text, 'utf8') > LARGE_BROWSER_TEXT_BYTES) {
          nextContent.push({
            type: 'text',
            text: foldBrowserScriptText(part.text, callId),
          });
          continue;
        }
        nextContent.push(part);
      }
      return {
        ...message,
        content: nextContent.length > 0
          ? nextContent
          : [{ type: 'text' as const, text: `[archived browser observation: call_id=${callId}]` }],
      };
    }

    if (message.toolName !== 'browser_use') return message;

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
      const repeated = duplicates.get(index);
      if (repeated) {
        mutated = true;
        return {
          ...message,
          content: message.content.map(part => part.type === 'text' && repeated.has(part.text)
            ? { type: 'text' as const, text: part.text.split('\n').slice(0, 4).join('\n') + '\nIdentical read retained in a later result.' }
            : part),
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

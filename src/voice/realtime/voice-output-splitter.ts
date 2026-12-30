import { formatVoiceReferenceText } from './voice-reference-text.js';

export type VoiceScreenCardKind = 'card' | 'table' | 'code' | 'file' | 'link' | 'summary';

export interface VoiceScreenCard {
  kind: VoiceScreenCardKind;
  title: string;
  preview: string;
  openUri?: string;
}

export interface VoiceExplicitArtifactHint {
  kind?: VoiceScreenCardKind;
  title?: string;
  openUri?: string;
}

export interface VoiceDualChannelOutput {
  /** Concise spoken brief (1–3 natural sentences, stripped of Markdown/code/URLs). */
  spokenSummary: string;
  /** Structured or long-form content suitable for floating on the call screen. */
  screenCard?: VoiceScreenCard;
  /** Compact factual digest for follow-up questions (not meant to be recited verbatim). */
  referenceFacts?: string;
  /** Full cleaned reference text (bounded to 8,000 chars for status queries). */
  referenceText: string;
}

const MAX_PREVIEW_CHARS = 8_000;
const MAX_SPOKEN_CJK_CHARS = 150;
const MAX_SPOKEN_LATIN_CHARS = 240;
const MAX_REFERENCE_FACTS_CHARS = 1_200;
const SHORT_REPLY_CARD_THRESHOLD = 180;

const CODE_FENCE_RE = /```[\s\S]*?(?:```|$)/gu;
const MARKDOWN_TABLE_LINE_RE = /^\|.+\|$/u;
const MARKDOWN_TABLE_SEP_RE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/u;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(((?:https?:\/\/|xopc:\/\/)[^)\s]+)\)/giu;
const RAW_URL_RE = /\bhttps?:\/\/[^\s)<>]+/giu;
const XOPC_URI_RE = /\bxopc:\/\/[^\s)<>]+/iu;
const BULLET_LINE_RE = /^\s*(?:[-*+•]|\d+[.)、])\s+/u;
const HEADING_LINE_RE = /^#{1,6}\s+(.+)$/u;

function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/u.test(text);
}

function cleanTitleText(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/u, '')
    .replace(MARKDOWN_LINK_RE, '$1')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/^[-*+•]\s+/u, '')
    .replace(/[：:。.!！?？\s]+$/u, '')
    .trim();
}

function extractTitle(
  rawText: string,
  taskTitle?: string,
  explicit?: VoiceExplicitArtifactHint,
): string {
  if (explicit?.title?.trim()) {
    return cleanTitleText(explicit.title).slice(0, 120) || 'Task result';
  }
  const lines = rawText.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const heading = HEADING_LINE_RE.exec(line);
    if (heading?.[1]) {
      const cleaned = cleanTitleText(heading[1]);
      if (cleaned.length >= 2) return cleaned.slice(0, 120);
    }
  }
  if (taskTitle?.trim()) {
    const cleaned = cleanTitleText(taskTitle);
    if (cleaned.length >= 2) return cleaned.slice(0, 120);
  }
  for (const line of lines) {
    if (line.startsWith('```') || MARKDOWN_TABLE_LINE_RE.test(line)) continue;
    const cleaned = cleanTitleText(line);
    if (cleaned.length >= 2) {
      return cleaned.length > 42 ? `${cleaned.slice(0, 40)}…` : cleaned;
    }
  }
  return 'Task result';
}

function detectCardKind(
  rawText: string,
  explicit?: VoiceExplicitArtifactHint,
): { kind: VoiceScreenCardKind; hasCode: boolean; hasTable: boolean; linkCount: number; bulletCount: number; openUri?: string } {
  const hasCode = /```/u.test(rawText);
  const lines = rawText.split(/\r?\n/u).map((l) => l.trim());
  const tableLines = lines.filter((l) => MARKDOWN_TABLE_LINE_RE.test(l) && !MARKDOWN_TABLE_SEP_RE.test(l));
  const hasTable = tableLines.length >= 2;
  const markdownLinks = [...rawText.matchAll(MARKDOWN_LINK_RE)];
  const rawUrls = rawText.match(RAW_URL_RE) ?? [];
  const linkCount = Math.max(markdownLinks.length, rawUrls.length);
  const bulletCount = lines.filter((l) => BULLET_LINE_RE.test(l)).length;
  const xopcMatch = XOPC_URI_RE.exec(rawText);
  const openUri = explicit?.openUri ?? xopcMatch?.[0] ?? markdownLinks[0]?.[2];

  if (explicit?.kind) {
    return { kind: explicit.kind, hasCode, hasTable, linkCount, bulletCount, openUri };
  }
  if (hasCode) return { kind: 'code', hasCode, hasTable, linkCount, bulletCount, openUri };
  if (hasTable) return { kind: 'table', hasCode, hasTable, linkCount, bulletCount, openUri };
  if (linkCount >= 2) return { kind: 'link', hasCode, hasTable, linkCount, bulletCount, openUri };
  return { kind: 'summary', hasCode, hasTable, linkCount, bulletCount, openUri };
}

function extractSpokenSummary(
  rawText: string,
  meta: { hasCode: boolean; hasTable: boolean; title: string },
  showCard: boolean,
): string {
  // Remove fenced code blocks and markdown tables before summarizing for speech.
  const withoutCode = rawText.replace(CODE_FENCE_RE, ' ');
  const proseLines: string[] = [];
  for (const rawLine of withoutCode.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (MARKDOWN_TABLE_LINE_RE.test(trimmed) || MARKDOWN_TABLE_SEP_RE.test(trimmed)) continue;
    if (HEADING_LINE_RE.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(MARKDOWN_LINK_RE, '$1')
      .replace(RAW_URL_RE, '')
      .replace(/\*\*([^*]+)\*\*/gu, '$1')
      .replace(/`([^`]+)`/gu, '$1')
      .replace(BULLET_LINE_RE, '')
      .replace(/\s{2,}/gu, ' ')
      .trim();
    if (cleaned) proseLines.push(cleaned);
  }

  const joined = proseLines.join(' ').trim();
  if (!joined) {
    const cjk = hasCjk(rawText) || hasCjk(meta.title);
    if (meta.hasCode) return cjk ? `已生成代码「${meta.title}」，内容已显示在屏幕上。` : `Generated code for ${meta.title}. You can view it on screen.`;
    if (meta.hasTable) return cjk ? `已整理好表格「${meta.title}」，详情已显示在屏幕上。` : `Prepared the table for ${meta.title}. Details are on screen.`;
    return cjk ? `已完成「${meta.title}」，详情已显示在屏幕上。` : `Finished ${meta.title}. Details are on screen.`;
  }

  const maxChars = hasCjk(joined) ? MAX_SPOKEN_CJK_CHARS : MAX_SPOKEN_LATIN_CHARS;
  if (!showCard && joined.length <= maxChars) {
    return joined;
  }

  // Split into natural sentences (CJK punctuation does not require trailing spaces; Latin does to avoid splitting decimals like 2.1).
  const sentences = joined
    .split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

  let brief = '';
  let count = 0;
  for (const sentence of sentences) {
    if (count >= 3) break;
    const sep = !brief ? '' : (hasCjk(brief.slice(-1)) || /[。！？]$/u.test(brief) ? '' : ' ');
    const candidate = `${brief}${sep}${sentence}`;
    if (candidate.length > maxChars) {
      if (!brief) {
        brief = `${sentence.slice(0, maxChars - 1).trim()}…`;
      }
      break;
    }
    brief = candidate;
    count += 1;
  }

  return brief || `${joined.slice(0, maxChars - 1).trim()}…`;
}

function buildReferenceFacts(referenceText: string, spokenSummary: string): string | undefined {
  const trimmed = referenceText.trim();
  if (!trimmed || trimmed === spokenSummary.trim()) return undefined;
  if (trimmed.length <= MAX_REFERENCE_FACTS_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_REFERENCE_FACTS_CHARS - 1).trim()}…`;
}

/**
 * Deterministically split an Agent reply into a concise spoken brief,
 * an optional floating screen card, and a compact follow-up fact index.
 */
export function splitVoiceDualChannelOutput(input: {
  rawText: string;
  normalizedReferenceText?: string;
  taskTitle?: string;
  explicitArtifact?: VoiceExplicitArtifactHint;
}): VoiceDualChannelOutput {
  const raw = input.rawText.trim();
  const referenceText = (input.normalizedReferenceText ?? formatVoiceReferenceText(raw)).slice(-MAX_PREVIEW_CHARS).trim();
  if (!raw) {
    return { spokenSummary: '', referenceText: '' };
  }

  const meta = detectCardKind(raw, input.explicitArtifact);
  const title = extractTitle(raw, input.taskTitle, input.explicitArtifact);

  // Only emit a screen card when there is structured content, explicit artifact, or long-form detail.
  const shouldEmitCard = Boolean(
    input.explicitArtifact ||
      meta.hasCode ||
      meta.hasTable ||
      meta.linkCount >= 2 ||
      meta.bulletCount >= 3 ||
      raw.length > SHORT_REPLY_CARD_THRESHOLD,
  );

  const spokenSummary = extractSpokenSummary(raw, { hasCode: meta.hasCode, hasTable: meta.hasTable, title }, shouldEmitCard);

  if (!shouldEmitCard) {
    return {
      spokenSummary: referenceText || spokenSummary,
      referenceText: referenceText || spokenSummary,
    };
  }

  const screenCard: VoiceScreenCard = {
    kind: meta.kind,
    title,
    preview: raw.slice(0, MAX_PREVIEW_CHARS),
    ...(meta.openUri ? { openUri: meta.openUri.slice(0, 1_024) } : {}),
  };

  return {
    spokenSummary,
    screenCard,
    referenceFacts: buildReferenceFacts(referenceText, spokenSummary),
    referenceText,
  };
}

export type HumanThinkingSummary = {
  isLong: boolean;
  headline: string;
  points: string[];
  liveFocus: string;
};

const LONG_CHAR_THRESHOLD = 260;
const LONG_LINE_THRESHOLD = 4;

function stripMarkdownNoise(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^\s*[-*•]\s+/, '')
    .replace(/^\s*\d+\.\s+/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function firstSentence(text: string, max: number): string {
  const cleaned = stripMarkdownNoise(text);
  if (!cleaned) return '';
  const match = cleaned.match(/^(.{12,}?[。！？.!?])(?:\s|$)/);
  const candidate = match ? match[1] : cleaned;
  return truncateText(candidate, max);
}

function isHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  return /^#{1,6}\s+\S/.test(trimmed) || /^\*\*[^*]{3,80}\*\*[:：]?$/.test(trimmed);
}

function stripCodeFences(raw: string): string {
  return raw.replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/g, ' ');
}

/**
 * Distill long raw model CoT into a concise, scannable Muse/Claude-style summary
 * for human reading, while keeping short reasoning untouched.
 */
export function summarizeThinkingForHuman(rawText: string): HumanThinkingSummary {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { isLong: false, headline: '', points: [], liveFocus: '' };
  }

  const nonEmptyLines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const isLong = trimmed.length > LONG_CHAR_THRESHOLD || nonEmptyLines.length > LONG_LINE_THRESHOLD;

  const withoutCode = stripCodeFences(trimmed);
  const paragraphs = withoutCode
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);

  const headings = nonEmptyLines
    .filter(isHeadingLine)
    .map((line) => truncateText(stripMarkdownNoise(line).replace(/[:：]+$/, ''), 96))
    .filter(Boolean);

  const headline = headings[0] || firstSentence(paragraphs[0] ?? nonEmptyLines[0] ?? trimmed, 96);

  const points: string[] = [];
  const seen = new Set<string>([headline.toLowerCase()]);
  const candidates = headings.length >= 2
    ? headings.slice(1)
    : paragraphs.slice(1).map((p) => firstSentence(p, 110));

  for (const candidate of candidates) {
    const normalized = candidate.trim();
    if (!normalized || normalized.length < 6) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    points.push(normalized);
    if (points.length >= 3) break;
  }

  const lastMeaningful = [...nonEmptyLines]
    .reverse()
    .map(stripMarkdownNoise)
    .find((line) => line.length >= 6 && !/^[{[\]}",:]+$/.test(line));
  const liveFocus = truncateText(lastMeaningful || headline, 120);

  return { isLong, headline, points, liveFocus };
}

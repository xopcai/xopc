import { mathRanges } from '@xopcai/markdown-math/remark';
import { parseMarkdownIntoBlocks } from 'streamdown';

const MARKDOWN_IMAGE_LINE_RE = /^(?:\s*(?:!\[(?:[^\]\\]|\\.)*\]\((?:[^)\\]|\\.)+\)|\[!\[(?:[^\]\\]|\\.)*\]\((?:[^)\\]|\\.)+\)\]\((?:[^)\\]|\\.)+\))(?:<br\s*\/?>)?)+$/i;

function isPureImageBlock(block: string): boolean {
  const lines = block
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every((line) => MARKDOWN_IMAGE_LINE_RE.test(line));
}

function mergeConsecutiveImageBlocks(blocks: string[]): string[] {
  if (blocks.length < 2) return blocks;
  const merged: string[] = [];
  for (const block of blocks) {
    if (merged.length > 0 && isPureImageBlock(block) && isPureImageBlock(merged[merged.length - 1])) {
      merged[merged.length - 1] += block;
    } else {
      merged.push(block);
    }
  }
  return merged;
}

export function parseChatMarkdownBlocks(markdown: string): string[] {
  if (/^\s{0,3}\[[^\]]+\]:|\[[^\]]+\]\[[^\]]*\]|\[\^/m.test(markdown)) return [markdown];
  const blocks = parseMarkdownIntoBlocks(markdown);
  const ranges = mathRanges(markdown);
  if (!ranges.length) return mergeConsecutiveImageBlocks(blocks);
  if (blocks.join('') !== markdown) return [markdown];
  const merged: string[] = [];
  let end = 0; let pending = '';
  for (const block of blocks) {
    pending += block; end += block.length;
    if (!ranges.some(range => range.start < end && range.end > end)) {
      merged.push(pending); pending = '';
    }
  }
  if (pending) merged.push(pending);
  return mergeConsecutiveImageBlocks(merged);
}

/** Reparse only the last two unstable blocks when the source is appended. */
export function createChatBlockParser(): (markdown: string) => string[] {
  let previous = ''; let blocks: string[] = [];
  return markdown => {
    if (markdown === previous) return blocks;
    const head = markdown.startsWith(previous) && !/\[\^|\]\[/m.test(markdown) ? blocks.slice(0, -2) : [];
    const offset = head.reduce((sum, block) => sum + block.length, 0);
    let tail = parseChatMarkdownBlocks(markdown.slice(offset));
    // Substrings held by memoized blocks can otherwise pin a different full
    // response snapshot for each paragraph as the stream grows.
    if (markdown.length >= 16_384 && tail.length > 1 && typeof structuredClone === 'function') {
      tail = structuredClone(tail);
    }
    blocks = [...head, ...tail];
    previous = markdown;
    return blocks;
  };
}

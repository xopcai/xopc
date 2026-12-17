/**
 * Output leak sanitizer for internal runtime/turn context blocks.
 *
 * Prevents model-echoed internal context tags (`<turn_context>`, `<runtime_context>`,
 * `<source_contexts>`, `<user-context>`, etc.) from ever leaking to client UIs,
 * streaming deltas, persisted client history, or external channels.
 */

export const INTERNAL_CONTEXT_TAG_NAMES = [
  'turn_context',
  'runtime_context',
  'source_contexts',
  'source_context',
  'source_device',
  'source_context_ref',
  'user-context',
  'user-profile',
  'active-focuses',
  'collaboration-contract',
  'xopc_task_execution',
  'automation_trigger_context',
  'automation_handoff',
] as const;

const INTERNAL_TAG_SET = new Set<string>(INTERNAL_CONTEXT_TAG_NAMES);

const SELF_CLOSING_ONLY_TAGS = new Set<string>([
  'source_device',
  'source_context_ref',
]);

const TAG_NAME_CHAR_RE = /^[a-z0-9_-]$/i;

function isInternalTagPrefix(prefix: string): boolean {
  const lower = prefix.toLowerCase();
  for (const name of INTERNAL_CONTEXT_TAG_NAMES) {
    if (name.startsWith(lower)) return true;
  }
  return false;
}

function isInternalTagName(name: string): boolean {
  return INTERNAL_TAG_SET.has(name.toLowerCase());
}

type ParsedTag =
  | { kind: 'incomplete' }
  | { kind: 'not_internal' }
  | { kind: 'opening'; name: string; endIndex: number; selfClosing: boolean }
  | { kind: 'closing'; name: string; endIndex: number };

/**
 * Inspect text starting at `ltIndex` (where `text[ltIndex] === '<'`).
 * Returns whether it is a complete internal tag, an incomplete potential internal tag,
 * or definitely not an internal tag.
 */
function inspectTagAt(text: string, ltIndex: number): ParsedTag {
  const len = text.length;
  let pos = ltIndex + 1;

  while (pos < len && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
  if (pos >= len) return { kind: 'incomplete' };

  let isClosing = false;
  if (text[pos] === '/') {
    isClosing = true;
    pos += 1;
    while (pos < len && (text[pos] === ' ' || text[pos] === '\t')) pos += 1;
    if (pos >= len) return { kind: 'incomplete' };
  }

  const nameStart = pos;
  while (pos < len && TAG_NAME_CHAR_RE.test(text[pos]!)) pos += 1;
  const name = text.slice(nameStart, pos);

  if (pos >= len) {
    if (!name) return { kind: 'incomplete' };
    return isInternalTagPrefix(name) ? { kind: 'incomplete' } : { kind: 'not_internal' };
  }

  if (!name || !isInternalTagName(name)) {
    return { kind: 'not_internal' };
  }

  const nextChar = text[pos]!;
  if (nextChar !== '>' && nextChar !== '/' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\r' && nextChar !== '\n') {
    return { kind: 'not_internal' };
  }

  // Scan until closing `>` (bounded so malformed tags cannot buffer unboundedly).
  const maxTagEnd = Math.min(len, ltIndex + 512);
  let quote: string | null = null;
  let cursor = pos;
  while (cursor < maxTagEnd) {
    const ch = text[cursor]!;
    if (quote) {
      if (ch === quote) quote = null;
      cursor += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cursor += 1;
      continue;
    }
    if (ch === '>') {
      const inner = text.slice(pos, cursor).trimEnd();
      const selfClosing = !isClosing && (inner.endsWith('/') || SELF_CLOSING_ONLY_TAGS.has(name.toLowerCase()));
      if (isClosing) {
        return { kind: 'closing', name: name.toLowerCase(), endIndex: cursor + 1 };
      }
      return { kind: 'opening', name: name.toLowerCase(), endIndex: cursor + 1, selfClosing };
    }
    if (ch === '<') {
      // Another `<` before `>` means this wasn't a valid tag.
      return { kind: 'not_internal' };
    }
    cursor += 1;
  }

  // If we hit our safety bound without `>`, treat as not an internal tag.
  if (len >= ltIndex + 512) {
    return { kind: 'not_internal' };
  }
  return { kind: 'incomplete' };
}

/**
 * Streaming, append-only filter that strips internal runtime/turn context blocks
 * anywhere in assistant output while keeping normal text latency near zero.
 *
 * Literal inline-code references such as `` `<turn_context>` `` (immediately
 * surrounded by single backticks) are preserved so coding discussions remain intact.
 */
export class InternalContextOutputFilter {
  private buffer = '';
  private suppressedTag: string | null = null;
  private suppressedDepth = 0;
  private swallowTrailingNewline = false;
  private removedAny = false;
  private lastEmittedChar = '';

  get hasRemoved(): boolean {
    return this.removedAny;
  }

  append(chunk: string, complete = false): string {
    if (chunk) {
      this.buffer += chunk;
    }
    if (!this.buffer) return '';

    let output = '';

    while (this.buffer.length > 0) {
      if (this.swallowTrailingNewline) {
        if (this.buffer[0] === '\r') {
          if (this.buffer.length === 1 && !complete) break;
          this.buffer = this.buffer[1] === '\n' ? this.buffer.slice(2) : this.buffer.slice(1);
          this.swallowTrailingNewline = false;
          continue;
        }
        if (this.buffer[0] === '\n') {
          this.buffer = this.buffer.slice(1);
          this.swallowTrailingNewline = false;
          continue;
        }
        this.swallowTrailingNewline = false;
      }

      if (this.suppressedTag) {
        const ltIndex = this.buffer.indexOf('<');
        if (ltIndex === -1) {
          this.buffer = '';
          break;
        }
        if (ltIndex > 0) {
          this.buffer = this.buffer.slice(ltIndex);
        }
        const parsed = inspectTagAt(this.buffer, 0);
        if (parsed.kind === 'incomplete') {
          if (complete) {
            this.buffer = '';
          }
          break;
        }
        if (parsed.kind === 'opening' && !parsed.selfClosing && parsed.name === this.suppressedTag) {
          this.suppressedDepth += 1;
          this.buffer = this.buffer.slice(parsed.endIndex);
          continue;
        }
        if (parsed.kind === 'closing' && parsed.name === this.suppressedTag) {
          this.suppressedDepth -= 1;
          this.buffer = this.buffer.slice(parsed.endIndex);
          if (this.suppressedDepth <= 0) {
            this.suppressedTag = null;
            this.suppressedDepth = 0;
            this.swallowTrailingNewline = true;
          }
          continue;
        }
        // Skip this `<` and continue scanning inside the suppressed block.
        this.buffer = this.buffer.slice(1);
        continue;
      }

      const ltIndex = this.buffer.indexOf('<');
      if (ltIndex === -1) {
        output += this.buffer;
        this.lastEmittedChar = this.buffer[this.buffer.length - 1] ?? this.lastEmittedChar;
        this.buffer = '';
        break;
      }

      if (ltIndex > 0) {
        const prefix = this.buffer.slice(0, ltIndex);
        output += prefix;
        this.lastEmittedChar = prefix[prefix.length - 1] ?? this.lastEmittedChar;
        this.buffer = this.buffer.slice(ltIndex);
      }

      const parsed = inspectTagAt(this.buffer, 0);
      if (parsed.kind === 'incomplete') {
        if (complete) {
          // Discard incomplete internal-tag prefix at EOF if it looks like `<turn_...`,
          // otherwise emit literal `<` text (like `x < 5`).
          const afterLt = this.buffer.slice(1).trimStart();
          const maybeTag = afterLt.startsWith('/') ? afterLt.slice(1).trimStart() : afterLt;
          if (maybeTag.length >= 4 && isInternalTagPrefix(maybeTag)) {
            this.removedAny = true;
            this.buffer = '';
          } else {
            output += this.buffer;
            this.lastEmittedChar = this.buffer[this.buffer.length - 1] ?? this.lastEmittedChar;
            this.buffer = '';
          }
        }
        break;
      }

      if (parsed.kind === 'not_internal') {
        output += '<';
        this.lastEmittedChar = '<';
        this.buffer = this.buffer.slice(1);
        continue;
      }

      // Preserve inline backtick code mentions like `` `<turn_context>` ``.
      if (this.lastEmittedChar === '`') {
        if (parsed.endIndex >= this.buffer.length && !complete) {
          // Wait one more char to see if a closing backtick immediately follows.
          break;
        }
        if (this.buffer[parsed.endIndex] === '`') {
          const literal = this.buffer.slice(0, parsed.endIndex);
          output += literal;
          this.lastEmittedChar = literal[literal.length - 1] ?? this.lastEmittedChar;
          this.buffer = this.buffer.slice(parsed.endIndex);
          continue;
        }
      }

      this.removedAny = true;
      if (parsed.kind === 'opening' && !parsed.selfClosing) {
        this.suppressedTag = parsed.name;
        this.suppressedDepth = 1;
        this.buffer = this.buffer.slice(parsed.endIndex);
      } else {
        // Self-closing or stray closing internal tag: strip it.
        this.buffer = this.buffer.slice(parsed.endIndex).replace(/^[ \t]*\r?\n/, '');
      }
    }

    return output;
  }
}

/**
 * Strip leaked internal context blocks (`<turn_context>`, `<runtime_context>`,
 * `<source_contexts>`, `<user-context>`, etc.) from a complete assistant text.
 * Returns the original string untouched when no internal context tags are present.
 */
export function sanitizeAssistantOutput(text: string): string {
  if (!text || !text.includes('<')) return text;
  const filter = new InternalContextOutputFilter();
  const cleaned = filter.append(text, true);
  if (!filter.hasRemoved) return text;
  return cleaned
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

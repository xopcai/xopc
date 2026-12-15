import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { createHash } from 'node:crypto';

import { CONTEXT_LIMIT_TRUNCATION_NOTICE } from '../embedded/tool-result-context-guard.js';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

const readProjectionDetails = Symbol('readProjectionDetails');

/** Preserve host-only completeness evidence across provider hygiene without putting it on the wire. */
export function retainReadProjectionDetails<T extends { role: string }>(source: readonly T[]): T[] {
  return source.map(message => {
    const receipt = record(message);
    return message.role === 'toolResult' && (receipt.toolName === 'read_file' || receipt.toolName === 'web_fetch')
      ? { ...message, [readProjectionDetails]: receipt.details } : message;
  });
}

/** Run after ID hygiene and budget pruning, retaining each execution receipt and its surviving body. */
export function projectRepeatedReadResults<T extends { role: string; content?: unknown }>(source: readonly T[], preservePrefix = false): T[] {
  const calls = new Map<string, { name: string; arguments: unknown; index: number }>();
  for (let index = source.length - 1; index >= 0; index--) {
    const message = source[index];
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const value of message.content) {
      const block = record(value);
      if (block.type === 'toolCall' && typeof block.id === 'string'
        && (block.name === 'read_file' || block.name === 'web_fetch') && block.arguments && typeof block.arguments === 'object') {
        calls.set(block.id, { name: block.name, arguments: block.arguments, index });
      }
    }
  }
  const retained = new Map<string, string>();
  const result = [...source];
  // Choose the first surviving full body for a cacheable prefix. A new receipt
  // then references it without changing any previously sent result or reference.
  for (let offset = 0; offset < source.length; offset++) {
    const index = preservePrefix ? offset : source.length - 1 - offset;
    const message = source[index];
    const receipt = record(message);
    if (message.role !== 'toolResult' || receipt.isError || typeof receipt.toolCallId !== 'string'
      || !Array.isArray(message.content) || message.content.length === 0) continue;
    const call = calls.get(receipt.toolCallId);
    const details = record(receipt.details ?? (message as T & { [readProjectionDetails]?: unknown })[readProjectionDetails]);
    if (!call || call.index >= index || call.name !== receipt.toolName || details.error || details.code
      || (details.status !== undefined && !['ok', 'success', 'completed', 'passed'].includes(String(details.status)))) continue;
    const complete = call.name === 'read_file'
      ? details.truncated === false && typeof details.path === 'string' && typeof details.offset === 'number'
      : details.complete === true && details.truncated === false && typeof details.url === 'string';
    if (!complete || message.content.some(value => record(value).type !== 'text' || typeof record(value).text !== 'string')) continue;
    if (message.content.some(value => (record(value).text as string).includes(CONTEXT_LIMIT_TRUNCATION_NOTICE))) continue;
    const textLength = message.content.reduce((size, value) => size + (record(value).text as string).length, 0);
    if (textLength <= 1024) continue;
    const key = createHash('sha256').update(JSON.stringify([call.name, call.arguments, details, message.content])).digest('hex');
    const anchor = retained.get(key);
    if (!anchor) { retained.set(key, receipt.toolCallId); continue; }
    const text = `[${preservePrefix ? 'This' : 'Earlier'} successful ${call.name} response duplicates retained tool result ${JSON.stringify(anchor)} (same request and response). Use that full body. This receipt records its own execution; the reference is not a new read or verification.]`;
    if (text.length + 256 < textLength) result[index] = { ...message, content: [{ type: 'text', text }] };
  }
  return result.map(message => {
    if (!(readProjectionDetails in message)) return message;
    const { [readProjectionDetails]: _details, ...clean } = message as T & { [readProjectionDetails]?: unknown };
    return clean as T;
  });
}

type BrowserAnchor = { body: string; id: string; revision: number };

// Ignore only the host revision in the header and final action hint. Never
// normalize a page-supplied line, a preview of controls or a DOM query.
function withoutHostRevision(body: string, revision: string): string {
  const header = body.replace(/\nRevision: \d+\n/, '\n');
  const end = header.lastIndexOf('\n</untrusted_page_observation>\nNext action hint: ');
  if (end < 0) return header;
  const footer = header.slice(end);
  if (!/^\n<\/untrusted_page_observation>\nNext action hint: [^\n]+\nSecurity note: [^\n]+$/.test(footer)) return header;
  return header.slice(0, end) + footer.replace('revision=' + revision + ' ', 'revision= ')
    .replace('revision=' + revision + '.\nSecurity note:', 'revision=.\nSecurity note:');
}

// Run after pruning so a reference can never outlive the full response it points to.
// Only compare actual read results. Neither tool execution nor the stored receipt changes.
export function projectUnchangedBrowserReads(messages: AgentMessage[], preservePrefix = false): AgentMessage[] {
  let previous: BrowserAnchor | undefined;
  let previousDom: BrowserAnchor | undefined;
  let projected = messages;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') previous = previousDom = undefined;
    if (message.role !== 'toolResult') continue;
    const part = message.content[0];
    if (message.toolName !== 'browser_use' || message.isError || !message.toolCallId
      || message.content.length !== 1 || part?.type !== 'text') {
      previous = previousDom = undefined;
      continue;
    }
    const body = part.text.replace(/^Browser: [^\n]+\n/, '');
    const header = /^Session: [^\n]+\nTab: [^\n]+\nRevision: (\d+)\n(?:(Extracted|DomQuery): |<untrusted_page_observation>\n)/.exec(body);
    const dom = header !== null && header[2] === undefined;
    if (!header || !body.includes('\n</untrusted_page_observation>') || body.includes(CONTEXT_LIMIT_TRUNCATION_NOTICE)
      || body.includes('... (showing ') || body.includes('... (partial first row')
      || (dom && (!preservePrefix || !body.includes('\nInteractive elements:')
        || !/\nSecurity note: [^\n]+$/.test(body)))) {
      previous = previousDom = undefined;
      continue;
    }
    const revision = Number(header[1]);
    const comparable = preservePrefix && (dom || (header[2] === 'Extracted' && !body.includes('\nCurrent controls (preview):')))
      ? withoutHostRevision(body, header[1]!) : body;
    const anchor = dom ? previousDom : previous;
    if (dom) previous = undefined;
    if (anchor?.body !== comparable || part.text !== body || revision < anchor.revision) {
      const entry = { body: comparable, id: message.toolCallId, revision };
      if (dom) previousDom = entry;
      else previous = entry;
      continue;
    }
    const id = JSON.stringify(anchor.id);
    const text = dom
      ? `Revision: ${revision}\nPage text and controls match ${id}. Use its refs with this revision. This alone does not verify a write.`
      : `Revision: ${revision}\nUnchanged ${header[2]} result. Same evidence as ${id}. Use that result or change the query if information is missing.`;
    if (text.length >= body.length) continue;
    if (projected === messages) projected = [...messages];
    projected[index] = { ...message, content: [{ type: 'text', text }] };
  }
  return projected;
}

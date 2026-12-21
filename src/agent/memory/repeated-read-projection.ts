import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { CONTEXT_LIMIT_TRUNCATION_NOTICE } from '../embedded/tool-result-context-guard.js';

type BrowserAnchor = { body: string; id: string; revision: number };
type BrowserScriptAnchor = { body: string; id: string };

const MIN_BROWSER_SCRIPT_DEDUP_CHARS = 512;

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
  let previousScript: BrowserScriptAnchor | undefined;
  let projected = messages;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') previous = previousDom = previousScript = undefined;
    if (message.role !== 'toolResult') continue;
    const part = message.content[0];
    if (message.toolName === 'browser') {
      previous = previousDom = undefined;
      if (
        message.isError
        || !message.toolCallId
        || message.content.length !== 1
        || part?.type !== 'text'
        || !part.text.startsWith('[Browser')
        || part.text.length < MIN_BROWSER_SCRIPT_DEDUP_CHARS
        || part.text.includes(CONTEXT_LIMIT_TRUNCATION_NOTICE)
        || part.text.includes('[Earlier browser result folded')
      ) {
        previousScript = undefined;
        continue;
      }
      if (previousScript?.body !== part.text) {
        previousScript = { body: part.text, id: message.toolCallId };
        continue;
      }
      const header = part.text.split('\n', 1)[0]!;
      const text = `${header}\nUnchanged browser result matching ${JSON.stringify(previousScript.id)}. (This alone does not verify whether a write took effect.)`;
      if (text.length >= part.text.length) continue;
      if (projected === messages) projected = [...messages];
      projected[index] = { ...message, content: [{ type: 'text', text }] };
      continue;
    }
    previousScript = undefined;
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

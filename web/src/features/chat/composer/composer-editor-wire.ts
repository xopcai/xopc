/** Internal editor wire. Context-reference placeholders never reach transcripts or the model. */

import { contextRefWireToken, contextRefWireTokenRe } from '@xopcai/gateway-contract';

import {
  EMPTY_EXTERNAL_WIRE_TOKENS,
  externalWireTokenEowSuffixAtEnd,
  externalWireTokenPlainSuffixAtEnd,
  findLeadingExternalWireTokenRange,
  normalizeExternalWireTokens,
  tryExternalWireTokenAt,
  type ExternalWireToken,
} from '@/features/chat/palette/external-wire-tokens';
import {
  collectSlashCommandWireRanges,
  partStartsWithCompleteSlashCommand,
  slashCommandEowSuffixAtEnd,
  slashCommandPlainSuffixAtEnd,
  trySlashCommandTokenAt,
  wireEndsWithCompleteSlashCommandToken,
} from '@/features/chat/palette/slash-command-wire';
import {
  SKILL_ID_IN_WIRE,
  SKILL_WIRE_TRAILING_EOW_WS_RE,
  SKILL_WIRE_TRAILING_PLAIN_RE,
  skillWireTokenRe,
} from '@/features/chat/palette/skill-wire-pattern';

import { CHAT_COMPOSER_CAPABILITIES, type ComposerCapabilities } from './composer-capabilities';

const editorCapabilities = new WeakMap<HTMLElement, Readonly<ComposerCapabilities>>();
const editorExternalTokens = new WeakMap<HTMLElement, readonly ExternalWireToken[]>();

export function setComposerExternalTokens(
  root: HTMLElement,
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
): void {
  editorExternalTokens.set(root, normalizeExternalWireTokens(tokens));
}

const ZWSP = '\u200b';
const CARET_PROBE = '\u2060';
const COMPOSER_SENTINEL_BR_ATTR = 'data-composer-sentinel';

export function isComposerSentinelBr(node: Node | null | undefined): node is HTMLBRElement {
  return (
    node != null &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).tagName === 'BR' &&
    (node as HTMLElement).hasAttribute(COMPOSER_SENTINEL_BR_ATTR)
  );
}

export function createComposerSentinelBr(): HTMLBRElement {
  const br = document.createElement('br');
  br.setAttribute(COMPOSER_SENTINEL_BR_ATTR, 'true');
  return br;
}

/**
 * Strips a lone browser-inserted `<br>` (and empty text nodes) left behind after
 * deleting the last character or cancelling IME composition, returning true if cleared.
 */
export function stripLoneBrowserEmptyBr(root: HTMLElement): boolean {
  if (
    root.children.length === 1 &&
    root.firstElementChild?.tagName === 'BR' &&
    !isComposerSentinelBr(root.firstElementChild) &&
    Array.from(root.childNodes).every(
      (node) => node === root.firstElementChild || (node.nodeType === Node.TEXT_NODE && !node.textContent),
    )
  ) {
    root.replaceChildren();
    return true;
  }
  return false;
}

const SKILL_HEAD_RE = new RegExp(`^\\/skill:(${SKILL_ID_IN_WIRE})`);

function isSkillPill(el: HTMLElement): boolean {
  return Boolean(el.dataset.skill);
}

function isExternalSkillPill(el: HTMLElement): boolean {
  return Boolean(el.dataset.externalSkill);
}

function isContextRefPill(el: HTMLElement): boolean {
  return Boolean(el.dataset.contextRefId);
}

function isSlashCommandPill(el: HTMLElement): boolean {
  return el.dataset.slashCommand != null && el.dataset.slashCommand !== '';
}

export interface ComposerContextRefPresentation {
  title: string;
  kind: 'result' | 'note' | 'task' | 'file' | 'session' | 'browser_tab';
  fileKind?: 'file' | 'directory';
}

export type ComposerContextRefResolver = (refId: string) => ComposerContextRefPresentation | undefined;
const contextRefResolvers = new WeakMap<HTMLElement, ComposerContextRefResolver>();

function wireTextEndsWithContextRefToken(text: string): boolean {
  const re = contextRefWireTokenRe();
  let match: RegExpExecArray | null;
  let end = -1;
  while ((match = re.exec(text)) !== null) end = match.index + match[0].length;
  return end === text.length;
}

interface SerializedWirePart {
  text: string;
  isPill: boolean;
}

/**
 * ZWSP between pill and following text is stripped per-node; without a separator, wire becomes
 * an internal token and adjacent text could merge. Insert a space when gluing a token to
 * adjacent non-whitespace (pill → text, text → pill, pill → pill).
 */
function joinComposerWireParts(parts: SerializedWirePart[]): string {
  let out = '';
  let prevWasPill = false;
  for (const { text: part, isPill } of parts) {
    if (!part) continue;
    if (out.length > 0) {
      const last = out[out.length - 1];
      const first = part[0];
      if (!/\s/.test(last) && !/\s/.test(first)) {
        const endsWithWire =
          prevWasPill ||
          wireTextEndsWithContextRefToken(out) ||
          /\/skill:\S+$/.test(out) ||
          wireEndsWithCompleteSlashCommandToken(out);
        const startsWithWire =
          isPill ||
          part.startsWith('@xopc-ref:') ||
          part.startsWith('/skill:') ||
          partStartsWithCompleteSlashCommand(part);
        if (endsWithWire || startsWithWire) {
          out += ' ';
        }
      }
    }
    out += part;
    prevWasPill = isPill;
  }
  return out;
}

export function isComposerBlockLike(node: Node | null | undefined): boolean {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
  const tag = (node as HTMLElement).tagName;
  return tag === 'DIV' || tag === 'P' || tag === 'PRE' || tag === 'BLOCKQUOTE';
}

function serializeWalk(node: Node, out: SerializedWirePart[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    out.push({ text: (node.textContent ?? '').replaceAll(ZWSP, ''), isPill: false });
  } else if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement;
    if (isSkillPill(el)) {
      const name = el.dataset.skill ?? '';
      if (name) out.push({ text: `/skill:${name}`, isPill: true });
    } else if (isExternalSkillPill(el)) {
      const name = el.dataset.externalSkill ?? '';
      if (name) out.push({ text: `/${name}`, isPill: true });
    } else if (isContextRefPill(el)) {
      const refId = el.dataset.contextRefId ?? '';
      if (refId) out.push({ text: contextRefWireToken(refId), isPill: true });
    } else if (isSlashCommandPill(el)) {
      const k = el.dataset.slashCommand ?? '';
      if (k) out.push({ text: `/${k}`, isPill: true });
    } else if (el.tagName === 'BR') {
      if (!isComposerSentinelBr(el)) {
        out.push({ text: '\n', isPill: false });
      }
    } else {
      serializeElementChildren(el, out);
    }
  }
}

function serializeElementChildren(parent: HTMLElement, out: SerializedWirePart[]): void {
  const children = Array.from(parent.childNodes).filter((node) => !isComposerSentinelBr(node));
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const next = children[i + 1];
    serializeWalk(child, out);
    if (next == null) continue;
    // Block siblings and inline→block transitions represent visual line breaks in
    // contenteditable (browsers often nest <div> lines instead of inserting <br>).
    if (isComposerBlockLike(child) || isComposerBlockLike(next)) {
      out.push({ text: '\n', isPill: false });
    }
  }
}

function serializeRootChildren(root: HTMLElement, out: SerializedWirePart[]): void {
  serializeElementChildren(root, out);
}

export function serializeEditorToWire(root: HTMLElement): string {
  const parts: SerializedWirePart[] = [];
  serializeRootChildren(root, parts);
  return joinComposerWireParts(parts).replaceAll(CARET_PROBE, '');
}

function placeCaretAtStartOfComposer(root: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  const first = root.firstChild;
  if (!first) {
    range.setStart(root, 0);
    range.collapse(true);
  } else if (first.nodeType === Node.TEXT_NODE) {
    range.setStart(first, 0);
    range.collapse(true);
  } else {
    range.setStart(root, 0);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export function normalizeOrphanComposerDom(root: HTMLElement): string {
  const wire = serializeEditorToWire(root);
  if (
    wire.length > 0 ||
    root.childNodes.length === 0 ||
    (root.childNodes.length === 1 && isComposerSentinelBr(root.firstChild))
  ) {
    return wire;
  }
  applyWireToEditor(root, '');
  placeCaretAtStartOfComposer(root);
  return '';
}

export function listSkillNamesInWire(wire: string): Set<string> {
  const out = new Set<string>();
  const re = skillWireTokenRe();
  let m: RegExpExecArray | null;
  while ((m = re.exec(wire)) !== null) {
    const name = m[1];
    if (name) out.add(name);
  }
  return out;
}

export function getWireCaretOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return serializeEditorToWire(root).length;

  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return serializeEditorToWire(root).length;

  // Clone the prefix instead of inserting a probe into the live selection.
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  const container = document.createElement('div');
  container.appendChild(prefix.cloneContents());
  return serializeEditorToWire(container).length;
}

export type SkillLabelResolver = (name: string) => string;
const skillLabelResolvers = new WeakMap<HTMLElement, SkillLabelResolver>();

export function updateComposerSkillLabels(root: HTMLElement, resolve: SkillLabelResolver): void {
  skillLabelResolvers.set(root, resolve);
  for (const pill of root.querySelectorAll<HTMLElement>('[data-skill]')) {
    const label = `/${resolve(pill.dataset.skill ?? '')}`;
    if (pill.textContent !== label) pill.textContent = label;
    pill.title = `/${pill.dataset.skill}`;
  }
}

function setContextRefPillPresentation(
  pill: HTMLElement,
  presentation: ComposerContextRefPresentation | undefined,
): void {
  const labelText = presentation ? `@${presentation.title}` : '@reference';
  let label = pill.querySelector<HTMLElement>('.chat-context-ref-pill-label');
  if (!label) {
    label = document.createElement('span');
    label.className = 'chat-context-ref-pill-label';
    pill.replaceChildren(label);
  }
  if (label.textContent !== labelText) {
    label.textContent = labelText;
  }
  pill.title = presentation?.title ?? '';
  pill.dataset.refKind = presentation?.kind ?? '';
  pill.dataset.fileKind = presentation?.fileKind ?? '';
}

export function updateComposerContextRefLabels(root: HTMLElement, resolve: ComposerContextRefResolver): void {
  contextRefResolvers.set(root, resolve);
  for (const pill of root.querySelectorAll<HTMLElement>('[data-context-ref-id]')) {
    setContextRefPillPresentation(pill, resolve(pill.dataset.contextRefId ?? ''));
  }
}

function appendSkillPill(root: HTMLElement, name: string): void {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.skill = name;
  span.className = 'chat-skill-pill';
  span.textContent = `/${skillLabelResolvers.get(root)?.(name) ?? name}`;
  span.title = `/${name}`;
  root.appendChild(span);
  root.appendChild(document.createTextNode(ZWSP));
}

function appendExternalSkillPill(root: HTMLElement, name: string): void {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.externalSkill = name;
  span.className = 'chat-skill-pill';
  span.textContent = `/${name}`;
  span.title = `/${name}`;
  root.appendChild(span);
  root.appendChild(document.createTextNode(ZWSP));
}

function appendContextRefPill(root: HTMLElement, refId: string): void {
  const presentation = contextRefResolvers.get(root)?.(refId);
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.contextRefId = refId;
  span.className = 'chat-context-ref-pill';
  setContextRefPillPresentation(span, presentation);
  root.appendChild(span);
  root.appendChild(document.createTextNode(ZWSP));
}

function appendSlashCommandPill(root: HTMLElement, matchedKey: string): void {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.slashCommand = matchedKey;
  span.className = 'chat-command-pill';
  span.textContent = `/${matchedKey}`;
  root.appendChild(span);
  root.appendChild(document.createTextNode(ZWSP));
}

function collectWireTokenRanges(
  wire: string,
  capabilities = CHAT_COMPOSER_CAPABILITIES,
  externalTokens: ReadonlyArray<ExternalWireToken> = EMPTY_EXTERNAL_WIRE_TOKENS,
): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const pushAll = (re: RegExp) => {
    let m: RegExpExecArray | null;
    const r = new RegExp(re.source, re.flags);
    while ((m = r.exec(wire)) !== null) {
      ranges.push({ start: m.index, end: m.index + m[0].length });
    }
  };
  if (capabilities.skills) pushAll(skillWireTokenRe());
  pushAll(contextRefWireTokenRe());
  const externalHit = findLeadingExternalWireTokenRange(wire, externalTokens, {
    allowSkill: capabilities.skills,
    allowCommand: capabilities.commands,
  });
  if (externalHit) {
    ranges.push({ start: externalHit.start, end: externalHit.end });
  }
  for (const r of capabilities.commands ? collectSlashCommandWireRanges(wire) : []) {
    if (externalHit && r.start === externalHit.start && r.end === externalHit.end) continue;
    ranges.push(r);
  }
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

export function removeSkillTokenAtOrBeforeCaret(
  wire: string,
  caret: number,
  capabilities = CHAT_COMPOSER_CAPABILITIES,
  externalTokens: ReadonlyArray<ExternalWireToken> = EMPTY_EXTERNAL_WIRE_TOKENS,
): { wire: string; caret: number } | null {
  for (const { start, end } of collectWireTokenRanges(wire, capabilities, externalTokens)) {
    if (caret > start && caret <= end) {
      return { wire: wire.slice(0, start) + wire.slice(end), caret: start };
    }
  }
  return null;
}

export function removeTrailingSkillTokenBeforeCaret(
  wire: string,
  caret: number,
  capabilities = CHAT_COMPOSER_CAPABILITIES,
  externalTokens: ReadonlyArray<ExternalWireToken> = EMPTY_EXTERNAL_WIRE_TOKENS,
): { wire: string; caret: number } | null {
  if (caret <= 0) {
    return null;
  }
  const head = wire.slice(0, caret);

  const tryPlain = (re: RegExp) => {
    const m = head.match(re);
    if (m?.[1]) {
      const tok = m[1];
      const start = head.length - tok.length;
      return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
    }
    return null;
  };

  const plainMatchers = capabilities.skills ? [SKILL_WIRE_TRAILING_PLAIN_RE] : [];
  for (const re of plainMatchers) {
    const hit = tryPlain(re);
    if (hit) return hit;
  }

  const extPlain = externalWireTokenPlainSuffixAtEnd(head, externalTokens, {
    allowSkill: capabilities.skills,
    allowCommand: capabilities.commands,
  });
  if (extPlain) {
    const start = extPlain.tokenStart;
    return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
  }

  const cmdPlain = capabilities.commands ? slashCommandPlainSuffixAtEnd(head) : null;
  if (cmdPlain) {
    const start = cmdPlain.tokenStart;
    return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
  }

  if (caret === wire.length) {
    const eowMatchers = capabilities.skills ? [SKILL_WIRE_TRAILING_EOW_WS_RE] : [];
    for (const re of eowMatchers) {
      const m = head.match(re);
      if (m?.[1]) {
        const full = m[0];
        const start = head.length - full.length;
        return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
      }
    }
    const extEow = externalWireTokenEowSuffixAtEnd(head, externalTokens, {
      allowSkill: capabilities.skills,
      allowCommand: capabilities.commands,
    });
    if (extEow) {
      const start = extEow.tokenStart;
      return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
    }
    const cmdEow = capabilities.commands ? slashCommandEowSuffixAtEnd(head) : null;
    if (cmdEow) {
      const start = cmdEow.tokenStart;
      return { wire: wire.slice(0, start) + wire.slice(caret), caret: start };
    }
  }

  return null;
}

export function handleComposerBackspace(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
    return false;
  }

  const range = sel.getRangeAt(0);
  const wire = serializeEditorToWire(root);
  let caret = getWireCaretOffset(root);

  if (
    caret === 0 &&
    wire.length > 0 &&
    range.startContainer === root &&
    range.startOffset === root.childNodes.length
  ) {
    caret = wire.length;
  }

  const capabilities = editorCapabilities.get(root) ?? CHAT_COMPOSER_CAPABILITIES;
  const externalTokens = editorExternalTokens.get(root) ?? EMPTY_EXTERNAL_WIRE_TOKENS;
  let cut = removeSkillTokenAtOrBeforeCaret(wire, caret, capabilities, externalTokens);
  if (!cut) {
    cut = removeTrailingSkillTokenBeforeCaret(wire, caret, capabilities, externalTokens);
  }
  if (!cut) {
    return false;
  }
  applyWireToEditor(root, cut.wire, cut.caret);
  root.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return true;
}

function wireTokenMayStartAt(
  w: string,
  j: number,
  capabilities: Readonly<ComposerCapabilities>,
  externalTokens: ReadonlyArray<ExternalWireToken>,
): boolean {
  const tail = w.slice(j);
  if (capabilities.skills && SKILL_HEAD_RE.test(tail)) return true;
  const refRe = contextRefWireTokenRe();
  if (refRe.exec(tail)?.index === 0) return true;
  if (
    tryExternalWireTokenAt(w, j, externalTokens, {
      allowSkill: capabilities.skills,
      allowCommand: capabilities.commands,
      ignoreChar: CARET_PROBE,
    }) != null
  ) {
    return true;
  }
  return capabilities.commands && trySlashCommandTokenAt(w, j) != null;
}

function consumeNextToken(root: HTMLElement, w: string, i: number): number {
  const capabilities = editorCapabilities.get(root) ?? CHAT_COMPOSER_CAPABILITIES;
  const externalTokens = editorExternalTokens.get(root) ?? EMPTY_EXTERNAL_WIRE_TOKENS;
  const rest = w.slice(i);
  type Cand = { len: number; priority: number; apply: () => void };
  const cands: Cand[] = [];

  const skillM = rest.match(SKILL_HEAD_RE);
  if (capabilities.skills && skillM?.[0]) {
    cands.push({
      len: skillM[0].length,
      priority: 3,
      apply: () => appendSkillPill(root, skillM[1] ?? ''),
    });
  }
  const refRe = contextRefWireTokenRe();
  const refM = refRe.exec(rest);
  if (refM?.index === 0 && refM[0]) {
    cands.push({
      len: refM[0].length,
      priority: 3,
      apply: () => appendContextRefPill(root, refM[1] ?? ''),
    });
  }
  const extHit = tryExternalWireTokenAt(w, i, externalTokens, {
    allowSkill: capabilities.skills,
    allowCommand: capabilities.commands,
    ignoreChar: CARET_PROBE,
  });
  if (extHit) {
    cands.push({
      len: extHit.len,
      priority: 2,
      apply: () => {
        if (extHit.kind === 'skill') appendExternalSkillPill(root, extHit.matchedName);
        else appendSlashCommandPill(root, extHit.matchedName);
      },
    });
  }
  const cmdHit = capabilities.commands ? trySlashCommandTokenAt(w, i) : null;
  if (cmdHit) {
    cands.push({
      len: cmdHit.len,
      priority: 1,
      apply: () => appendSlashCommandPill(root, cmdHit.matchedKey),
    });
  }

  if (cands.length === 0) {
    let j = i + 1;
    while (j < w.length) {
      if (wireTokenMayStartAt(w, j, capabilities, externalTokens)) break;
      j += 1;
    }
    const chunk = w.slice(i, j);
    if (chunk) root.appendChild(document.createTextNode(chunk));
    return j;
  }

  cands.sort((a, b) => (b.len !== a.len ? b.len - a.len : b.priority - a.priority));
  cands[0].apply();
  return i + cands[0].len;
}

export function applyWireToEditor(
  root: HTMLElement,
  wire: string,
  caretWireOffset?: number,
  capabilities?: Readonly<ComposerCapabilities>,
  externalTokens?: ReadonlyArray<ExternalWireToken>,
): void {
  if (capabilities) editorCapabilities.set(root, capabilities);
  if (externalTokens !== undefined) {
    editorExternalTokens.set(root, normalizeExternalWireTokens(externalTokens));
  }
  root.replaceChildren();

  if (wire.length === 0) {
    if (caretWireOffset !== undefined) {
      placeCaretAtStartOfComposer(root);
    }
    return;
  }

  let w = wire;
  if (caretWireOffset !== undefined) {
    const o = Math.max(0, Math.min(caretWireOffset, wire.length));
    w = wire.slice(0, o) + CARET_PROBE + wire.slice(o);
  }

  let i = 0;
  while (i < w.length) {
    i = consumeNextToken(root, w, i);
  }

  if (caretWireOffset === undefined) return;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const t = n.textContent ?? '';
    let idx = -1;
    for (let ci = 0; ci < t.length; ci++) {
      if (t[ci] === CARET_PROBE) {
        idx = ci;
        break;
      }
    }
    if (idx >= 0) {
      const tn = n as Text;
      tn.textContent = t.slice(0, idx) + t.slice(idx + CARET_PROBE.length);
      const sel = window.getSelection();
      const range = document.createRange();
      range.setStart(tn, idx);
      range.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(range);
      return;
    }
  }
}

/**
 * Selects a wire-offset range `[startOffset, endOffset]` in the composer editor
 * (used to highlight prefilled template slots so typing replaces them immediately).
 * Accounts for non-editable pill tokens and strips ZWSP sentinels so offsets stay exact.
 */
export function selectEditorTextRange(
  root: HTMLElement,
  startOffset: number,
  endOffset: number,
): boolean {
  const sel = window.getSelection();
  if (!sel) return false;
  const start = Math.max(0, Math.min(startOffset, endOffset));
  const end = Math.max(start, endOffset);

  let acc = 0;
  let startNode: Text | null = null;
  let startLocal = 0;
  let endNode: Text | null = null;
  let endLocal = 0;

  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const tn = node as Text;
      const raw = tn.textContent ?? '';
      let wireOffsetInNode = 0;
      for (let i = 0; i <= raw.length; i += 1) {
        const currentWire = acc + wireOffsetInNode;
        if (startNode === null && currentWire === start) {
          startNode = tn;
          startLocal = i;
        }
        if (endNode === null && currentWire === end) {
          endNode = tn;
          endLocal = i;
          return true;
        }
        if (i < raw.length && raw[i] !== ZWSP && raw[i] !== CARET_PROBE) {
          wireOffsetInNode += 1;
        }
      }
      acc += wireOffsetInNode;
      return false;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (isSkillPill(el) || isExternalSkillPill(el) || isContextRefPill(el) || isSlashCommandPill(el)) {
        const parts: SerializedWirePart[] = [];
        serializeWalk(el, parts);
        acc += joinComposerWireParts(parts).length;
        return false;
      }
      if (el.tagName === 'BR') {
        if (!isComposerSentinelBr(el)) acc += 1;
        return false;
      }
      for (const child of Array.from(el.childNodes)) {
        if (visit(child)) return true;
      }
    }
    return false;
  };

  for (const child of Array.from(root.childNodes)) {
    if (visit(child)) break;
  }

  if (!startNode || !endNode) return false;
  const range = document.createRange();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

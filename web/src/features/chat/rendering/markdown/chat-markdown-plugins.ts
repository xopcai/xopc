import type { Root as MdRoot, RootContent as MdContent } from 'mdast';
import type { Root, Element, Text } from 'hast';
import LinkifyIt from 'linkify-it';
import { SKIP, visitParents } from 'unist-util-visit-parents';

import { collectFileMentionMatches, parseWorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { normalizeGatewayChatImageSrc } from '@/features/chat/rendering/markdown/chat-media-image';
import { resolveAppLink } from '@/lib/app-link';

// Shared production chunks can evaluate this module before LinkifyIt's regex tables.
let webLinkifier: LinkifyIt | undefined;

function bareWebLinks(text: string) {
  webLinkifier ??= new LinkifyIt().tlds(['app', 'cloud', 'dev', 'online', 'site', 'tech', 'xyz'], true);
  // Treat CJK sentence punctuation as a boundary while preserving the match offsets.
  const matches = webLinkifier.match(text.replace(/[，。；！？、：（）【】《》「」『』]/g, ' '));
  return (matches ?? []).flatMap(match => {
    if (match.schema !== '') return [];
    try {
      const url = new URL(`https://${match.raw}`);
      // Some top-level domains overlap with file extensions (for example, .md).
      if (parseWorkspaceFileLinkTarget(url.hostname)) return [];
      return [{ start: match.index, end: match.lastIndex, label: match.raw, url: url.href }];
    } catch {
      return [];
    }
  });
}

function fileHref(path: string, line?: number): string {
  const params = new URLSearchParams({ path });
  if (line) params.set('line', String(line));
  return `/xopc/workspace/file?${params}`;
}

function normalizeHref(href: string, appLinks: boolean): string {
  if (appLinks) {
    const intent = resolveAppLink(href);
    if (intent.kind === 'internal-route') return `#${intent.route}`;
    if (href.startsWith('#')) return href;
    const [webLink] = bareWebLinks(href);
    if (webLink?.start === 0 && webLink.end === href.length) return webLink.url;
  }
  const target = parseWorkspaceFileLinkTarget(href);
  return target ? fileHref(target.path, target.line) : href;
}

/** Normalize resolved links before sanitization, so reference images keep file/media semantics. */
export function rehypeChatLinks() {
  return (tree: Root) => {
    visitParents(tree, 'element', (node: Element) => {
      if (node.tagName === 'a' && typeof node.properties.href === 'string') {
        const mediaHref = normalizeGatewayChatImageSrc(node.properties.href);
        node.properties.href = mediaHref ?? normalizeHref(node.properties.href, true);
      } else if (node.tagName === 'img' && typeof node.properties.src === 'string') {
        const mediaSrc = normalizeGatewayChatImageSrc(node.properties.src);
        node.properties.src = mediaSrc ?? normalizeHref(node.properties.src, false);
      }
    });
  };
}

const SAFE_HTML_BREAK_RE = /^<br\s*\/?>$/i;
/** Guard against splitting giant single-paragraph logs into thousands of React link elements. */
const MAX_AUTO_LINK_TEXT_CHARS = 16_384;

function totalNodeTextChars(node: { type: string; value?: unknown; children?: unknown[] }): number {
  if (node.type === 'text' && typeof node.value === 'string') return node.value.length;
  if (!Array.isArray(node.children)) return 0;
  let total = 0;
  for (const child of node.children) {
    if (child && typeof child === 'object' && 'type' in child) {
      total += totalNodeTextChars(child as { type: string; value?: unknown; children?: unknown[] });
    }
  }
  return total;
}

/** Resolve bare web and app links before workspace file detection. */
export function remarkChatContent({ breaks = false }: { breaks?: boolean } = {}) {
  return (tree: MdRoot) => {
    const parentTextLength = new WeakMap<object, number>();
    visitParents(tree, (node, ancestors) => {
      if (node.type === 'html') {
        const parent = ancestors.at(-1);
        if (parent && 'children' in parent) {
          const index = parent.children.indexOf(node as never);
          const replacement = SAFE_HTML_BREAK_RE.test(node.value.trim())
            ? { type: 'break' }
            : { type: 'text', value: node.value };
          parent.children.splice(index, 1, replacement as never);
        }
        return SKIP;
      }
      if (node.type !== 'text' || ancestors.some(n => n.type === 'link' || n.type === 'linkReference')) return;
      const value = node.value;
      const parent = ancestors.at(-1);
      let blockChars = value.length;
      if (parent && 'children' in parent) {
        let cached = parentTextLength.get(parent);
        if (cached === undefined) {
          cached = totalNodeTextChars(parent);
          parentTextLength.set(parent, cached);
        }
        blockChars = Math.max(blockChars, cached);
      }
      const skipAutoLinks = blockChars > MAX_AUTO_LINK_TEXT_CHARS;
      const hasAppLink = !skipAutoLinks && /xopc:\/\//i.test(value);
      const hasDot = !skipAutoLinks && value.includes('.');
      if (!hasAppLink && !hasDot && !(breaks && value.includes('\n'))) return;
      const appLinks = hasAppLink
        ? Array.from(value.matchAll(/\[([^\]\n]+)\]\((xopc:\/\/[^\s<>]+?)\)|xopc:\/\/[^\s<>\[\]()"'，。；！？、]+/gi), match => {
            const raw = match[0].replace(/[.,;!?]+$/, '');
            return { start: match.index, end: match.index + raw.length, url: match[2] ?? raw, label: match[1] ?? raw };
          })
        : [];
      const webLinks = hasDot ? bareWebLinks(value) : [];
      const matches = appLinks.length && webLinks.length
        ? [...appLinks, ...webLinks].sort((a, b) => a.start - b.start)
        : appLinks.length ? appLinks : webLinks;
      if (!matches.length && !(breaks && value.includes('\n'))) return;
      const output: MdContent[] = [];
      const appendText = (value: string) => {
        const lines = breaks ? value.split('\n') : [value];
        lines.forEach((line, i) => {
          if (i) output.push({ type: 'break' });
          if (line) output.push({ type: 'text', value: line });
        });
      };
      let cursor = 0;
      for (const match of matches) {
        if (match.start < cursor) continue;
        appendText(node.value.slice(cursor, match.start));
        output.push({ type: 'link', url: match.url, children: [{ type: 'text', value: match.label }] });
        cursor = match.end;
      }
      appendText(node.value.slice(cursor));
      if (parent && 'children' in parent) {
        parent.children.splice(parent.children.indexOf(node as never), 1, ...output as never[]);
        return SKIP;
      }
    });
  };
}

export function rehypeChatFileMentions() {
  return (tree: Root) => {
    const parentTextLength = new WeakMap<Element | Root, number>();
    visitParents(tree, 'text', (node: Text, ancestors) => {
      if (node.value.length > MAX_AUTO_LINK_TEXT_CHARS || !node.value.includes('.')) return;
      const parent = ancestors.at(-1);
      if (!parent || !('children' in parent)) return;
      let parentTotal = parentTextLength.get(parent);
      if (parentTotal === undefined) {
        parentTotal = totalNodeTextChars(parent);
        parentTextLength.set(parent, parentTotal);
      }
      // `breaks: true` or upstream inline plugins can split a giant paragraph into many short text nodes;
      // guard on the parent block's combined text size so we do not emit hundreds of links.
      if (parentTotal > MAX_AUTO_LINK_TEXT_CHARS) return;
      if (ancestors.some(n => n.type === 'element' && (['a', 'pre', 'code', 'kbd', 'samp', 'math', 'annotation'].includes(n.tagName) || (n.properties.dataXopcMath !== undefined || n.properties['data-xopc-math'] !== undefined)))) return;
      const matches = collectFileMentionMatches(node.value);
      if (!matches.length) return;
      const nodes: (Element | Text)[] = [];
      let cursor = 0;
      for (const match of matches) {
        if (match.start > cursor) nodes.push({ type: 'text', value: node.value.slice(cursor, match.start) });
        nodes.push({ type: 'element', tagName: 'a', properties: {
          href: fileHref(match.target.path, match.target.line), className: ['markdown-file-link'],
        }, children: [{ type: 'text', value: match.raw }] });
        cursor = match.end;
      }
      if (cursor < node.value.length) nodes.push({ type: 'text', value: node.value.slice(cursor) });
      parent.children.splice(parent.children.indexOf(node), 1, ...nodes);
      return SKIP;
    });
  };
}


/** Scope generated fragment IDs to this message and repair sanitizer-prefixed references. */
export function rehypeChatFragments({ prefix }: { prefix: string }) {
  return (tree: Root) => {
    const ids = new Map<string, string>();
    visitParents(tree, 'element', (node: Element) => {
      if (typeof node.properties.id !== 'string') return;
      const original = node.properties.id;
      const id = `${prefix}-${original}`;
      ids.set(original, id);
      if (original.startsWith('user-content-')) ids.set(original.slice('user-content-'.length), id);
      node.properties.id = id;
    });
    visitParents(tree, 'element', (node: Element) => {
      if (typeof node.properties.href === 'string' && node.properties.href.startsWith('#') && !node.properties.href.startsWith('#/')) {
        const destination = ids.get(node.properties.href.slice(1));
        if (destination) node.properties.href = `#${destination}`;
      }
      for (const property of ['ariaDescribedBy', 'ariaLabelledBy']) {
        const value = node.properties[property];
        if (Array.isArray(value)) node.properties[property] = value.map(id => ids.get(String(id)) ?? id);
      }
    });
  };
}

function extractImageElementsFromParagraph(node: Element): Element[] | null {
  if (node.tagName !== 'p' || !node.children.length) return null;
  const images: Element[] = [];
  for (const child of node.children) {
    if (child.type === 'text') {
      if (child.value.trim()) return null;
      continue;
    }
    if (child.type !== 'element') return null;
    if (child.tagName === 'br') continue;
    if (child.tagName === 'img') {
      if (typeof child.properties.src === 'string' && child.properties.src.trim()) {
        images.push(child);
      } else {
        return null;
      }
      continue;
    }
    if (child.tagName === 'a' && child.children.length > 0) {
      let foundImg = false;
      for (const item of child.children) {
        if (item.type === 'text') {
          if (item.value.trim()) return null;
          continue;
        }
        if (item.type === 'element' && item.tagName === 'img' && typeof item.properties.src === 'string' && item.properties.src.trim()) {
          images.push(item);
          foundImg = true;
          continue;
        }
        return null;
      }
      if (!foundImg) return null;
      continue;
    }
    return null;
  }
  return images.length > 0 ? images : null;
}

function groupConsecutiveImageChildren(children: Root['children']) {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (child.type === 'element' && child.children.length > 0 && child.tagName !== 'p') {
      groupConsecutiveImageChildren(child.children);
    }
    if (child.type !== 'element' || child.tagName !== 'p') continue;
    const firstImages = extractImageElementsFromParagraph(child);
    if (!firstImages) continue;

    const collected: Element[] = [...firstImages];
    let lastParagraphIndex = i;
    let cursor = i + 1;

    while (cursor < children.length) {
      const candidate = children[cursor];
      if (candidate.type === 'text' && !candidate.value.trim()) {
        cursor += 1;
        continue;
      }
      if (candidate.type === 'element' && candidate.tagName === 'p') {
        const nextImages = extractImageElementsFromParagraph(candidate);
        if (nextImages) {
          collected.push(...nextImages);
          lastParagraphIndex = cursor;
          cursor += 1;
          continue;
        }
      }
      break;
    }

    if (collected.length >= 2) {
      const stackNode: Element = {
        type: 'element',
        tagName: 'div',
        properties: { dataChatImageStack: 'true' },
        children: collected,
      };
      children.splice(i, lastParagraphIndex - i + 1, stackNode);
    }
  }
}

/** Group consecutive image-only Markdown paragraphs (or multi-image paragraphs) into a single image stack node. */
export function rehypeChatImageGroups() {
  return (tree: Root) => {
    groupConsecutiveImageChildren(tree.children);
  };
}

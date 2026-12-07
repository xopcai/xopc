import type { BrowserNode } from './index.js';
import { redactBrowserUrl } from './url-redact.js';

export interface CdpDomNode {
  nodeId?: number;
  backendNodeId?: number;
  nodeType?: number;
  nodeName?: string;
  localName?: string;
  attributes?: string[];
  children?: CdpDomNode[];
  shadowRoots?: Array<CdpDomNode & { shadowRootType?: 'user-agent' | 'open' | 'closed' }>;
  contentDocument?: CdpDomNode;
}

export interface CdpAxValue {
  type?: string;
  value?: unknown;
}

export interface CdpAxProperty {
  name: string;
  value?: CdpAxValue;
}

export interface CdpAxNode {
  nodeId: string;
  ignored?: boolean;
  role?: CdpAxValue;
  name?: CdpAxValue;
  description?: CdpAxValue;
  value?: CdpAxValue;
  properties?: CdpAxProperty[];
  childIds?: string[];
  backendDOMNodeId?: number;
  frameId?: string;
}

export interface DomIndexForAx {
  /** Backend node IDs already stamped with data-xopc-ref by the primary DOM pass. */
  stampedBackendIds: Set<number>;
  /** Backend node IDs living inside a closed Shadow DOM subtree. */
  closedShadowBackendIds: Set<number>;
  /** Resolved link hrefs keyed by backendNodeId. */
  hrefByBackendId: Map<number, string>;
  /** Lowercased input type keyed by backendNodeId (e.g. 'password', 'file'). */
  inputTypeByBackendId: Map<number, string>;
  /** Lowercased tag name keyed by backendNodeId. */
  tagByBackendId: Map<number, string>;
}

export interface PiercedAxCandidate {
  node: BrowserNode;
  backendNodeId: number;
  inClosedShadow: boolean;
}

const SENSITIVE_FIELD_RE = /cc-|one-time-code|transaction-|pass(?:word|wd)?|token|secret|otp|cvv|cvc|ssn|card.?num|security.?code|captcha|verify.?code|验证码|密码|口令|银行卡|卡号|安全码|支付密码/i;

const AX_ROLE_MAP: Record<string, string> = {
  button: 'button',
  pushbutton: 'button',
  togglebutton: 'button',
  link: 'link',
  textbox: 'textbox',
  textfield: 'textbox',
  textarea: 'textbox',
  searchbox: 'searchbox',
  combobox: 'combobox',
  comboboxgrouping: 'combobox',
  comboboxmenuButton: 'combobox',
  popupbutton: 'combobox',
  listbox: 'listbox',
  option: 'option',
  listboxoption: 'option',
  menuitem: 'menuitem',
  menuitemcheckbox: 'menuitem',
  menuitemradio: 'menuitem',
  checkbox: 'checkbox',
  radio: 'radio',
  radiobutton: 'radio',
  switch: 'switch',
  slider: 'slider',
  spinbutton: 'spinbutton',
  tab: 'tab',
  treeitem: 'treeitem',
  gridcell: 'gridcell',
  status: 'status',
  alert: 'alert',
  log: 'status',
};

const SKIP_TRACKER_HOST_RE = /(?:^|\.)(?:doubleclick\.net|googlesyndication\.com|googletagmanager\.com|google-analytics\.com|adservice\.google\.|facebook\.net|hotjar\.com|clarity\.ms|criteo\.com|adnxs\.com|rubiconproject\.com|pubmatic\.com)$/i;

/**
 * Determine whether a child iframe URL is worth piercing (skips blank/data/ad tracker frames).
 */
export function isPiercableIframeUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (SKIP_TRACKER_HOST_RE.test(parsed.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

function getAttr(attributes: string[] | undefined, name: string): string | undefined {
  if (!attributes || attributes.length < 2) return undefined;
  const target = name.toLowerCase();
  for (let i = 0; i < attributes.length - 1; i += 2) {
    if (attributes[i]?.toLowerCase() === target) {
      return attributes[i + 1];
    }
  }
  return undefined;
}

/**
 * Index a CDP `DOM.getDocument({ depth: -1, pierce: true })` tree in a single O(N) pass.
 * Identifies already-observed DOM refs, closed shadow subtrees, link hrefs, and password inputs.
 */
export function indexCdpDomTree(root: CdpDomNode | undefined, baseUrl: string): DomIndexForAx {
  const stampedBackendIds = new Set<number>();
  const closedShadowBackendIds = new Set<number>();
  const hrefByBackendId = new Map<number, string>();
  const inputTypeByBackendId = new Map<number, string>();
  const tagByBackendId = new Map<number, string>();
  if (!root) {
    return { stampedBackendIds, closedShadowBackendIds, hrefByBackendId, inputTypeByBackendId, tagByBackendId };
  }

  const stack: Array<{ node: CdpDomNode; inClosedShadow: boolean }> = [{ node: root, inClosedShadow: false }];
  let visited = 0;
  const MAX_DOM_WALK = 20_000;

  while (stack.length > 0 && visited < MAX_DOM_WALK) {
    const { node, inClosedShadow } = stack.pop()!;
    visited += 1;

    const backendId = node.backendNodeId;
    const tag = (node.localName || node.nodeName || '').toLowerCase();
    if (typeof backendId === 'number' && backendId > 0) {
      if (tag) tagByBackendId.set(backendId, tag);
      if (inClosedShadow) closedShadowBackendIds.add(backendId);

      const xopcRef = getAttr(node.attributes, 'data-xopc-ref');
      if (xopcRef) stampedBackendIds.add(backendId);

      if (tag === 'a') {
        const rawHref = getAttr(node.attributes, 'href');
        if (rawHref && !/^javascript:/i.test(rawHref.trim())) {
          try {
            const resolved = new URL(rawHref, baseUrl);
            if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
              hrefByBackendId.set(backendId, redactBrowserUrl(resolved.href));
            }
          } catch {
            // Ignore malformed hrefs.
          }
        }
      } else if (tag === 'input') {
        const inputType = (getAttr(node.attributes, 'type') || 'text').toLowerCase();
        inputTypeByBackendId.set(backendId, inputType);
      }
    }

    if (node.shadowRoots?.length) {
      for (const sr of node.shadowRoots) {
        if (sr.shadowRootType === 'user-agent') continue;
        stack.push({ node: sr, inClosedShadow: inClosedShadow || sr.shadowRootType === 'closed' });
      }
    }
    if (node.contentDocument) {
      stack.push({ node: node.contentDocument, inClosedShadow });
    }
    if (node.children?.length) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const child = node.children[i];
        if (child) stack.push({ node: child, inClosedShadow });
      }
    }
  }

  return { stampedBackendIds, closedShadowBackendIds, hrefByBackendId, inputTypeByBackendId, tagByBackendId };
}

function normStr(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function propBool(props: CdpAxProperty[] | undefined, name: string): boolean {
  if (!props) return false;
  for (const p of props) {
    if (p.name === name) {
      const v = p.value?.value;
      return v === true || v === 'true' || v === 'mixed';
    }
  }
  return false;
}

function propStr(props: CdpAxProperty[] | undefined, name: string): string {
  if (!props) return '';
  for (const p of props) {
    if (p.name === name && p.value?.value !== undefined && p.value?.value !== null) {
      return String(p.value.value);
    }
  }
  return '';
}

/**
 * Extract newly pierced interactive BrowserNodes from CDP `Accessibility.getFullAXTree` output.
 *
 * - For main-frame calls (`onlyUnstamped: true`), skips nodes already stamped with `data-xopc-ref`
 *   by the primary DOM observer so only closed-Shadow-DOM or AX-only controls are added.
 * - For cross-origin OOPIFs (`onlyUnstamped: false`), extracts all interactive controls in that frame.
 * - Enforces password/sensitive field redaction identically to the primary DOM observer.
 */
export function extractPiercedAxNodes(params: {
  axNodes: CdpAxNode[];
  domIndex: DomIndexForAx;
  onlyUnstamped: boolean;
  onlyClosedShadow?: boolean;
  frameTag?: string;
  startRefIndex: number;
  maxNodes: number;
}): PiercedAxCandidate[] {
  const {
    axNodes,
    domIndex,
    onlyUnstamped,
    onlyClosedShadow = false,
    frameTag,
    startRefIndex,
    maxNodes,
  } = params;
  if (maxNodes <= 0 || !axNodes.length) return [];

  const results: PiercedAxCandidate[] = [];
  const seenBackendIds = new Set<number>();
  const axById = new Map<string, CdpAxNode>();
  for (const node of axNodes) axById.set(node.nodeId, node);
  let refCounter = startRefIndex;

  const collectDescendantText = (node: CdpAxNode, depth = 0): string => {
    if (depth > 4 || !node.childIds?.length) return '';
    const parts: string[] = [];
    for (const childId of node.childIds) {
      const child = axById.get(childId);
      if (!child || child.ignored) continue;
      const role = normStr(child.role?.value, 40).toLowerCase();
      if (role === 'statictext' || role === 'inlinetextbox') {
        const txt = normStr(child.name?.value, 200);
        if (txt) parts.push(txt);
      } else {
        const nested = collectDescendantText(child, depth + 1);
        if (nested) parts.push(nested);
      }
      if (parts.join(' ').length >= 200) break;
    }
    return normStr(parts.join(' '), 200);
  };

  for (const ax of axNodes) {
    if (results.length >= maxNodes) break;
    if (ax.ignored) continue;
    const backendId = ax.backendDOMNodeId;
    if (typeof backendId !== 'number' || backendId <= 0) continue;
    if (seenBackendIds.has(backendId)) continue;
    if (onlyUnstamped && domIndex.stampedBackendIds.has(backendId)) continue;

    const inClosedShadow = domIndex.closedShadowBackendIds.has(backendId);
    if (onlyClosedShadow && !inClosedShadow) continue;

    const rawRole = normStr(ax.role?.value, 60).toLowerCase();
    const mappedRole = AX_ROLE_MAP[rawRole];
    if (!mappedRole) continue;
    // Live-region status/alert nodes are only needed when piercing cross-origin iframes or closed Shadow DOM.
    if ((mappedRole === 'status' || mappedRole === 'alert') && onlyUnstamped && !inClosedShadow) continue;

    // Skip hidden/inert nodes when flagged in AX properties.
    if (propBool(ax.properties, 'hidden')) continue;

    seenBackendIds.add(backendId);
    let name = normStr(ax.name?.value, 200);
    if (!name && (mappedRole === 'status' || mappedRole === 'alert')) {
      name = collectDescendantText(ax);
    }
    const rawDesc = normStr(ax.description?.value, 160);
    const rawVal = normStr(ax.value?.value, 200);
    const inputType = domIndex.inputTypeByBackendId.get(backendId);
    const tag = domIndex.tagByBackendId.get(backendId);

    // Skip nameless, valueless, non-input decorative nodes.
    if (!name && !rawDesc && !rawVal && mappedRole !== 'textbox' && mappedRole !== 'searchbox' && mappedRole !== 'combobox') {
      continue;
    }

    const states: string[] = [];
    if (propBool(ax.properties, 'disabled')) states.push('disabled');
    if (propBool(ax.properties, 'focused')) states.push('focused');
    if (propBool(ax.properties, 'required')) states.push('required');
    if (propBool(ax.properties, 'readonly')) states.push('readonly');
    if (propBool(ax.properties, 'selected')) states.push('selected');
    if (propBool(ax.properties, 'expanded')) states.push('expanded');
    if (propBool(ax.properties, 'pressed')) states.push('pressed');
    const checkedVal = propStr(ax.properties, 'checked');
    if (checkedVal === 'true' || checkedVal === 'mixed') states.push('checked');
    if (inClosedShadow) states.push('shadow');
    if (frameTag) states.push('iframe');

    const isPasswordOrSensitive =
      inputType === 'password'
      || inputType === 'file'
      || propBool(ax.properties, 'protected')
      || ((mappedRole === 'textbox' || mappedRole === 'searchbox' || tag === 'input')
        && SENSITIVE_FIELD_RE.test(`${name} ${rawDesc}`));

    if (isPasswordOrSensitive) {
      states.push('sensitive');
    }

    const safeValue = isPasswordOrSensitive
      ? (rawVal ? '[REDACTED]' : undefined)
      : (rawVal || undefined);

    const href = domIndex.hrefByBackendId.get(backendId);
    const contextLabel = [
      frameTag ? `[iframe:${frameTag}]` : '',
      inClosedShadow ? '[shadow]' : '',
      rawDesc,
    ].filter(Boolean).join(' ').slice(0, 160);

    const ref = `xopc-ax${refCounter++}`;
    const node: BrowserNode = {
      ref,
      role: mappedRole,
      name,
      ...(safeValue !== undefined ? { value: safeValue } : {}),
      ...(contextLabel ? { description: contextLabel } : {}),
      ...(href ? { href } : {}),
      states,
    };

    results.push({ node, backendNodeId: backendId, inClosedShadow });
  }

  return results;
}

/**
 * Compute center point and bounding box from a CDP `DOM.getBoxModel` quad (8 numbers: x1,y1..x4,y4).
 */
export function quadToBounds(
  quad: number[] | undefined,
  offset: { x: number; y: number } = { x: 0, y: 0 },
): { x: number; y: number; width: number; height: number; cx: number; cy: number } | undefined {
  if (!quad || quad.length < 8) return undefined;
  const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
  const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
  const minX = Math.min(...xs) + offset.x;
  const maxX = Math.max(...xs) + offset.x;
  const minY = Math.min(...ys) + offset.y;
  const maxY = Math.max(...ys) + offset.y;
  const width = Math.max(0, Math.round(maxX - minX));
  const height = Math.max(0, Math.round(maxY - minY));
  if (width <= 0 || height <= 0) return undefined;
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width,
    height,
    cx: Math.round(minX + width / 2),
    cy: Math.round(minY + height / 2),
  };
}

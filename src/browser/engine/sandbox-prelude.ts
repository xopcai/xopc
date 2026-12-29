/**
 * Pure-JS prelude injected into the QuickJS-WASM Worker sandbox.
 *
 * Exposes four frozen globals (`page`, `vault`, `user`, `state`) backed solely by
 * the host JSON-RPC bridge `__browserRpc(request)`. No Node or Playwright host
 * references ever cross into the VM heap.
 */

import type { SavedBrowserScreenshot } from './screenshot-guard.js';

export type SerializedRegExp = { __re: string; flags: string };
export type SerializedDate = { __date: number };

export type LocatorStep =
  | { kind: 'locator'; selector: string }
  | { kind: 'frameLocator'; selector: string }
  | { kind: 'getByRole'; role: string; options?: Record<string, unknown> }
  | { kind: 'getByText'; text: string | SerializedRegExp; options?: Record<string, unknown> }
  | { kind: 'getByLabel'; text: string | SerializedRegExp; options?: Record<string, unknown> }
  | { kind: 'getByPlaceholder'; text: string | SerializedRegExp; options?: Record<string, unknown> }
  | { kind: 'getByTestId'; testId: string | SerializedRegExp }
  | { kind: 'filter'; options: Record<string, unknown> }
  | { kind: 'first' }
  | { kind: 'last' }
  | { kind: 'nth'; index: number };

export interface BrowserRpcRequest {
  op: string;
  chain?: LocatorStep[];
  args?: Record<string, unknown>;
}

export interface BrowserRpcResponse {
  value?: unknown;
  url?: string;
  image?: { data: string; mimeType: string };
  savedScreenshot?: SavedBrowserScreenshot;
}

export const BROWSER_SANDBOX_PRELUDE = `
const __serializeArg = (value) => {
  if (value instanceof RegExp) return { __re: value.source, flags: value.flags };
  if (value instanceof Date) return { __date: value.getTime() };
  if (Array.isArray(value)) return value.map(__serializeArg);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (value[key] !== undefined) out[key] = __serializeArg(value[key]);
    }
    return out;
  }
  return value;
};

let __currentUrl = typeof __initialUrl === 'string' ? __initialUrl : 'about:blank';

const __rpc = async (op, chain, args) => {
  const payload = { op };
  if (chain) payload.chain = chain;
  if (args !== undefined) payload.args = __serializeArg(args);
  const res = await __browserRpc(payload);
  if (res && typeof res === 'object') {
    if (typeof res.url === 'string') __currentUrl = res.url;
    if (res.image && typeof res.image.data === 'string' && typeof image === 'function') {
      image(res.image.data, res.image.mimeType || 'image/jpeg');
    }
    return res.value;
  }
  return res;
};

const __makeLocator = (chain) => {
  const extend = (step) => __makeLocator(chain.concat([step]));
  return Object.freeze({
    locator: (selector) => extend({ kind: 'locator', selector: String(selector) }),
    frameLocator: (selector) => extend({ kind: 'frameLocator', selector: String(selector) }),
    getByRole: (role, options) => extend({ kind: 'getByRole', role: String(role), options: __serializeArg(options) }),
    getByText: (text, options) => extend({ kind: 'getByText', text: __serializeArg(text), options: __serializeArg(options) }),
    getByLabel: (text, options) => extend({ kind: 'getByLabel', text: __serializeArg(text), options: __serializeArg(options) }),
    getByPlaceholder: (text, options) => extend({ kind: 'getByPlaceholder', text: __serializeArg(text), options: __serializeArg(options) }),
    getByTestId: (testId) => extend({ kind: 'getByTestId', testId: __serializeArg(testId) }),
    filter: (options) => extend({ kind: 'filter', options: __serializeArg(options || {}) }),
    first: () => extend({ kind: 'first' }),
    last: () => extend({ kind: 'last' }),
    nth: (index) => extend({ kind: 'nth', index: Number(index) }),

    click: (options) => __rpc('locator.click', chain, options),
    dblclick: (options) => __rpc('locator.dblclick', chain, options),
    hover: (options) => __rpc('locator.hover', chain, options),
    fill: (value, options) => __rpc('locator.fill', chain, { value: String(value ?? ''), ...(options || {}) }),
    type: (text, options) => __rpc('locator.pressSequentially', chain, { text: String(text ?? ''), ...(options || {}) }),
    pressSequentially: (text, options) => __rpc('locator.pressSequentially', chain, { text: String(text ?? ''), ...(options || {}) }),
    press: (key, options) => __rpc('locator.press', chain, { key: String(key), ...(options || {}) }),
    selectOption: (values, options) => __rpc('locator.selectOption', chain, { values, ...(options || {}) }),
    check: (options) => __rpc('locator.check', chain, options),
    uncheck: (options) => __rpc('locator.uncheck', chain, options),
    scrollIntoViewIfNeeded: (options) => __rpc('locator.scrollIntoViewIfNeeded', chain, options),
    setInputFiles: (files, options) => __rpc('locator.setInputFiles', chain, { files: Array.isArray(files) ? files : [files], ...(options || {}) }),
    waitFor: (options) => __rpc('locator.waitFor', chain, options),

    innerText: (options) => __rpc('locator.innerText', chain, options),
    textContent: (options) => __rpc('locator.textContent', chain, options),
    getAttribute: (name, options) => __rpc('locator.getAttribute', chain, { name: String(name), ...(options || {}) }),
    inputValue: (options) => __rpc('locator.inputValue', chain, options),
    isVisible: (options) => __rpc('locator.isVisible', chain, options),
    isEnabled: (options) => __rpc('locator.isEnabled', chain, options),
    isChecked: (options) => __rpc('locator.isChecked', chain, options),
    count: () => __rpc('locator.count', chain),
    allInnerTexts: () => __rpc('locator.allInnerTexts', chain),
    allTextContents: () => __rpc('locator.allTextContents', chain),
    boundingBox: (options) => __rpc('locator.boundingBox', chain, options),
    ariaSnapshot: (options) => __rpc('locator.ariaSnapshot', chain, options),
  });
};

const __makeRef = (refId) => Object.freeze({
  click: (options) => __rpc('ref.click', undefined, { ref: refId, ...(options || {}) }),
  dblclick: (options) => __rpc('ref.dblclick', undefined, { ref: refId, ...(options || {}) }),
  hover: (options) => __rpc('ref.hover', undefined, { ref: refId, ...(options || {}) }),
  fill: (value, options) => __rpc('ref.fill', undefined, { ref: refId, value: String(value ?? ''), ...(options || {}) }),
  press: (key, options) => __rpc('ref.press', undefined, { ref: refId, key: String(key), ...(options || {}) }),
  selectOption: (values, options) => __rpc('ref.selectOption', undefined, { ref: refId, values, ...(options || {}) }),
  check: (options) => __rpc('ref.check', undefined, { ref: refId, ...(options || {}) }),
  uncheck: (options) => __rpc('ref.uncheck', undefined, { ref: refId, ...(options || {}) }),
  setInputFiles: (files, options) => __rpc('ref.setInputFiles', undefined, { ref: refId, files: Array.isArray(files) ? files : [files], ...(options || {}) }),
  scrollIntoViewIfNeeded: (options) => __rpc('ref.scrollIntoViewIfNeeded', undefined, { ref: refId, ...(options || {}) }),
  innerText: () => __rpc('ref.innerText', undefined, { ref: refId }),
  textContent: () => __rpc('ref.textContent', undefined, { ref: refId }),
  inputValue: () => __rpc('ref.inputValue', undefined, { ref: refId }),
  isVisible: () => __rpc('ref.isVisible', undefined, { ref: refId }),
  boundingBox: () => __rpc('ref.boundingBox', undefined, { ref: refId }),
});

const page = Object.freeze({
  url: () => __currentUrl,
  title: () => __rpc('page.title'),
  goto: (url, options) => __rpc('page.goto', undefined, { url: String(url), ...(options || {}) }),
  reload: (options) => __rpc('page.reload', undefined, options),
  goBack: (options) => __rpc('page.goBack', undefined, options),
  goForward: (options) => __rpc('page.goForward', undefined, options),

  locator: (selector) => __makeLocator([{ kind: 'locator', selector: String(selector) }]),
  ref: (refId) => __makeRef(String(refId)),
  frameLocator: (selector) => __makeLocator([{ kind: 'frameLocator', selector: String(selector) }]),
  getByRole: (role, options) => __makeLocator([{ kind: 'getByRole', role: String(role), options: __serializeArg(options) }]),
  getByText: (text, options) => __makeLocator([{ kind: 'getByText', text: __serializeArg(text), options: __serializeArg(options) }]),
  getByLabel: (text, options) => __makeLocator([{ kind: 'getByLabel', text: __serializeArg(text), options: __serializeArg(options) }]),
  getByPlaceholder: (text, options) => __makeLocator([{ kind: 'getByPlaceholder', text: __serializeArg(text), options: __serializeArg(options) }]),
  getByTestId: (testId) => __makeLocator([{ kind: 'getByTestId', testId: __serializeArg(testId) }]),

  click: (selector, options) => __rpc('locator.click', [{ kind: 'locator', selector: String(selector) }], options),
  fill: (selector, value, options) => __rpc('locator.fill', [{ kind: 'locator', selector: String(selector) }], { value: String(value ?? ''), ...(options || {}) }),
  hover: (selector, options) => __rpc('locator.hover', [{ kind: 'locator', selector: String(selector) }], options),
  press: (selector, key, options) => __rpc('locator.press', [{ kind: 'locator', selector: String(selector) }], { key: String(key), ...(options || {}) }),
  innerText: (selector, options) => __rpc('locator.innerText', [{ kind: 'locator', selector: String(selector) }], options),
  textContent: (selector, options) => __rpc('locator.textContent', [{ kind: 'locator', selector: String(selector) }], options),

  mouse: Object.freeze({
    click: (x, y, options) => __rpc('mouse.click', undefined, { x: Number(x), y: Number(y), ...(options || {}) }),
    move: (x, y, options) => __rpc('mouse.move', undefined, { x: Number(x), y: Number(y), ...(options || {}) }),
    wheel: (deltaX, deltaY) => __rpc('mouse.wheel', undefined, { deltaX: Number(deltaX), deltaY: Number(deltaY) }),
    down: (options) => __rpc('mouse.down', undefined, options),
    up: (options) => __rpc('mouse.up', undefined, options),
  }),

  keyboard: Object.freeze({
    press: (key, options) => __rpc('keyboard.press', undefined, { key: String(key), ...(options || {}) }),
    type: (text, options) => __rpc('keyboard.type', undefined, { text: String(text ?? ''), ...(options || {}) }),
  }),

  waitForTimeout: (timeout) => __rpc('page.waitForTimeout', undefined, { timeout: Number(timeout) }),
  waitForSettled: (options) => __rpc('page.waitForSettled', undefined, options),
  waitForLoadState: (state, options) => __rpc('page.waitForLoadState', undefined, { state, ...(options || {}) }),
  waitForURL: (url, options) => __rpc('page.waitForURL', undefined, { url: __serializeArg(url), ...(options || {}) }),
  waitForSelector: (selector, options) => __rpc('page.waitForSelector', undefined, { selector: String(selector), ...(options || {}) }),

  observe: (options) => __rpc('page.observe', undefined, options),
  ariaSnapshot: (options) => __rpc('page.ariaSnapshot', undefined, options),
  screenshot: (options) => __rpc('page.screenshot', undefined, options),
  evaluate: (fnOrExpr, arg) => __rpc('page.evaluate', undefined, {
    expression: typeof fnOrExpr === 'function' ? fnOrExpr.toString() : String(fnOrExpr),
    isFunction: typeof fnOrExpr === 'function',
    arg,
  }),
  networkLog: (filter) => __rpc('page.networkLog', undefined, filter),
  reportStatus: (text) => __rpc('page.reportStatus', undefined, { text: String(text ?? '') }),

  tabs: () => __rpc('tabs.list'),
  newTab: (url) => __rpc('tabs.create', undefined, url ? { url: String(url) } : {}),
  switchTab: (target) => __rpc('tabs.switch', undefined, { target }),
  closeTab: (target) => __rpc('tabs.close', undefined, target !== undefined ? { target } : {}),
  close: () => __rpc('session.close'),
});

const vault = Object.freeze({
  list: () => __rpc('vault.list'),
  fill: (credentialId, options) => __rpc('vault.fill', undefined, { credentialId: String(credentialId), ...(options || {}) }),
  fillTotp: (credentialId, options) => __rpc('vault.fillTotp', undefined, { credentialId: String(credentialId), ...(options || {}) }),
});

const user = Object.freeze({
  takeover: (options) => __rpc('user.takeover', undefined, typeof options === 'string' ? { reason: options } : (options || {})),
  confirm: (options) => __rpc('user.confirm', undefined, typeof options === 'string' ? { summary: options } : (options || {})),
});

const playbooks = Object.freeze({
  list: (origin) => __rpc('playbooks.list', undefined, origin !== undefined ? { origin: String(origin) } : {}),
  get: (id) => __rpc('playbooks.get', undefined, { id: String(id) }),
  save: (input) => __rpc('playbooks.save', undefined, input && typeof input === 'object' ? input : {}),
  report: (id, outcome) => __rpc('playbooks.report', undefined, { id: String(id), ...(outcome && typeof outcome === 'object' ? outcome : {}) }),
  delete: (id) => __rpc('playbooks.delete', undefined, { id: String(id) }),
});

const state = Object.freeze({
  get: (key) => load(String(key)),
  set: (key, value) => store(String(key), value),
  delete: (key) => store(String(key), undefined),
});
`;

/** Wrap agent code with the frozen Playwright/Vault/User prelude. */
export function buildBrowserSandboxSource(userCode: string, initialUrl: string): string {
  return `const __initialUrl = ${JSON.stringify(initialUrl)};\n${BROWSER_SANDBOX_PRELUDE}\nreturn await (async () => {\n${userCode}\n})();`;
}

import type { BrowserActionInput } from '@xopcai/browser-control-contract';
import { Type, type Static, type TObject, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { BrowserRuntimeProfile } from '../../../../browser/runtime/browser-profile.js';

export type BrowserPreferredTarget = 'auto' | 'builtin' | 'chrome';

const SessionId = Type.Optional(Type.String());
const BrowserPreferredTargetSchema = Type.Optional(Type.Union([
  Type.Literal('auto'),
  Type.Literal('builtin'),
  Type.Literal('chrome'),
], { description: 'Optional browser routing preference: "auto" (default), "builtin" (Electron built-in / managed browser), or "chrome" (user\'s connected Chrome extension).' }));
const Revision = Type.Number({ description: 'Latest observation revision (required on element/page actions).' });
const Ref = Type.String({ minLength: 1 });
const ExtractMaxChars = Type.Optional(Type.Integer({ minimum: 500, maximum: 16_000,
  description: 'Text limit per page for extract, read_pages, or navigate with a text result.' }));
const BeforeHeading = Type.Optional(Type.String({ minLength: 1, maxLength: 120,
  description: 'Stop reading before the first visible heading with this exact label. Use an observed heading to omit later sections.' }));

const ExpectationSchema = Type.Object({
  urlIncludes: Type.Optional(Type.String()),
  titleIncludes: Type.Optional(Type.String()),
  textIncludes: Type.Optional(Type.String()),
  ref: Type.Optional(Type.String()),
  state: Type.Optional(Type.Union([Type.Literal('visible'), Type.Literal('hidden')])),
}, { additionalProperties: false });
const Expectation = Type.Optional(ExpectationSchema);

function action<T extends string, P extends Record<string, TSchema>>(name: T, properties: P) {
  return Type.Object({
    action: Type.Literal(name),
    sessionId: SessionId,
    ...properties,
  }, { additionalProperties: false });
}

const Observe = action('observe', {
  visual: Type.Optional(Type.Union([Type.Literal('never'), Type.Literal('auto'), Type.Literal('always')])),
});
const Navigate = action('navigate', { url: Type.String({ minLength: 1 }), maxChars: ExtractMaxChars, beforeHeading: BeforeHeading, expect: Expectation });
const Click = action('click', { revision: Revision, ref: Ref, expect: Expectation });
const ClickAt = action('click_at', {
  x: Type.Number({ minimum: 0, maximum: 4096, description: 'Viewport X pixel coordinate (visual fallback for canvas/map/unlabeled controls).' }),
  y: Type.Number({ minimum: 0, maximum: 4096, description: 'Viewport Y pixel coordinate (visual fallback for canvas/map/unlabeled controls).' }),
  expect: Expectation,
});
const HoverAt = action('hover_at', {
  x: Type.Number({ minimum: 0, maximum: 4096 }),
  y: Type.Number({ minimum: 0, maximum: 4096 }),
  expect: Expectation,
});
const Drag = action('drag', {
  revision: Type.Optional(Revision),
  fromRef: Type.Optional(Ref),
  toRef: Type.Optional(Ref),
  fromX: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  fromY: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  toX: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  toY: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  deltaX: Type.Optional(Type.Number({ minimum: -4096, maximum: 4096 })),
  deltaY: Type.Optional(Type.Number({ minimum: -4096, maximum: 4096 })),
  steps: Type.Optional(Type.Integer({ minimum: 4, maximum: 30 })),
  expect: Expectation,
});
const History = action('history', {
  direction: Type.Union([Type.Literal('back'), Type.Literal('forward'), Type.Literal('reload')]),
  expect: Expectation,
});
const Hover = action('hover', { revision: Revision, ref: Ref, expect: Expectation });
const Fill = action('fill', {
  revision: Revision,
  ref: Ref,
  value: Type.String(),
  submit: Type.Optional(Type.Boolean()),
  expect: Expectation,
});
const Select = action('select', { revision: Revision, ref: Ref, value: Type.String(), expect: Expectation });
const Press = action('press', {
  revision: Revision,
  ref: Type.Optional(Ref),
  key: Type.String({ minLength: 1 }),
  expect: Expectation,
});
const Scroll = action('scroll', {
  revision: Revision,
  ref: Type.Optional(Ref),
  deltaY: Type.Number(),
  expect: Expectation,
});
const Wait = action('wait', {
  revision: Revision,
  condition: Type.Union([
    Type.Literal('page_idle'),
    Type.Literal('text'),
    Type.Literal('visible'),
    Type.Literal('hidden'),
  ]),
  value: Type.Optional(Type.String()),
  ref: Type.Optional(Ref),
  timeoutMs: Type.Optional(Type.Number({ minimum: 100, maximum: 120_000 })),
});
const Upload = action('upload', {
  revision: Revision,
  ref: Ref,
  paths: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 }),
  expect: Expectation,
});
const Tabs = action('tabs', {
  operation: Type.Union([Type.Literal('list'), Type.Literal('create'), Type.Literal('activate'), Type.Literal('close')]),
  tabId: Type.Optional(Type.String()),
  url: Type.Optional(Type.String()),
});

const SequenceStep = Type.Union([
  Type.Object({ action: Type.Literal('click'), ref: Ref, expect: Expectation }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('hover'), ref: Ref, expect: Expectation }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('fill'), ref: Ref, value: Type.String(), submit: Type.Optional(Type.Boolean()), expect: Expectation }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('select'), ref: Ref, value: Type.String(), expect: Expectation }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('press'), ref: Type.Optional(Ref), key: Type.String(), expect: Expectation }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('scroll'), ref: Type.Optional(Ref), deltaY: Type.Number(), expect: Expectation }, { additionalProperties: false }),
]);
const Sequence = action('sequence', {
  revision: Revision,
  steps: Type.Array(SequenceStep, { minItems: 1, maxItems: 10 }),
  expect: Expectation,
});
const Extract = action('extract', {
  ref: Type.Optional(Ref),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  maxChars: ExtractMaxChars,
  beforeHeading: BeforeHeading,
});
const QueryDom = action('query_dom', {
  selector: Type.String({ minLength: 1, maxLength: 400 }),
  fields: Type.Optional(Type.Record(Type.String(), Type.String())),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});
const RunScript = action('run_script', {
  code: Type.String({ minLength: 1, maxLength: 16_000 }),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1_000, maximum: 90_000 })),
});
const Network = action('network', {
  urlIncludes: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  method: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
  statusMin: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
  statusMax: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
  includeBody: Type.Optional(Type.Boolean()),
  maxBodyChars: Type.Optional(Type.Integer({ minimum: 200, maximum: 16_000 })),
});
const WebMcpCall = action('webmcp_call', {
  toolName: Type.String({ minLength: 1, maxLength: 80 }),
  args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
const Close = action('close', {});

export const BrowserUseActionSchema = Type.Union([
  Observe,
  Navigate,
  Click,
  ClickAt,
  HoverAt,
  Drag,
  History,
  Hover,
  Fill,
  Select,
  Press,
  Scroll,
  Wait,
  Upload,
  Tabs,
  Sequence,
  Extract,
  QueryDom,
  RunScript,
  Network,
  WebMcpCall,
  Close,
]);

// Only the provider schema uses string enums. The action decoder above still validates literal unions.
function providerEnum<const T extends string[]>(...values: T) {
  return Type.Unsafe<T[number]>(Type.String({ enum: values }));
}

const ProviderSequenceStep = Type.Object({
  action: providerEnum('click', 'hover', 'fill', 'select', 'press', 'scroll'),
  ref: Type.Optional(Ref),
  value: Type.Optional(Type.String()),
  submit: Type.Optional(Type.Boolean()),
  key: Type.Optional(Type.String()),
  deltaY: Type.Optional(Type.Number()),
  expect: Expectation,
}, { additionalProperties: false });

// Function-calling providers require a top-level object schema. Keep the
// discriminated union above for exact runtime validation and expose this
// bounded object shape to the model.
const ALL_BROWSER_USE_ACTIONS = [
  'observe',
  'navigate',
  'click',
  'click_at',
  'click_visual',
  'hover_at',
  'hover_visual',
  'drag',
  'drag_visual',
  'visual_read',
  'history',
  'hover',
  'fill',
  'select',
  'press',
  'scroll',
  'wait',
  'upload',
  'tabs',
  'sequence',
  'extract',
  'query_dom',
  'run_script',
  'network',
  'webmcp_call',
  'workflow',
  'playbook',
  'read_pages',
  'fill_credential',
  'request_user',
  'close',
] as const;

export type BrowserUseToolActionName = (typeof ALL_BROWSER_USE_ACTIONS)[number];

export const MAX_READ_PAGES = 12;

const BROWSER_USE_BASE_PROPERTIES = {
  sessionId: SessionId,
  browserTarget: BrowserPreferredTargetSchema,
  revision: Type.Optional(Revision),
  ref: Type.Optional(Ref),
  expect: Type.Optional(ExpectationSchema),
  visual: Type.Optional(providerEnum('never', 'auto', 'always')),
  url: Type.Optional(Type.String({ minLength: 1 })),
  resume: Type.Optional(Type.Boolean({ description: 'read_pages only: true reads the next buffered ranges from the last batch without navigating. Omit urls and beforeHeading.' })),
  urls: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { minItems: 2, maxItems: MAX_READ_PAGES,
    description: `2–${MAX_READ_PAGES} distinct observed same-origin URLs or paths, in reading order. Total text budget 10,400 characters.` })),
  value: Type.Optional(Type.String()),
  submit: Type.Optional(Type.Boolean()),
  key: Type.Optional(Type.String({ minLength: 1 })),
  deltaX: Type.Optional(Type.Number({ minimum: -4096, maximum: 4096, description: 'Horizontal drag offset in pixels (for sliders, maps, drag/drag_visual).' })),
  deltaY: Type.Optional(Type.Number()),
  x: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  y: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  fromRef: Type.Optional(Ref),
  toRef: Type.Optional(Ref),
  fromX: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  fromY: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  toX: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  toY: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  dragSteps: Type.Optional(Type.Integer({ minimum: 4, maximum: 30, description: 'Pointer interpolation steps for drag / drag_visual (default 12).' })),
  target: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual target description for click/hover (or click_visual/hover_visual) when no DOM ref exists.' })),
  fromTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual source description for drag/drag_visual.' })),
  toTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual destination description for drag/drag_visual (optional if deltaX/deltaY is set).' })),
  zoom: Type.Optional(Type.Boolean({ description: 'Enable 2-stage coarse-to-fine cropped zoom grounding for dense UIs (calendars, tables, toolbars).' })),
  question: Type.Optional(Type.String({ minLength: 1, maxLength: 600, description: 'Focused visual extraction question for action="visual_read" (math formulas, SVG/image pods, charts, calendars, PDFs).' })),
  region: Type.Optional(Type.Object({
    x: Type.Number({ minimum: 0, maximum: 4096 }),
    y: Type.Number({ minimum: 0, maximum: 4096 }),
    width: Type.Number({ minimum: 10, maximum: 4096 }),
    height: Type.Number({ minimum: 10, maximum: 4096 }),
  }, { additionalProperties: false, description: 'Optional viewport crop region for action="visual_read".' })),
  toolName: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: 'Site-declared WebMCP tool name for action="webmcp_call".' })),
  args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: 'JSON arguments for action="webmcp_call".' })),
  direction: Type.Optional(providerEnum('back', 'forward', 'reload')),
  condition: Type.Optional(providerEnum('page_idle', 'text', 'visible', 'hidden')),
  timeoutMs: Type.Optional(Type.Number({ minimum: 100, maximum: 120_000 })),
  paths: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 })),
  operation: Type.Optional(providerEnum('list', 'create', 'activate', 'close', 'get', 'save', 'run', 'delete')),
  tabId: Type.Optional(Type.String()),
  steps: Type.Optional(Type.Array(ProviderSequenceStep, { minItems: 1, maxItems: 10 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  maxChars: ExtractMaxChars,
  beforeHeading: BeforeHeading,
  selector: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'query_dom CSS selector. Scope to relevant rows or links.' })),
  fields: Type.Optional(Type.Record(Type.String(), Type.String(), { description: 'query_dom: "." text, "css" child text, "@attr" or "css@attr" attribute. @href resolves HTTP links to absolute URLs.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'query_dom/queryDom: default 50, max 100. network: default 10, max 30.' })),
  urlIncludes: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Case-insensitive URL substring filter for action="network".' })),
  method: Type.Optional(Type.String({ minLength: 1, maxLength: 16, description: 'HTTP method filter for action="network" (e.g. GET, POST).' })),
  statusMin: Type.Optional(Type.Integer({ minimum: 100, maximum: 599, description: 'Minimum HTTP status filter for action="network".' })),
  statusMax: Type.Optional(Type.Integer({ minimum: 100, maximum: 599, description: 'Maximum HTTP status filter for action="network".' })),
  includeBody: Type.Optional(Type.Boolean({ description: 'Include redacted JSON/text bodies in action="network" (default true).' })),
  maxBodyChars: Type.Optional(Type.Integer({ minimum: 200, maximum: 16_000, description: 'Per-entry body char cap for action="network" (default 4000).' })),
  code: Type.Optional(Type.String({ minLength: 1, maxLength: 16_000, description: 'Isolated async JS body (NO document/window/fetch). Use browser.* helpers: navigate(url), observe()->{url,title,revision,nodes}, extract({query,offset,maxChars})->{text,hasMore,nextOffset}, queryDom(sel,fields?,limit?)->{items,totalMatched}, network({urlIncludes,method,limit})->{entries,totalBuffered}, mapTabs(urls,{selector,fields,maxChars,concurrency}), visualRead(question), downloads(), click(ref), drag(fromRef,toRef|{deltaX,deltaY}), fill(ref,val,{submit}), select(ref,val), press(key,ref?), scroll(deltaY), wait(cond,opts), history(dir), tabs(op,{tabId,url}); plus persistent `state`, log(...args), sleep(ms), (await parseUrl(url)).pathname. Return a JSON value.' })),
  workflowId: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: 'Workflow slug ID for action="workflow" (save/run/delete).' })),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: 'Human-readable name for action="workflow", operation="save".' })),
  goal: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000, description: 'Natural-language goal stored for self-healing when saving a workflow.' })),
  startUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2_048, description: 'Starting http(s) URL for action="workflow", operation="save" (defaults to current tab URL).' })),
  expectKeys: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 20, description: 'Required return object keys validated on deterministic workflow replay.' })),
  expectNonEmpty: Type.Optional(Type.Boolean({ description: 'Require non-empty return value on deterministic workflow replay.' })),
  params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: 'Runtime parameters exposed as `params` / `state.params` when replaying a workflow.' })),
  searchUrlTemplate: Type.Optional(Type.String({ minLength: 1, maxLength: 220, description: 'Search URL template for action="playbook", operation="save".' })),
  usefulSelectors: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 8, description: 'Useful CSS selectors for action="playbook", operation="save".' })),
  apiHints: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 6, description: 'Useful XHR/API URL hints for action="playbook", operation="save".' })),
  quirks: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 6, description: 'Site UI quirks/tips for action="playbook", operation="save".' })),
  category: Type.Optional(providerEnum('login', 'captcha', 'mfa', 'payment', 'confirmation', 'other')),
  credentialId: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: 'Saved Vault credentialId from the current page observation for action="fill_credential" (password stays hidden from the model).' })),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'Reason for request_user takeover (login, CAPTCHA, MFA, payment).' })),
} as const;

type BrowserUsePropertyKey = keyof typeof BROWSER_USE_BASE_PROPERTIES;

export const BrowserUseSchema = Type.Object({
  action: Type.Union(ALL_BROWSER_USE_ACTIONS.map((name) => Type.Literal(name))),
  ...BROWSER_USE_BASE_PROPERTIES,
}, { additionalProperties: false });

export type BrowserUseInput = Static<typeof BrowserUseSchema>;

export interface BuildBrowserUseSchemaOptions {
  /** Active runtime capability profile used to prune unsupported actions and fields. */
  profile?: BrowserRuntimeProfile;
  /**
   * Compact mode for fast/subagent models: collapses redundant coordinate/visual alias actions
   * (`click_at`/`click_visual` -> `click`, `hover_at`/`hover_visual` -> `hover`, `drag_visual` -> `drag`)
   * and omits low-frequency management actions (`playbook`, `workflow`) unless explicitly requested.
   */
  compact?: boolean;
  /** Keep `workflow` and `playbook` actions even in compact mode. */
  includeManagementActions?: boolean;
  /** Omit `browserTarget` selector (e.g. when the delegate already pinned the browser target). */
  omitBrowserTarget?: boolean;
}

const ACTION_SCHEMA_PROPERTIES: Record<BrowserUseToolActionName, readonly BrowserUsePropertyKey[]> = {
  observe: ['visual'],
  navigate: ['url', 'maxChars', 'beforeHeading', 'expect'],
  click: ['revision', 'ref', 'x', 'y', 'target', 'zoom', 'expect'],
  click_at: ['x', 'y', 'expect'],
  click_visual: ['target', 'zoom', 'expect'],
  hover: ['revision', 'ref', 'x', 'y', 'target', 'zoom', 'expect'],
  hover_at: ['x', 'y', 'expect'],
  hover_visual: ['target', 'zoom', 'expect'],
  drag: ['revision', 'fromRef', 'toRef', 'fromX', 'fromY', 'toX', 'toY', 'fromTarget', 'toTarget', 'deltaX', 'deltaY', 'dragSteps', 'zoom', 'expect'],
  drag_visual: ['fromTarget', 'toTarget', 'deltaX', 'deltaY', 'dragSteps', 'zoom', 'expect'],
  visual_read: ['question', 'region'],
  history: ['direction', 'expect'],
  fill: ['revision', 'ref', 'value', 'submit', 'expect'],
  select: ['revision', 'ref', 'value', 'expect'],
  press: ['revision', 'ref', 'key', 'expect'],
  scroll: ['revision', 'ref', 'deltaY', 'expect'],
  wait: ['revision', 'condition', 'value', 'ref', 'timeoutMs'],
  upload: ['revision', 'ref', 'paths', 'expect'],
  tabs: ['operation', 'tabId', 'url'],
  sequence: ['revision', 'steps', 'expect'],
  extract: ['ref', 'query', 'offset', 'maxChars', 'beforeHeading'],
  query_dom: ['selector', 'fields', 'limit'],
  run_script: ['code', 'timeoutMs'],
  network: ['urlIncludes', 'method', 'statusMin', 'statusMax', 'limit', 'includeBody', 'maxBodyChars'],
  webmcp_call: ['toolName', 'args'],
  workflow: ['operation', 'workflowId', 'name', 'goal', 'startUrl', 'url', 'code', 'timeoutMs', 'expectKeys', 'expectNonEmpty', 'params'],
  playbook: ['operation', 'url', 'searchUrlTemplate', 'usefulSelectors', 'apiHints', 'quirks'],
  read_pages: ['urls', 'maxChars', 'beforeHeading', 'resume'],
  fill_credential: ['credentialId'],
  request_user: ['category', 'reason'],
  close: [],
};

/** Resolve the exact subset of `browser_use` actions supported by the active driver profile. */
export function getAllowedBrowserActions(options?: BuildBrowserUseSchemaOptions): BrowserUseToolActionName[] {
  const profile = options?.profile;
  const compact = options?.compact === true;
  const includeMgmt = options?.includeManagementActions === true;
  const hasCap = (cap: BrowserRuntimeProfile['capabilities'][number]) => !profile || profile.capabilities.includes(cap);
  const hasConstraint = (flag: BrowserRuntimeProfile['constraints'][number]) => Boolean(profile?.constraints.includes(flag));

  const readOnly = hasConstraint('read_only');
  const noUploads = hasConstraint('no_uploads');
  const noTabs = hasConstraint('no_tabs');
  const noTakeover = hasConstraint('no_takeover');
  const noScreenshots = hasConstraint('no_screenshots');
  const sameOriginOnly = hasConstraint('same_origin_only');
  const attachedTab = profile?.driver === 'chrome_attached_tab' || profile?.driver === 'electron_embedded_tab';

  const actions: BrowserUseToolActionName[] = ['observe'];
  if (!readOnly && !attachedTab) actions.push('navigate');
  if (!readOnly) {
    actions.push('click', 'hover', 'fill', 'select', 'press', 'scroll', 'wait');
    if (!attachedTab) actions.push('drag', 'sequence');
  }
  if (!readOnly && !compact && !noScreenshots && hasCap('visual')) {
    actions.push('click_at', 'hover_at');
  }
  if (!readOnly && !compact && !noScreenshots && hasCap('visual_grounding')) {
    actions.push('click_visual', 'hover_visual', 'drag_visual');
  }
  if (!noScreenshots && hasCap('visual_grounding')) {
    actions.push('visual_read');
  }
  if (!readOnly && !attachedTab && hasCap('history')) {
    actions.push('history');
  }
  if (!readOnly && !noUploads && hasCap('upload')) {
    actions.push('upload');
  }
  if (!noTabs && hasCap('tabs')) {
    actions.push('tabs');
  }
  if (hasCap('extract')) {
    actions.push('extract');
    if (!attachedTab && !sameOriginOnly) actions.push('read_pages');
  }
  if (hasCap('query_dom')) {
    actions.push('query_dom');
  }
  if (hasCap('script')) {
    actions.push('run_script');
    if (!compact || includeMgmt) actions.push('workflow');
  }
  if (hasCap('network')) {
    actions.push('network');
  }
  if (hasCap('webmcp')) {
    actions.push('webmcp_call');
  }
  if (!compact || includeMgmt) {
    actions.push('playbook');
  }
  if (!noTakeover && hasCap('takeover')) {
    if (!readOnly && !attachedTab) actions.push('fill_credential');
    actions.push('request_user');
  }
  actions.push('close');
  return actions;
}

/**
 * Build a driver-capability-pruned JSON Schema for `browser_use` so models (especially
 * fast/browser subagents) only see actions and parameters valid for the active browser runtime.
 */
export function buildBrowserUseSchema(options?: BuildBrowserUseSchemaOptions): TObject {
  if (!options?.profile && !options?.compact && !options?.omitBrowserTarget) {
    return BrowserUseSchema;
  }
  const actions = getAllowedBrowserActions(options);
  const profile = options?.profile;
  const hasCap = (cap: BrowserRuntimeProfile['capabilities'][number]) => !profile || profile.capabilities.includes(cap);
  const noScreenshots = Boolean(profile?.constraints.includes('no_screenshots'));
  const hasVisual = !noScreenshots && hasCap('visual');
  const hasVisualGrounding = !noScreenshots && hasCap('visual_grounding');
  const hasExtract = hasCap('extract');

  const keepKeys = new Set<BrowserUsePropertyKey>(['sessionId']);
  if (!options?.omitBrowserTarget) keepKeys.add('browserTarget');

  for (const act of actions) {
    for (const key of ACTION_SCHEMA_PROPERTIES[act]) {
      if (key === 'visual' && !hasVisual) continue;
      if ((key === 'x' || key === 'y' || key === 'fromX' || key === 'fromY' || key === 'toX' || key === 'toY') && !hasVisual) continue;
      if ((key === 'target' || key === 'fromTarget' || key === 'toTarget' || key === 'zoom') && !hasVisualGrounding) continue;
      if ((key === 'maxChars' || key === 'beforeHeading') && !hasExtract) continue;
      keepKeys.add(key);
    }
  }

  const properties: Record<string, TSchema> = {
    action: options?.compact
      ? providerEnum(...actions)
      : actions.length === 1 ? Type.Literal(actions[0]!) : Type.Union(actions.map((name) => Type.Literal(name))),
  };
  for (const key of Object.keys(BROWSER_USE_BASE_PROPERTIES) as BrowserUsePropertyKey[]) {
    if (keepKeys.has(key)) {
      properties[key] = BROWSER_USE_BASE_PROPERTIES[key];
    }
  }
  return Type.Object(properties, { additionalProperties: false });
}

const ACTION_FIELDS = {
  observe: ['visual'],
  navigate: ['url', 'maxChars', 'beforeHeading', 'expect'],
  click: ['revision', 'ref', 'expect'],
  click_at: ['x', 'y', 'expect'],
  hover_at: ['x', 'y', 'expect'],
  drag: ['revision', 'fromRef', 'toRef', 'fromX', 'fromY', 'toX', 'toY', 'deltaX', 'deltaY', 'expect'],
  history: ['direction', 'expect'],
  hover: ['revision', 'ref', 'expect'],
  fill: ['revision', 'ref', 'value', 'submit', 'expect'],
  select: ['revision', 'ref', 'value', 'expect'],
  press: ['revision', 'ref', 'key', 'expect'],
  scroll: ['revision', 'ref', 'deltaY', 'expect'],
  wait: ['revision', 'condition', 'value', 'ref', 'timeoutMs'],
  upload: ['revision', 'ref', 'paths', 'expect'],
  tabs: ['operation', 'tabId', 'url'],
  sequence: ['revision', 'steps', 'expect'],
  extract: ['ref', 'query', 'offset', 'maxChars', 'beforeHeading'],
  query_dom: ['selector', 'fields', 'limit'],
  run_script: ['code', 'timeoutMs'],
  network: ['urlIncludes', 'method', 'statusMin', 'statusMax', 'limit', 'includeBody', 'maxBodyChars'],
  webmcp_call: ['toolName', 'args'],
  close: [],
} as const;

export function browserUseInputError(action: string, revision: unknown): string {
  const message = `Invalid parameters for browser action "${action}".`;
  if (isBrowserActionName(action) && ACTION_FIELDS[action].some(field => field === 'revision')
    && (typeof revision !== 'number' || !Number.isFinite(revision))) {
    return `${message} "${action}" requires the numeric revision from the latest observation (including page-level scroll, press, and wait). Call observe for the current session if needed, then retry with that revision.`;
  }
  return message;
}

const SEQUENCE_STEP_FIELDS = {
  click: ['ref', 'expect'],
  hover: ['ref', 'expect'],
  fill: ['ref', 'value', 'submit', 'expect'],
  select: ['ref', 'value', 'expect'],
  press: ['ref', 'key', 'expect'],
  scroll: ['ref', 'deltaY', 'expect'],
} as const;

type BrowserActionName = keyof typeof ACTION_FIELDS;
type SequenceActionName = keyof typeof SEQUENCE_STEP_FIELDS;

/** Decode the provider-facing superset into one exact Browser Control action. */
export function decodeBrowserUseInput(value: unknown): BrowserActionInput | null {
  if (!isRecord(value) || !isBrowserActionName(value.action)) return null;

  const candidate: Record<string, unknown> = { action: value.action };
  copyNonEmptyString(value, candidate, 'sessionId');

  for (const field of ACTION_FIELDS[value.action]) {
    const fieldValue = value[field];
    if (fieldValue === undefined || fieldValue === null) continue;
    if (field === 'expect') {
      const expectation = decodeExpectation(fieldValue);
      if (expectation) candidate.expect = expectation;
    } else if (field === 'steps') {
      if (!Array.isArray(fieldValue)) {
        candidate.steps = fieldValue;
        continue;
      }
      const steps = fieldValue.map(decodeSequenceStep);
      if (steps.some((step) => step === null)) return null;
      candidate.steps = steps;
    } else if ((field === 'ref' || field === 'fromRef' || field === 'toRef' || field === 'tabId' || field === 'url') && fieldValue === '') {
      continue;
    } else {
      candidate[field] = fieldValue;
    }
  }
  if (value.action === 'drag' && typeof value.dragSteps === 'number' && Number.isInteger(value.dragSteps)) {
    candidate.steps = value.dragSteps;
  }
  if (value.action === 'tabs' && candidate.operation === undefined) {
    candidate.operation = 'list';
  }
  if (value.action === 'wait' && candidate.condition === undefined) {
    candidate.condition = typeof candidate.value === 'string' && candidate.value.length > 0
      ? 'text'
      : typeof candidate.ref === 'string' && candidate.ref.length > 0
        ? 'visible'
        : 'page_idle';
  }
  if (value.action === 'wait' && candidate.condition === 'text' && !candidate.value && isRecord(value.expect) && typeof value.expect.textIncludes === 'string' && value.expect.textIncludes.length > 0) {
    candidate.value = value.expect.textIncludes;
  }
  if (value.action === 'wait' && candidate.condition === 'text' && (typeof candidate.value !== 'string' || candidate.value.length === 0)) {
    candidate.condition = 'page_idle';
  }

  return Value.Check(BrowserUseActionSchema, candidate)
    ? candidate as BrowserActionInput
    : null;
}

function decodeSequenceStep(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !isSequenceActionName(value.action)) return null;
  const candidate: Record<string, unknown> = { action: value.action };
  for (const field of SEQUENCE_STEP_FIELDS[value.action]) {
    const fieldValue = value[field];
    if (fieldValue === undefined || fieldValue === null) continue;
    if (field === 'expect') {
      const expectation = decodeExpectation(fieldValue);
      if (expectation) candidate.expect = expectation;
    } else if (field === 'ref' && fieldValue === '') {
      continue;
    } else {
      candidate[field] = fieldValue;
    }
  }
  return candidate;
}

function decodeExpectation(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const expectation: Record<string, unknown> = {};
  for (const field of ['urlIncludes', 'titleIncludes', 'textIncludes', 'ref'] as const) {
    copyNonEmptyString(value, expectation, field);
  }
  if (expectation.ref && (value.state === 'visible' || value.state === 'hidden')) {
    expectation.state = value.state;
  }
  return Object.keys(expectation).length > 0 ? expectation : null;
}

function copyNonEmptyString(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  field: string,
): void {
  const value = source[field];
  if (typeof value === 'string' && value.length > 0) target[field] = value;
}

function isBrowserActionName(value: unknown): value is BrowserActionName {
  return typeof value === 'string' && Object.hasOwn(ACTION_FIELDS, value);
}

function isSequenceActionName(value: unknown): value is SequenceActionName {
  return typeof value === 'string' && Object.hasOwn(SEQUENCE_STEP_FIELDS, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

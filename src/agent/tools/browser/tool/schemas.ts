import type { BrowserActionInput } from '@xopcai/browser-control-contract';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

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

// Compact provider-facing sequence step schema (runtime validation still enforces exact per-action fields via BrowserUseActionSchema).
const ProviderSequenceStep = Type.Object({
  action: Type.Union([
    Type.Literal('click'),
    Type.Literal('hover'),
    Type.Literal('fill'),
    Type.Literal('select'),
    Type.Literal('press'),
    Type.Literal('scroll'),
  ]),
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
export const BrowserUseSchema = Type.Object({
  action: Type.Union([
    Type.Literal('observe'),
    Type.Literal('navigate'),
    Type.Literal('click'),
    Type.Literal('click_at'),
    Type.Literal('click_visual'),
    Type.Literal('hover_at'),
    Type.Literal('hover_visual'),
    Type.Literal('drag'),
    Type.Literal('drag_visual'),
    Type.Literal('visual_read'),
    Type.Literal('history'),
    Type.Literal('hover'),
    Type.Literal('fill'),
    Type.Literal('select'),
    Type.Literal('press'),
    Type.Literal('scroll'),
    Type.Literal('wait'),
    Type.Literal('upload'),
    Type.Literal('tabs'),
    Type.Literal('sequence'),
    Type.Literal('extract'),
    Type.Literal('query_dom'),
    Type.Literal('run_script'),
    Type.Literal('network'),
    Type.Literal('webmcp_call'),
    Type.Literal('workflow'),
    Type.Literal('playbook'),
    Type.Literal('read_pages'),
    Type.Literal('request_user'),
    Type.Literal('close'),
  ]),
  sessionId: SessionId,
  browserTarget: BrowserPreferredTargetSchema,
  revision: Type.Optional(Revision),
  ref: Type.Optional(Ref),
  expect: Type.Optional(ExpectationSchema),
  visual: Type.Optional(Type.Union([Type.Literal('never'), Type.Literal('auto'), Type.Literal('always')])),
  url: Type.Optional(Type.String({ minLength: 1 })),
  urls: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { minItems: 2, maxItems: 8,
    description: '2–8 known URLs on the current site for read_pages, in reading order.' })),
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
  target: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual target description for click_visual or hover_visual.' })),
  fromTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual source description for action="drag_visual".' })),
  toTarget: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Visual destination description for action="drag_visual" (optional if deltaX/deltaY is set).' })),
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
  direction: Type.Optional(Type.Union([Type.Literal('back'), Type.Literal('forward'), Type.Literal('reload')])),
  condition: Type.Optional(Type.Union([
    Type.Literal('page_idle'),
    Type.Literal('text'),
    Type.Literal('visible'),
    Type.Literal('hidden'),
  ])),
  timeoutMs: Type.Optional(Type.Number({ minimum: 100, maximum: 120_000 })),
  paths: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 20 })),
  operation: Type.Optional(Type.Union([
    Type.Literal('list'),
    Type.Literal('create'),
    Type.Literal('activate'),
    Type.Literal('close'),
    Type.Literal('get'),
    Type.Literal('save'),
    Type.Literal('run'),
    Type.Literal('delete'),
  ])),
  tabId: Type.Optional(Type.String()),
  steps: Type.Optional(Type.Array(ProviderSequenceStep, { minItems: 1, maxItems: 10 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  maxChars: ExtractMaxChars,
  beforeHeading: BeforeHeading,
  selector: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'CSS selector for query_dom (e.g. "[role=feed] article", ".product-card").' })),
  fields: Type.Optional(Type.Record(Type.String(), Type.String(), { description: 'Field extractors for query_dom: "." for element text, "subSel" for child text, "subSel@attr" or "@attr" for attributes.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Max matched items returned by query_dom (default 50, max 100) or network (default 10, max 30).' })),
  urlIncludes: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Case-insensitive URL substring filter for action="network".' })),
  method: Type.Optional(Type.String({ minLength: 1, maxLength: 16, description: 'HTTP method filter for action="network" (e.g. GET, POST).' })),
  statusMin: Type.Optional(Type.Integer({ minimum: 100, maximum: 599, description: 'Minimum HTTP status filter for action="network".' })),
  statusMax: Type.Optional(Type.Integer({ minimum: 100, maximum: 599, description: 'Maximum HTTP status filter for action="network".' })),
  includeBody: Type.Optional(Type.Boolean({ description: 'Include redacted JSON/text bodies in action="network" (default true).' })),
  maxBodyChars: Type.Optional(Type.Integer({ minimum: 200, maximum: 16_000, description: 'Per-entry body char cap for action="network" (default 4000).' })),
  code: Type.Optional(Type.String({ minLength: 1, maxLength: 16_000, description: 'Isolated async JS body (NO document/window/fetch). Use browser.* helpers: navigate(url), observe()->{url,title,revision,nodes}, extract({query,offset,maxChars})->{text,hasMore,nextOffset}, queryDom(sel,fields?,limit?)->{items,totalMatched}, network({urlIncludes,method,limit})->{entries,totalBuffered}, mapTabs(urls,{selector,fields,maxChars,concurrency}), visualRead(question), downloads(), click(ref), drag(fromRef,toRef|{deltaX,deltaY}), fill(ref,val,{submit}), select(ref,val), press(key,ref?), scroll(deltaY), wait(cond,opts), history(dir), tabs(op,{tabId,url}); plus persistent `state`, log(...args), sleep(ms), parseUrl(url). Return a JSON value.' })),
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
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'Reason for request_user takeover (login, CAPTCHA, MFA, payment).' })),
}, { additionalProperties: false });

export type BrowserUseInput = Static<typeof BrowserUseSchema>;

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

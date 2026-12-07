import type { BrowserActionInput } from '@xopcai/browser-control-contract';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

const SessionId = Type.Optional(Type.String());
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
const Close = action('close', {});

export const BrowserUseActionSchema = Type.Union([
  Observe,
  Navigate,
  Click,
  ClickAt,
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
    Type.Literal('read_pages'),
    Type.Literal('request_user'),
    Type.Literal('close'),
  ]),
  sessionId: SessionId,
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
  deltaY: Type.Optional(Type.Number()),
  x: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
  y: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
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
  ])),
  tabId: Type.Optional(Type.String()),
  steps: Type.Optional(Type.Array(ProviderSequenceStep, { minItems: 1, maxItems: 10 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  maxChars: ExtractMaxChars,
  beforeHeading: BeforeHeading,
  selector: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'CSS selector for query_dom (e.g. "[role=feed] article", ".product-card").' })),
  fields: Type.Optional(Type.Record(Type.String(), Type.String(), { description: 'Field extractors for query_dom: "." for element text, "subSel" for child text, "subSel@attr" or "@attr" for attributes.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Max matched items returned by query_dom (default 50, max 100).' })),
  code: Type.Optional(Type.String({ minLength: 1, maxLength: 16_000, description: 'Isolated async JS body (NO document/window/fetch). Use browser.* helpers: navigate(url), observe(), extract({query,offset,maxChars})->{text,hasMore,nextOffset}, queryDom(sel,fields?,limit?)->{items,totalMatched}, click(ref), fill(ref,val,{submit}), select(ref,val), scroll(deltaY), wait(cond,opts), history(dir), tabs(op,{tabId,url}); plus persistent `state`, log(...args), sleep(ms), parseUrl(url). Return a JSON value.' })),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 400, description: 'Reason for request_user takeover (login, CAPTCHA, MFA, payment).' })),
}, { additionalProperties: false });

export type BrowserUseInput = Static<typeof BrowserUseSchema>;

const ACTION_FIELDS = {
  observe: ['visual'],
  navigate: ['url', 'maxChars', 'beforeHeading', 'expect'],
  click: ['revision', 'ref', 'expect'],
  click_at: ['x', 'y', 'expect'],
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
    } else if ((field === 'ref' || field === 'tabId' || field === 'url') && fieldValue === '') {
      continue;
    } else {
      candidate[field] = fieldValue;
    }
  }
  if (value.action === 'wait' && candidate.condition === 'text' && !candidate.value && isRecord(value.expect) && typeof value.expect.textIncludes === 'string' && value.expect.textIncludes.length > 0) {
    candidate.value = value.expect.textIncludes;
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

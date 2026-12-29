import { createHash } from 'node:crypto';

const MAX_SCAN_DEPTH = 6;

/** Protocol-level parameter or invocation tags that indicate leaked tool-call serialization. */
const PROTOCOL_MARKUP_RE = /<(?:｜DSML｜|\/｜DSML｜)(?:parameter|invoke|function_calls)\b|<\/?(?:antml:parameter|antml:invoke|arg_key|arg_value|tool_call)\b/i;

/** Generic `<parameter name="foo">` tags when `foo` matches another declared schema property. */
const NAMED_PARAMETER_TAG_RE = /<parameter\s+name=["']([a-zA-Z_][a-zA-Z0-9_-]*)["']\s*>/gi;

export type ToolArgumentMarkupLeakKind = 'swallowed_parameter' | 'orphan_closing_tag';

export interface ToolArgumentMarkupLeakDecision {
  block: boolean;
  kind?: ToolArgumentMarkupLeakKind;
  field?: string;
  swallowedField?: string;
  reason?: string;
}

export interface CheckToolArgumentMarkupLeakParams {
  toolName: string;
  args: unknown;
  declaredProperties?: ReadonlySet<string>;
  confirmedSignatures?: Set<string>;
}

function stableStringify(value: unknown, depth = 0): string {
  if (depth > 8) return '"[max-depth]"';
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item, depth + 1)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key], depth + 1)}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function argumentSignature(toolName: string, args: unknown): string {
  return `${toolName}:${createHash('sha256').update(stableStringify(args)).digest('hex')}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip regions where raw angle-bracket markup is legitimately literal content:
 * fenced code blocks, inline code spans, and XML CDATA sections.
 */
function stripSafeCodeAndCdataRegions(input: string): string {
  if (!input.includes('<')) return input;
  return input
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
}

function inspectStringValue(
  fieldName: string,
  rawValue: string,
  declaredProperties: ReadonlySet<string> | undefined,
): { kind: ToolArgumentMarkupLeakKind; field: string; swallowedField?: string } | null {
  if (!rawValue.includes('<')) return null;
  const cleaned = stripSafeCodeAndCdataRegions(rawValue);
  if (!cleaned.includes('<')) return null;

  // Tier 1: Hard-block explicit tool-call protocol markup leaked into an argument string.
  if (PROTOCOL_MARKUP_RE.test(cleaned)) {
    return { kind: 'swallowed_parameter', field: fieldName };
  }

  // Tier 1b: `<parameter name="otherField">` targeting another declared schema property.
  if (declaredProperties && declaredProperties.size > 1) {
    NAMED_PARAMETER_TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NAMED_PARAMETER_TAG_RE.exec(cleaned)) !== null) {
      const target = match[1];
      if (target && target !== fieldName && declaredProperties.has(target)) {
        return { kind: 'swallowed_parameter', field: fieldName, swallowedField: target };
      }
    }
  }

  // Only perform field-name XML tag checks for valid XML-like property names.
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(fieldName)) {
    return null;
  }

  const escapedField = escapeRegExp(fieldName);
  const closeRe = new RegExp(`</${escapedField}\\s*>`, 'gi');
  const closeMatches = cleaned.match(closeRe);
  if (!closeMatches || closeMatches.length === 0) {
    return null;
  }

  // Only flag closing field tags when they are actually unbalanced (more closes than opens),
  // so legitimate balanced XML/SVG/RSS fragments like `<content>hi</content><path>/a</path>` pass cleanly.
  const openRe = new RegExp(`<${escapedField}(?:\\s[^>]*)?>`, 'gi');
  const openMatches = cleaned.match(openRe);
  const openCount = openMatches ? openMatches.length : 0;
  if (closeMatches.length <= openCount) {
    return null;
  }

  // Tier 1c: Unbalanced closing tag immediately followed by an opening tag for a sibling property.
  if (declaredProperties && declaredProperties.size > 1) {
    for (const sibling of declaredProperties) {
      if (sibling === fieldName || !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(sibling)) continue;
      const siblingTagRe = new RegExp(
        `</${escapedField}\\s*>\\s*<${escapeRegExp(sibling)}(?:\\s[^>]*)?>`,
        'i',
      );
      if (siblingTagRe.test(cleaned)) {
        return { kind: 'swallowed_parameter', field: fieldName, swallowedField: sibling };
      }
    }
  }

  // Tier 2: Unbalanced orphan closing tag matching the field's own name (confirm-once).
  return { kind: 'orphan_closing_tag', field: fieldName };
}

function scanArguments(
  value: unknown,
  declaredProperties: ReadonlySet<string> | undefined,
  depth = 0,
  currentField?: string,
): { kind: ToolArgumentMarkupLeakKind; field: string; swallowedField?: string } | null {
  if (depth > MAX_SCAN_DEPTH || value === null || value === undefined) return null;

  if (typeof value === 'string') {
    if (!currentField) return null;
    return inspectStringValue(currentField, value, depth === 1 ? declaredProperties : undefined);
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const finding = scanArguments(item, undefined, depth + 1, currentField);
      if (finding) return finding;
    }
    return null;
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    let orphanFinding: { kind: ToolArgumentMarkupLeakKind; field: string; swallowedField?: string } | null = null;
    for (const [key, entry] of Object.entries(record)) {
      const finding = scanArguments(entry, depth === 0 ? declaredProperties : undefined, depth + 1, key);
      if (!finding) continue;
      // Prefer hard-blocking swallowed sibling parameters over confirm-once orphan tags.
      if (finding.kind === 'swallowed_parameter') return finding;
      orphanFinding ??= finding;
    }
    return orphanFinding;
  }

  return null;
}

function collectSchemaPropertyNames(schema: unknown, out: Set<string>, depth = 0): void {
  if (depth > 4 || !schema || typeof schema !== 'object') return;
  const rec = schema as Record<string, unknown>;
  if (rec.properties && typeof rec.properties === 'object' && !Array.isArray(rec.properties)) {
    for (const key of Object.keys(rec.properties as Record<string, unknown>)) {
      out.add(key);
    }
  }
  for (const compositeKey of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = rec[compositeKey];
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        collectSchemaPropertyNames(branch, out, depth + 1);
      }
    }
  }
}

/** Extract declared property names from a JSON Schema / TypeBox tool parameter definition (including allOf/anyOf/oneOf). */
export function extractDeclaredToolProperties(parameters: unknown): ReadonlySet<string> | undefined {
  const keys = new Set<string>();
  collectSchemaPropertyNames(parameters, keys);
  return keys.size > 0 ? keys : undefined;
}

/**
 * Guard against leaked XML/DSML tool-call markup inside string tool arguments.
 *
 * Never silently mutates arguments:
 * - Swallowed sibling parameters or leaked protocol markup are hard-blocked with rewrite guidance.
 * - Unbalanced orphan closing tags matching a field's own name require a single exact repeat to confirm.
 */
export function checkToolArgumentMarkupLeak(
  params: CheckToolArgumentMarkupLeakParams,
): ToolArgumentMarkupLeakDecision {
  const finding = scanArguments(params.args, params.declaredProperties);
  if (!finding) return { block: false };

  if (finding.kind === 'swallowed_parameter') {
    const siblingHint = finding.swallowedField
      ? ` (appears to swallow sibling parameter "${finding.swallowedField}")`
      : '';
    return {
      block: true,
      kind: 'swallowed_parameter',
      field: finding.field,
      swallowedField: finding.swallowedField,
      reason: `Tool call rejected: argument "${finding.field}" contains leaked tool-call markup${siblingHint}. Rewrite the tool call with clean JSON arguments without embedded parameter tags (place large free-form text in the final parameter if needed).`,
    };
  }

  const signature = argumentSignature(params.toolName, params.args);
  if (params.confirmedSignatures?.has(signature)) {
    return { block: false };
  }
  params.confirmedSignatures?.add(signature);

  return {
    block: true,
    kind: 'orphan_closing_tag',
    field: finding.field,
    reason: `Tool call paused for confirmation: argument "${finding.field}" contains an unmatched closing tag "</${finding.field}>" that may be leaked tool-call markup. If this closing tag is intentional literal content, repeat the exact same tool call once to confirm; otherwise fix the argument and retry.`,
  };
}

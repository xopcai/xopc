import type { ClarificationQuestion, ClarificationQuestionAnswer } from '@xopcai/gateway-contract';

import type { ExternalDriverTurnContext } from '../types.js';
import { asRecord, type AcpRecord } from './json-rpc-client.js';

const MAX_QUESTIONS_PER_BATCH = 3;
const MAX_CHOICES_PER_QUESTION = 10;
const MAX_HEADER_LENGTH = 24;
const MAX_QUESTION_LENGTH = 1_000;
const MAX_CHOICE_LABEL_LENGTH = 120;
const MAX_CHOICE_DESCRIPTION_LENGTH = 500;
const MAX_ID_LENGTH = 64;
const RECOMMENDED_PREFIX_RE = /^\s*(?:\(recommended\)|\[recommended\])\s*/i;

type ParsedChoice = {
  id: string;
  label: string;
  description?: string;
  rawValue: string | number | boolean;
  recommended: boolean;
};

export type ParsedElicitationField = {
  key: string;
  otherKey?: string;
  valueType: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  question: ClarificationQuestion;
  choices: ParsedChoice[];
};

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function firstNonEmpty(...values: Array<unknown>): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function sanitizeId(raw: string, fallback: string, used: Set<string>): string {
  const base = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_ID_LENGTH) || fallback;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tag = `_${suffix}`;
    candidate = `${base.slice(0, Math.max(1, MAX_ID_LENGTH - tag.length))}${tag}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function clampText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function deriveHeader(questionText: string, fallbackIndex: number): string {
  const normalized = questionText.replace(/\s+/g, ' ').trim();
  if (!normalized) return `Q${fallbackIndex + 1}`;
  const firstClause = normalized
    .split(/[？?。.\n(（:：]/, 1)[0]
    ?.trim();
  const candidate = firstClause && firstClause.length >= 2 ? firstClause : normalized;
  return clampText(candidate, MAX_HEADER_LENGTH);
}

function buildParsedChoice(
  rawValue: string | number | boolean,
  rawTitle: string,
  rawDescription: string,
  index: number,
  usedIds: Set<string>,
): ParsedChoice | undefined {
  const trimmedTitle = rawTitle.trim() || String(rawValue).trim();
  if (!trimmedTitle) return undefined;
  const recommended = RECOMMENDED_PREFIX_RE.test(trimmedTitle);
  const withoutPrefix = recommended
    ? trimmedTitle.replace(RECOMMENDED_PREFIX_RE, '').trim()
    : trimmedTitle;
  const displayText = withoutPrefix || trimmedTitle;
  const id = sanitizeId(String(rawValue), `opt_${index + 1}`, usedIds);
  const truncated = displayText.length > MAX_CHOICE_LABEL_LENGTH;
  const label = clampText(displayText, MAX_CHOICE_LABEL_LENGTH);
  const descriptionText = rawDescription.trim() || (truncated ? displayText : '');
  const description = descriptionText ? clampText(descriptionText, MAX_CHOICE_DESCRIPTION_LENGTH) : undefined;
  return {
    id,
    label,
    ...(description ? { description } : {}),
    rawValue,
    recommended,
  };
}

function parseSchemaChoices(schema: AcpRecord): ParsedChoice[] {
  const usedIds = new Set<string>();
  const choices: ParsedChoice[] = [];

  const titledEntries = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined;
  if (titledEntries) {
    for (const entry of titledEntries) {
      if (choices.length >= MAX_CHOICES_PER_QUESTION) break;
      const rec = asRecord(entry);
      if (!rec) continue;
      const rawValue = rec.const;
      if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') continue;
      const parsed = buildParsedChoice(
        rawValue,
        firstNonEmpty(rec.title, rec.label, String(rawValue)),
        str(rec.description),
        choices.length,
        usedIds,
      );
      if (parsed) choices.push(parsed);
    }
    return choices;
  }

  if (Array.isArray(schema.enum)) {
    const enumNames = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    for (let i = 0; i < schema.enum.length && choices.length < MAX_CHOICES_PER_QUESTION; i += 1) {
      const rawValue = schema.enum[i];
      if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') continue;
      const parsed = buildParsedChoice(
        rawValue,
        firstNonEmpty(enumNames[i], String(rawValue)),
        '',
        choices.length,
        usedIds,
      );
      if (parsed) choices.push(parsed);
    }
  }

  return choices;
}

function resolveSchemaType(typeValue: unknown): string {
  if (typeof typeValue === 'string') return typeValue.toLowerCase();
  if (Array.isArray(typeValue)) {
    const primary = typeValue.find((entry) => typeof entry === 'string' && entry.toLowerCase() !== 'null');
    if (typeof primary === 'string') return primary.toLowerCase();
  }
  return '';
}

function isPlainStringField(schema: AcpRecord): boolean {
  const type = resolveSchemaType(schema.type);
  if (type && type !== 'string') return false;
  return !Array.isArray(schema.oneOf) && !Array.isArray(schema.anyOf) && !Array.isArray(schema.enum);
}

/**
 * Parse an ACP `elicitation/create` form schema into xopc Clarification v2 fields,
 * pairing `${key}_other` write-in fields with their parent choice question.
 */
export function parseAcpElicitationForm(params: AcpRecord): ParsedElicitationField[] {
  const mode = str(params.mode).toLowerCase();
  if (mode && mode !== 'form') return [];

  const requestedSchema = asRecord(params.requestedSchema);
  const properties = asRecord(requestedSchema?.properties);
  if (!properties) return [];

  const entries = Object.entries(properties)
    .map(([key, value]) => [key, asRecord(value)] as const)
    .filter((entry): entry is readonly [string, AcpRecord] => Boolean(entry[1]));
  if (entries.length === 0) return [];

  const propByKey = new Map<string, AcpRecord>(entries);
  const parsedByKey = new Map<string, { rawType: string; isArray: boolean; isBoolean: boolean; rawChoices: ParsedChoice[] }>();
  const pairedOtherKeyByParent = new Map<string, string>();
  const consumedKeys = new Set<string>();

  for (const [key, prop] of entries) {
    const rawType = resolveSchemaType(prop.type);
    const items = asRecord(prop.items);
    const isArray = rawType === 'array' || Boolean(items);
    const isBoolean = rawType === 'boolean';
    const rawChoices = isArray && items
      ? parseSchemaChoices(items)
      : isBoolean
        ? [
            { id: 'true', label: 'Yes', rawValue: true, recommended: prop.default === true },
            { id: 'false', label: 'No', rawValue: false, recommended: prop.default === false },
          ]
        : parseSchemaChoices(prop);
    parsedByKey.set(key, { rawType, isArray, isBoolean, rawChoices });
    if (rawChoices.length >= 2) {
      const candidateOtherKey = `${key}_other`;
      const otherProp = propByKey.get(candidateOtherKey);
      if (otherProp && isPlainStringField(otherProp)) {
        pairedOtherKeyByParent.set(key, candidateOtherKey);
        consumedKeys.add(candidateOtherKey);
      }
    }
  }

  const usedQuestionIds = new Set<string>();
  const fields: ParsedElicitationField[] = [];

  for (const [key, prop] of entries) {
    if (consumedKeys.has(key)) continue;

    const { rawType, isArray, isBoolean, rawChoices } = parsedByKey.get(key)!;
    const hasValidChoices = rawChoices.length >= 2;
    const otherKey = pairedOtherKeyByParent.get(key);

    const questionText = clampText(
      firstNonEmpty(prop.title, prop.description, key, `Question ${fields.length + 1}`),
      MAX_QUESTION_LENGTH,
    );
    const id = sanitizeId(key, `q_${fields.length + 1}`, usedQuestionIds);
    const header = deriveHeader(questionText, fields.length);

    if (hasValidChoices && isArray) {
      const recommendedChoiceIds = rawChoices.filter((c) => c.recommended).map((c) => c.id);
      fields.push({
        key,
        ...(otherKey ? { otherKey } : {}),
        valueType: 'array',
        choices: rawChoices,
        question: {
          id,
          header,
          question: questionText,
          type: 'multi_choice',
          choices: rawChoices.map((c) => ({
            id: c.id,
            label: c.label,
            ...(c.description ? { description: c.description } : {}),
          })),
          ...(recommendedChoiceIds.length > 0 ? { recommendedChoiceIds } : {}),
        },
      });
    } else if (hasValidChoices) {
      const recommendedChoiceId = rawChoices.find((c) => c.recommended)?.id;
      fields.push({
        key,
        ...(otherKey ? { otherKey } : {}),
        valueType: isBoolean ? 'boolean' : 'string',
        choices: rawChoices,
        question: {
          id,
          header,
          question: questionText,
          type: 'single_choice',
          choices: rawChoices.map((c) => ({
            id: c.id,
            label: c.label,
            ...(c.description ? { description: c.description } : {}),
          })),
          ...(recommendedChoiceId ? { recommendedChoiceId } : {}),
        },
      });
    } else {
      const valueType = rawType === 'integer'
        ? 'integer'
        : rawType === 'number'
          ? 'number'
          : 'string';
      fields.push({
        key,
        valueType,
        choices: [],
        question: {
          id,
          header,
          question: questionText,
          type: 'text',
        },
      });
    }
  }

  return fields;
}

function coerceScalarValue(value: string, valueType: ParsedElicitationField['valueType']): string | number | boolean {
  if (valueType === 'integer' || valueType === 'number') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return valueType === 'integer' ? Math.trunc(parsed) : parsed;
    }
  }
  if (valueType === 'boolean') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return value;
}

function applyFieldAnswer(
  content: Record<string, unknown>,
  field: ParsedElicitationField,
  answer: Pick<ClarificationQuestionAnswer, 'choiceId' | 'choiceIds' | 'text'>,
): void {
  const freeText = answer.text?.trim();
  const choiceById = new Map(field.choices.map((c) => [c.id, c]));

  if (field.question.type === 'multi_choice') {
    const selectedValues = (answer.choiceIds ?? [])
      .map((choiceId) => choiceById.get(choiceId)?.rawValue)
      .filter((val): val is string | number | boolean => val !== undefined);
    if (selectedValues.length > 0) {
      content[field.key] = selectedValues;
    }
    if (freeText) {
      if (field.otherKey) {
        content[field.otherKey] = freeText;
      } else if (selectedValues.length === 0) {
        content[field.key] = [freeText];
      }
    }
    return;
  }

  if (field.question.type === 'single_choice') {
    const selected = answer.choiceId ? choiceById.get(answer.choiceId) : undefined;
    if (selected !== undefined) {
      content[field.key] = selected.rawValue;
    }
    if (freeText) {
      if (field.otherKey) {
        content[field.otherKey] = freeText;
      } else if (selected === undefined) {
        content[field.key] = coerceScalarValue(freeText, field.valueType);
      }
    }
    return;
  }

  if (freeText) {
    content[field.key] = coerceScalarValue(freeText, field.valueType);
  }
}

export async function handleAcpElicitationRequest(input: {
  params: AcpRecord;
  requestInteraction: ExternalDriverTurnContext['requestInteraction'];
  allowMultiQuestion: boolean;
}): Promise<AcpRecord> {
  const fields = parseAcpElicitationForm(input.params);
  if (fields.length === 0) {
    return { action: 'decline' };
  }

  const content: Record<string, unknown> = {};
  const promptTitle = str(input.params.message).trim();

  if (input.allowMultiQuestion) {
    for (let offset = 0; offset < fields.length; offset += MAX_QUESTIONS_PER_BATCH) {
      const batch = fields.slice(offset, offset + MAX_QUESTIONS_PER_BATCH);
      const questions = batch.map((field) => field.question);
      const summary = batch.length === 1
        ? batch[0].question.question
        : questions.map((q) => q.header).join(' / ');

      const response = await input.requestInteraction({
        kind: 'question',
        ...(promptTitle ? { title: promptTitle } : {}),
        question: summary,
        questions,
        allowFreeText: true,
      });

      if (response.kind !== 'question' || response.cancelled) {
        return { action: 'cancel' };
      }
      if (response.agentDecide) {
        const remaining = fields.slice(offset);
        const canEncodeAgentDecide = remaining.every(
          (field) => Boolean(field.otherKey) || field.question.type === 'text',
        );
        if (!canEncodeAgentDecide) {
          return { action: 'decline' };
        }
        const guidance = response.text?.trim()
          || 'Use your best judgment and continue without additional user input.';
        for (const field of remaining) {
          content[field.otherKey ?? field.key] = guidance;
        }
        return { action: 'accept', content };
      }

      const answerById = new Map((response.answers ?? []).map((item) => [item.questionId, item]));
      for (const field of batch) {
        const answer = answerById.get(field.question.id);
        if (answer) applyFieldAnswer(content, field, answer);
      }
    }
    return { action: 'accept', content };
  }

  // Fallback for v1-only environments (`XOPC_CLARIFY_MULTI_QUESTION=false`).
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    const choices = field.choices.map((c) => ({
      id: c.id,
      label: c.label,
      ...(c.description ? { description: c.description } : {}),
    }));
    const recommendedChoiceId = field.choices.find((c) => c.recommended)?.id;
    const response = await input.requestInteraction({
      kind: 'question',
      title: field.question.header,
      question: field.question.question,
      ...(choices.length > 0 ? { choices } : {}),
      ...(recommendedChoiceId ? { recommendedChoiceId } : {}),
      allowFreeText: true,
    });
    if (response.kind !== 'question' || response.cancelled) {
      return { action: 'cancel' };
    }
    if (response.agentDecide) {
      const remaining = fields.slice(index);
      const canEncodeAgentDecide = remaining.every(
        (item) => Boolean(item.otherKey) || item.question.type === 'text',
      );
      if (!canEncodeAgentDecide) return { action: 'decline' };
      const guidance = response.text?.trim()
        || 'Use your best judgment and continue without additional user input.';
      for (const item of remaining) {
        content[item.otherKey ?? item.key] = guidance;
      }
      return { action: 'accept', content };
    }
    const matchedChoice = response.choiceId
      ? field.choices.find((c) => c.id === response.choiceId)
      : undefined;
    if (field.question.type === 'multi_choice') {
      applyFieldAnswer(content, field, {
        ...(matchedChoice ? { choiceIds: [matchedChoice.id] } : {}),
        ...(!matchedChoice && response.text ? { text: response.text } : {}),
      });
    } else {
      applyFieldAnswer(content, field, {
        ...(matchedChoice ? { choiceId: matchedChoice.id } : {}),
        ...(!matchedChoice && response.text ? { text: response.text } : {}),
      });
    }
  }

  return { action: 'accept', content };
}

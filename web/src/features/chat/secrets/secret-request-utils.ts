import {
  secretRequestPageUrl,
  type SecretRequestField,
  type SecretRequestResponseResult,
  type SecretRequestStatus,
  type SecretRequestView,
  type SecretSubmissionPayload,
} from '@xopcai/gateway-contract';

import type { ChatMessages } from '@/i18n/messages';

export type SecretRequestLabels = ChatMessages['secretRequest'];

export const ONE_PASSWORD_PROVIDER_ID = 'one_password';

export const ONE_PASSWORD_REFERENCE_PATTERN =
  /^op:\/\/[^/\r\n]+(?:\/[^/\r\n]+){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$/;

export const MAX_SECRET_VALUE_LENGTH = 32_768;

export interface SecretRequestInput {
  /** Field id, or '' for a single-value request without `fields`. */
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
  readonly required: boolean;
  readonly secret: boolean;
}

export type SecretRequestReply =
  | { readonly type: 'save'; readonly values: Readonly<Record<string, string>> }
  | { readonly type: 'reference'; readonly reference: string }
  | { readonly type: 'decline' };

export type SecretRequestDisplayState =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'answered';
      readonly outcome: Exclude<SecretRequestStatus, 'pending'>;
      readonly label: string;
    };

export function secretRequestInputs(
  item: Pick<SecretRequestView, 'label' | 'placeholder' | 'fields'>,
  defaultPlaceholder: string,
): ReadonlyArray<SecretRequestInput> {
  if (!item.fields || item.fields.length === 0) {
    return [
      {
        key: '',
        label: item.label,
        placeholder: item.placeholder ?? defaultPlaceholder,
        required: true,
        secret: true,
      },
    ];
  }
  return item.fields.map((field: SecretRequestField) => ({
    key: field.id,
    label: field.label,
    placeholder: field.placeholder ?? '',
    required: field.required !== false,
    secret: field.secret !== false,
  }));
}

/** Own-key lookup so field ids like `constructor` or `toString` never resolve prototype properties. */
export function secretRequestValue(values: Readonly<Record<string, string>>, key: string): string {
  return Object.hasOwn(values, key) ? (values[key] ?? '') : '';
}

export function canUseSecretReference(
  request: Pick<SecretRequestView, 'supportsReference' | 'fields'>,
): boolean {
  return Boolean(request.supportsReference && !(request.fields && request.fields.length > 0));
}

export function isOnePasswordReference(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) return false;
  return ONE_PASSWORD_REFERENCE_PATTERN.test(trimmed);
}

// Backticks, <angle brackets>, and markdown link targets keep exact text; bare links drop trailing punctuation.
const REASON_LINK =
  /`(https?:\/\/[^`\s]+)`|<(https?:\/\/[^>\s]+)>|\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/[^\s<>"'`[\]]+)/giu;

function trimPunctuation(link: string): string {
  let end = link.length;
  while (end > 0 && '.,;:!?)'.includes(link[end - 1])) {
    const kept = link.slice(0, end);
    if (link[end - 1] === ')' && kept.split('(').length > kept.split(')').length - 1) break;
    end -= 1;
  }
  return link.slice(0, end);
}

function trimEmphasis(link: string, before: string): string {
  const run = /(\*{1,3}|_{1,3})$/u.exec(link)?.[1];
  if (run === undefined) return link;
  const escaped = run.replaceAll('*', '\\*');
  const opener = [...before.matchAll(new RegExp(`(?:^|[\\s(*_])${escaped}(?=\\S|$)`, 'gu'))].at(-1);
  if (opener === undefined) return link;
  const closed = new RegExp(`\\S${escaped}(?:[\\s.,;:!?)]|$)`, 'u').test(
    before.slice(opener.index + opener[0].length),
  );
  return closed ? link : trimPunctuation(link.slice(0, -run.length));
}

export function parseSafeSecretPageUrl(value: unknown): URL | undefined {
  const parsed = secretRequestPageUrl(value);
  if (parsed === undefined) return undefined;
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  return parsed;
}

function reasonLink(reason: string): string | undefined {
  const raw = Array.from(reason.matchAll(REASON_LINK), (match) => {
    const [, ticked, angled, target, bare] = match;
    if (bare === undefined) return ticked ?? angled ?? target ?? '';
    const before = reason.slice(0, match.index);
    let link = trimPunctuation(bare);
    for (let next = trimEmphasis(link, before); next !== link; next = trimEmphasis(link, before)) {
      link = next;
    }
    return link;
  });
  const links = new Set(raw.map((link) => parseSafeSecretPageUrl(link)?.href ?? link));
  return links.size === 1 ? [...links][0] : undefined;
}

/** Accept only http(s) URLs with a non-empty host and no userinfo; prefers explicit `item.url`, else a single distinct URL in `reason`. */
export function secretRequestLink(
  item: Pick<SecretRequestView, 'url' | 'reason'>,
): { href: string; host: string } | null {
  const raw = item.url ?? reasonLink(item.reason);
  if (raw === undefined) return null;
  const parsed = parseSafeSecretPageUrl(raw);
  return parsed === undefined ? null : { href: parsed.href, host: parsed.host };
}

export function secretRequestPrivacyNote(
  item: Pick<SecretRequestView, 'delivery' | 'fields'>,
  labels: Pick<SecretRequestLabels, 'privacyTool' | 'privacyFileOne' | 'privacyFileMany'>,
): string {
  if (item.delivery !== 'file') return labels.privacyTool;
  return item.fields && item.fields.length > 0 ? labels.privacyFileMany : labels.privacyFileOne;
}

export function secretRequestDisplayState(
  item: Pick<SecretRequestView, 'status'>,
  labels: Pick<SecretRequestLabels, 'savedNotice' | 'declinedNotice' | 'cancelledNotice'>,
): SecretRequestDisplayState {
  switch (item.status) {
    case 'pending':
      return { kind: 'pending' };
    case 'saved':
      return { kind: 'answered', outcome: 'saved', label: labels.savedNotice };
    case 'declined':
      return { kind: 'answered', outcome: 'declined', label: labels.declinedNotice };
    case 'cancelled':
      return { kind: 'answered', outcome: 'cancelled', label: labels.cancelledNotice };
  }
}

export function buildSecretSubmissionPayload(
  item: Pick<SecretRequestView, 'label' | 'placeholder' | 'fields' | 'supportsReference'>,
  reply: SecretRequestReply,
): SecretSubmissionPayload | null {
  if (reply.type === 'decline') {
    return { action: 'decline' };
  }
  if (reply.type === 'reference') {
    if (!canUseSecretReference(item)) return null;
    const trimmed = reply.reference.trim();
    if (!isOnePasswordReference(trimmed)) return null;
    return {
      action: 'save',
      reference: {
        provider: ONE_PASSWORD_PROVIDER_ID,
        reference: trimmed,
      },
    };
  }

  const inputs = secretRequestInputs(item, '');
  if (!item.fields || item.fields.length === 0) {
    const val = secretRequestValue(reply.values, '');
    if (val.trim().length === 0 || val.length > MAX_SECRET_VALUE_LENGTH) return null;
    return { action: 'save', value: val };
  }

  const entries: Array<readonly [string, string]> = [];
  for (const input of inputs) {
    const val = secretRequestValue(reply.values, input.key);
    if (val.trim().length === 0) {
      if (input.required) return null;
      continue;
    }
    if (val.length > MAX_SECRET_VALUE_LENGTH) return null;
    entries.push([input.key, val] as const);
  }
  if (entries.length === 0) return null;
  return { action: 'save', values: Object.fromEntries(entries) };
}

export function canSubmitSecretRequest(
  item: Pick<SecretRequestView, 'label' | 'placeholder' | 'fields' | 'supportsReference'>,
  values: Readonly<Record<string, string>>,
  sourceMode: 'direct' | 'one_password',
  reference: string,
): boolean {
  if (sourceMode === 'one_password' && canUseSecretReference(item)) {
    return reference.trim().length > 0;
  }
  return buildSecretSubmissionPayload(item, { type: 'save', values }) !== null;
}

/** Surface only structured server error messages; transport/unexpected failures fall back to generic copy. */
export function secretRequestErrorMessage(
  result: SecretRequestResponseResult | null | undefined,
  fallbackMessage: string,
): string {
  if (
    result &&
    result.ok !== true &&
    typeof result.error?.message === 'string' &&
    result.error.message.trim().length > 0
  ) {
    return result.error.message;
  }
  return fallbackMessage;
}

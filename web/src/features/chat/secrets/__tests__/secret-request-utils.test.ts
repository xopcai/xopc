import type { SecretRequestView } from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { messages } from '@/i18n/messages';

import {
  buildSecretSubmissionPayload,
  canSubmitSecretRequest,
  canUseSecretReference,
  isOnePasswordReference,
  parseSafeSecretPageUrl,
  secretRequestDisplayState,
  secretRequestErrorMessage,
  secretRequestInputs,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestValue,
} from '../secret-request-utils';

const labels = messages('en').chat.secretRequest;

function makeRequest(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    requestId: 'req-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-1',
    label: 'GitHub Token',
    reason: 'Needed to push the branch.',
    delivery: 'tool',
    status: 'pending',
    supportsReference: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('secretRequestLink', () => {
  it('accepts explicit http(s) URLs with a non-empty host', () => {
    expect(secretRequestLink(makeRequest({ url: 'https://github.com/settings/tokens' }))).toEqual({
      href: 'https://github.com/settings/tokens',
      host: 'github.com',
    });
    expect(secretRequestLink(makeRequest({ url: 'http://localhost:8080/auth' }))).toEqual({
      href: 'http://localhost:8080/auth',
      host: 'localhost:8080',
    });
  });

  it('rejects non-http(s) schemes, empty hosts, and URL userinfo', () => {
    expect(secretRequestLink(makeRequest({ url: 'javascript:alert(1)' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'data:text/html,<script>' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'file:///etc/passwd' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'https://' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'https://user:pass@example.com/login' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'https://user@example.com/login' }))).toBeNull();
    expect(secretRequestLink(makeRequest({ url: 'https://:pass@example.com/login' }))).toBeNull();
    expect(parseSafeSecretPageUrl('https://user:pass@example.com/login')).toBeUndefined();
    expect(
      secretRequestLink(
        makeRequest({ reason: 'Sign in at https://user:pass@example.com/login first.' }),
      ),
    ).toBeNull();
    expect(
      secretRequestLink(
        makeRequest({
          reason: 'Visit https://user:pass@example.com/login or https://example.com/login.',
        }),
      ),
    ).toBeNull();
  });

  it('falls back to a single distinct http(s) URL inside reason and ignores punctuation/emphasis', () => {
    expect(
      secretRequestLink(
        makeRequest({ reason: 'Create a token at **https://example.com/keys**.' }),
      ),
    ).toEqual({
      href: 'https://example.com/keys',
      host: 'example.com',
    });

    expect(
      secretRequestLink(
        makeRequest({
          reason: 'Compare https://a.example.com and https://b.example.com first.',
        }),
      ),
    ).toBeNull();
  });
});

describe('secretRequestValue', () => {
  it('reads own properties only so prototype names like constructor stay safe', () => {
    const empty: Record<string, string> = {};
    expect(secretRequestValue(empty, 'constructor')).toBe('');
    expect(secretRequestValue(empty, 'toString')).toBe('');

    const populated = { constructor: 'real-secret' };
    expect(secretRequestValue(populated, 'constructor')).toBe('real-secret');
  });
});

describe('secretRequestInputs & submission builders', () => {
  it('handles single-value request defaults and non-blank enforcement', () => {
    const req = makeRequest();
    expect(secretRequestInputs(req, labels.defaultPlaceholder)).toEqual([
      {
        key: '',
        label: 'GitHub Token',
        placeholder: labels.defaultPlaceholder,
        required: true,
        secret: true,
      },
    ]);

    expect(buildSecretSubmissionPayload(req, { type: 'save', values: { '': '   ' } })).toBeNull();
    expect(buildSecretSubmissionPayload(req, { type: 'save', values: { '': 'ghp_123' } })).toEqual({
      action: 'save',
      value: 'ghp_123',
    });
    expect(buildSecretSubmissionPayload(req, { type: 'decline' })).toEqual({ action: 'decline' });
  });

  it('handles multi-field requests with required/secret defaults and optional blank omission', () => {
    const req = makeRequest({
      supportsReference: true,
      fields: [
        { id: 'username', label: 'Username', secret: false },
        { id: 'constructor', label: 'API Key' },
        { id: 'org', label: 'Organization', required: false, secret: false },
      ],
    });

    expect(canUseSecretReference(req)).toBe(false);
    expect(secretRequestInputs(req, labels.defaultPlaceholder)).toEqual([
      { key: 'username', label: 'Username', placeholder: '', required: true, secret: false },
      { key: 'constructor', label: 'API Key', placeholder: '', required: true, secret: true },
      { key: 'org', label: 'Organization', placeholder: '', required: false, secret: false },
    ]);

    expect(
      buildSecretSubmissionPayload(req, {
        type: 'save',
        values: { username: 'alice', constructor: 'sec_99', org: '   ' },
      }),
    ).toEqual({
      action: 'save',
      values: { username: 'alice', constructor: 'sec_99' },
    });

    expect(
      buildSecretSubmissionPayload(req, {
        type: 'save',
        values: { username: 'alice', org: 'acme' },
      }),
    ).toBeNull();

    expect(
      buildSecretSubmissionPayload(req, {
        type: 'reference',
        reference: 'op://vault/item/field',
      }),
    ).toBeNull();
  });

  it('gates reference mode strictly to supportsReference && !fields?.length', () => {
    const singleWithRef = makeRequest({ supportsReference: true });
    expect(canUseSecretReference(singleWithRef)).toBe(true);
    expect(isOnePasswordReference('op://Work/API/token')).toBe(true);
    expect(isOnePasswordReference('op://Work/API/section/token?attribute=otp')).toBe(true);
    expect(isOnePasswordReference('op://Work/OnlyTwo')).toBe(false);
    expect(isOnePasswordReference('not-a-ref')).toBe(false);

    expect(
      buildSecretSubmissionPayload(singleWithRef, {
        type: 'reference',
        reference: '  op://Work/API/token  ',
      }),
    ).toEqual({
      action: 'save',
      reference: { provider: 'one_password', reference: 'op://Work/API/token' },
    });

    expect(canSubmitSecretRequest(singleWithRef, {}, 'one_password', 'op://Work/API/token')).toBe(
      true,
    );
    expect(canSubmitSecretRequest(singleWithRef, {}, 'one_password', '   ')).toBe(false);
  });
});

describe('secretRequestPrivacyNote, displayState, and error formatting', () => {
  it('returns exact tool and 24h file privacy notices', () => {
    expect(secretRequestPrivacyNote(makeRequest({ delivery: 'tool' }), labels)).toBe(
      labels.privacyTool,
    );
    expect(secretRequestPrivacyNote(makeRequest({ delivery: 'file' }), labels)).toBe(
      labels.privacyFileOne,
    );
    expect(
      secretRequestPrivacyNote(
        makeRequest({ delivery: 'file', fields: [{ id: 'a', label: 'A' }] }),
        labels,
      ),
    ).toBe(labels.privacyFileMany);
  });

  it('maps statuses to display states', () => {
    expect(secretRequestDisplayState(makeRequest({ status: 'pending' }), labels)).toEqual({
      kind: 'pending',
    });
    expect(secretRequestDisplayState(makeRequest({ status: 'saved' }), labels)).toEqual({
      kind: 'answered',
      outcome: 'saved',
      label: labels.savedNotice,
    });
    expect(secretRequestDisplayState(makeRequest({ status: 'declined' }), labels)).toEqual({
      kind: 'answered',
      outcome: 'declined',
      label: labels.declinedNotice,
    });
    expect(secretRequestDisplayState(makeRequest({ status: 'cancelled' }), labels)).toEqual({
      kind: 'answered',
      outcome: 'cancelled',
      label: labels.cancelledNotice,
    });
  });

  it('extracts structured server error messages and falls back safely', () => {
    expect(
      secretRequestErrorMessage(
        { ok: false, error: { code: 'reference_unreadable', message: 'Unlock 1Password' } },
        labels.genericSubmitError,
      ),
    ).toBe('Unlock 1Password');
    expect(secretRequestErrorMessage(null, labels.genericSubmitError)).toBe(
      labels.genericSubmitError,
    );
  });
});

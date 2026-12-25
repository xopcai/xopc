import { createHmac } from 'node:crypto';

export const SECRET_REF_PREFIX = 'secret-ref:';
export const SECRET_REF_PATTERN = /^secret-ref:[0-9a-f]{32}$/;
export const SECRET_REF_TTL_MS = 24 * 60 * 60 * 1000;
export const STORE_FILE_NAME_PATTERN = /^(secret-request-[0-9a-f]{32})\.bin$/;
export const DELIVERY_FILE_NAME_PATTERN = /^([0-9a-f]{32})(\.partial)?$/;

export type SecretRef = `secret-ref:${string}`;

export function isValidSecretRef(value: string): value is SecretRef {
  return SECRET_REF_PATTERN.test(value);
}

export function deriveSecretRef(input: {
  salt: Buffer;
  conversationId: string;
  requestId: string;
  fieldId?: string;
}): SecretRef {
  const key = input.salt.toString('hex');
  const message =
    input.fieldId !== undefined
      ? `${input.conversationId}\u0000${input.requestId}\u0000${input.fieldId}`
      : `${input.conversationId}\u0000${input.requestId}`;
  const digest = createHmac('sha256', key).update(message).digest('hex');
  return `${SECRET_REF_PREFIX}${digest.slice(0, 32)}` as SecretRef;
}

export function secretRefHex(ref: string): string {
  if (!isValidSecretRef(ref)) {
    throw new Error('Invalid secret reference handle');
  }
  return ref.slice(SECRET_REF_PREFIX.length);
}

export function secretStoreName(ref: string): string {
  return `secret-request-${secretRefHex(ref)}`;
}

export function secretFileBasename(ref: string): string {
  return secretRefHex(ref);
}

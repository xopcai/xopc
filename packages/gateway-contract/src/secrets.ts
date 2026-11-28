import { z } from 'zod';

export const secretRequestDeliverySchema = z.enum(['tool', 'file']);
export type SecretRequestDelivery = z.infer<typeof secretRequestDeliverySchema>;

export const secretRequestStatusSchema = z.enum(['pending', 'saved', 'declined', 'cancelled']);
export type SecretRequestStatus = z.infer<typeof secretRequestStatusSchema>;

export const secretRequestFieldSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(200),
  placeholder: z.string().trim().min(1).max(200).optional(),
  required: z.boolean().optional(),
  secret: z.boolean().optional(),
}).strict();
export type SecretRequestField = z.infer<typeof secretRequestFieldSchema>;

export const secretProviderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'Invalid secret provider id');
export type SecretProviderId = z.infer<typeof secretProviderIdSchema>;

export const secretReferencePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .regex(/^[^\r\n]+$/, 'Secret reference must be a single line');
export type SecretReferencePath = z.infer<typeof secretReferencePathSchema>;

export const secretReferenceSchema = z.object({
  provider: secretProviderIdSchema,
  reference: secretReferencePathSchema,
}).strict();
export type SecretReference = z.infer<typeof secretReferenceSchema>;

/** Accept only http: or https: URLs with a non-empty host. */
export function secretRequestPageUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host !== '') {
      return parsed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export const secretRequestViewSchema = z.object({
  requestId: z.string().min(1),
  conversationId: z.string().min(1),
  runId: z.string().min(1),
  toolCallId: z.string().min(1),
  label: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(1000),
  url: z
    .string()
    .max(2048)
    .refine((val) => secretRequestPageUrl(val) !== undefined, {
      message: 'url must be a valid http(s) URL with a non-empty host',
    })
    .optional(),
  placeholder: z.string().trim().min(1).max(200).optional(),
  delivery: secretRequestDeliverySchema,
  fields: z.array(secretRequestFieldSchema).min(1).max(8).optional(),
  status: secretRequestStatusSchema,
  /**
   * Server provider availability hint on shared realtime `secret_request` broadcasts.
   * Authoritative per-caller capability is masked on `GET /api/sessions/:conversationId/secret-requests`
   * (`gateway.admin` scope), and `POST /api/secret-requests/:id/responses` enforces `403 forbidden`.
   */
  supportsReference: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().optional(),
}).strict();
export type SecretRequestView = z.infer<typeof secretRequestViewSchema>;

const nonBlankSecretValueSchema = z
  .string()
  .min(1)
  .max(32_768)
  .refine((val) => val.trim().length > 0, 'Secret value must not be empty');

export const secretSubmissionPayloadSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    value: nonBlankSecretValueSchema.optional(),
    values: z.record(z.string().min(1).max(64), nonBlankSecretValueSchema).optional(),
    reference: secretReferenceSchema.optional(),
  }).strict(),
  z.object({
    action: z.literal('decline'),
  }).strict(),
]).superRefine((data, ctx) => {
  if (data.action !== 'save') return;
  const modes = [
    data.value !== undefined ? 1 : 0,
    data.values !== undefined ? 1 : 0,
    data.reference !== undefined ? 1 : 0,
  ].reduce((a, b) => a + b, 0);
  if (modes !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Save action requires exactly one of value, values, or reference.',
    });
  }
});
export type SecretSubmissionPayload = z.infer<typeof secretSubmissionPayloadSchema>;

export const secretRequestErrorCodeSchema = z.enum([
  'not_found',
  'already_answered',
  'fields_mismatch',
  'agent_stopped',
  'store_failed',
  'reference_unreadable',
  'record_failed',
  'invalid_ref',
  'read_failed',
  'ref_unavailable',
  'ref_expired',
  'consume_failed',
  'not_a_file_request',
  'forbidden',
  'bad_request',
]);
export type SecretRequestErrorCode = z.infer<typeof secretRequestErrorCodeSchema>;

export const secretRequestErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
}).strict();
export type SecretRequestErrorBody = z.infer<typeof secretRequestErrorSchema>;

export const secretRequestsListResponseSchema = z.object({
  requests: z.array(secretRequestViewSchema),
}).strict();
export type SecretRequestsListResponse = z.infer<typeof secretRequestsListResponseSchema>;

export const secretRequestResponseSuccessSchema = z.object({
  ok: z.literal(true),
  request: secretRequestViewSchema,
}).strict();

export const secretRequestResponseErrorSchema = z.object({
  ok: z.literal(false).optional(),
  error: secretRequestErrorSchema,
}).strict();

export const secretRequestResponseResultSchema = z.union([
  secretRequestResponseSuccessSchema,
  secretRequestResponseErrorSchema,
]);
export type SecretRequestResponseResult = z.infer<typeof secretRequestResponseResultSchema>;

export function secretRequestReferenceFailureMessage(providerLabel: string): string {
  return `Could not read the secret from the secret provider "${providerLabel}". Unlock it and try again, or enter the value.`;
}

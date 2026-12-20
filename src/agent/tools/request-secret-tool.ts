import {
  secretRequestPageUrl,
  type SecretRequestDelivery,
  type SecretRequestField,
} from '@xopcai/gateway-contract';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

const FIELD_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

const RequestSecretFieldSchema = Type.Object(
  {
    id: Type.String({
      description: 'Identifier for this field (1–32 chars, letters/digits/underscore, starts with letter).',
    }),
    label: Type.String({
      minLength: 1,
      maxLength: 200,
      description: 'Human-readable label for the field.',
    }),
    placeholder: Type.Optional(Type.String({ maxLength: 200 })),
    required: Type.Optional(Type.Boolean()),
    secret: Type.Optional(Type.Boolean({ description: 'Whether to mask input in UI (defaults to true).' })),
  },
  { additionalProperties: false },
);

const RequestSecretSchema = Type.Object(
  {
    label: Type.String({
      minLength: 1,
      maxLength: 200,
      description: 'Short title for the requested secret (e.g. "OpenAI API Key").',
    }),
    reason: Type.String({
      minLength: 1,
      maxLength: 1000,
      description: 'Why this secret is needed for the current task.',
    }),
    url: Type.Optional(
      Type.String({
        maxLength: 2048,
        description: 'Optional http(s) URL where the user can obtain or manage the secret.',
      }),
    ),
    placeholder: Type.Optional(Type.String({ maxLength: 200 })),
    delivery: Type.Optional(
      Type.Union([Type.Literal('tool'), Type.Literal('file')], {
        description: "Use 'tool' for one-use secret-ref handles (single value or multi-field 'fields', e.g. for browser_use), or 'file' for 24h private 0600 file paths (e.g. for CLI/shell commands). Defaults to 'tool' for single values and 'file' for multi-field requests when omitted.",
      }),
    ),
    fields: Type.Optional(
      Type.Array(RequestSecretFieldSchema, {
        minItems: 1,
        maxItems: 8,
        description: "Optional 1–8 structured fields (supports delivery='tool' for per-field secret-ref handles or delivery='file' for private files).",
      }),
    ),
    supportsReference: Type.Optional(Type.Boolean()),
    value: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Optional already-pasted secret value (only valid with delivery='file' and no fields).",
      }),
    ),
  },
  { additionalProperties: false },
);

export type RequestSecretPayload = {
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: SecretRequestDelivery;
  fields?: SecretRequestField[];
  supportsReference?: boolean;
};

export type RequestSecretResult =
  | { status: 'saved'; ref?: string; refs?: Record<string, string>; file?: string; files?: Record<string, string> }
  | { status: 'declined' | 'cancelled' | 'timed_out'; note?: string }
  | { status: 'waiting'; requestId: string; expiresAt?: number };

export type GatewaySecretRequestFn = (
  context: { conversationId: string; runId: string; toolCallId: string },
  request: RequestSecretPayload,
) => Promise<RequestSecretResult>;

export interface RequestSecretToolDeps {
  resolveRequestSecret: (
    toolCallId: string,
  ) => ((request: RequestSecretPayload) => Promise<RequestSecretResult>) | null;
  savePastedSecret?: (
    toolCallId: string,
    input: { label: string; value: string },
  ) => Promise<{ file: string }>;
}

function waitForAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

type RequestSecretParams = {
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery?: SecretRequestDelivery;
  fields?: SecretRequestField[];
  supportsReference?: boolean;
  value?: string;
};

export function createRequestSecretTool(deps: RequestSecretToolDeps): AgentTool {
  return {
    name: 'request_secret',
    label: '🔐 Request Secret',
    description:
      'Request a secret (API key, token, password, or multi-field credentials/form inputs) securely from the user via a dedicated Secret Request Card.\n\n' +
      'SECURITY RULES:\n' +
      '- Never ask the user to paste secrets or passwords into normal chat messages.\n' +
      '- Never echo or persist secret values in tool arguments, summaries, or responses.\n' +
      "- Use delivery='tool' to receive one-use secret-ref handle(s) for tool arguments (including browser_use fill/sequence and delegated browser subagents; supports both single values and multi-field 'fields'), or delivery='file' to deliver to 24-hour owner-only (0600) private file(s) for CLI/shell commands.\n" +
      "- For website credentials/forms, pass the page's http(s) url so browser injection is bound to that origin, and set secret=false on non-sensitive companion fields (e.g. name, email, phone) inside the same multi-field card.\n" +
      '- After calling request_secret, keep your chat reply to 1–2 short sentences inviting the user to submit in the card; do not repeat card fields or make unverified storage guarantees.',
    parameters: RequestSecretSchema,
    supportsParallel: false,
    executionMode: 'sequential',
    idempotent: false,

    async execute(
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const p = (params ?? {}) as RequestSecretParams;
      const label = typeof p.label === 'string' ? p.label.trim() : '';
      const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
      if (!label || !reason) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'label and reason must be non-empty.' }) }],
          details: { error: 'invalid_request' },
        };
      }

      let normalizedUrl: string | undefined;
      if (p.url !== undefined) {
        const parsed = secretRequestPageUrl(p.url);
        if (!parsed) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'url must be a valid http(s) URL with a non-empty host.' }) }],
            details: { error: 'invalid_request' },
          };
        }
        normalizedUrl = parsed.toString();
      }

      let normalizedFields: SecretRequestField[] | undefined;
      if (p.fields !== undefined) {
        if (p.value !== undefined) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'fields cannot be combined with value.' }) }],
            details: { error: 'invalid_request' },
          };
        }
        if (!Array.isArray(p.fields) || p.fields.length === 0 || p.fields.length > 8) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'fields must contain 1 to 8 items.' }) }],
            details: { error: 'invalid_request' },
          };
        }
        const seen = new Set<string>();
        normalizedFields = [];
        for (const field of p.fields) {
          const id = typeof field.id === 'string' ? field.id.trim() : '';
          const fieldLabel = typeof field.label === 'string' ? field.label.trim() : '';
          if (!FIELD_ID_PATTERN.test(id) || !fieldLabel || seen.has(id)) {
            return {
              content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'Each field requires a unique valid id and non-empty label.' }) }],
              details: { error: 'invalid_request' },
            };
          }
          seen.add(id);
          normalizedFields.push({
            id,
            label: fieldLabel,
            ...(typeof field.placeholder === 'string' && field.placeholder.trim()
              ? { placeholder: field.placeholder.trim() }
              : {}),
            ...(field.required !== undefined ? { required: field.required } : {}),
            ...(field.secret !== undefined ? { secret: field.secret } : {}),
          });
        }
      }

      if (p.value !== undefined) {
        if (p.delivery === 'tool') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: "value cannot be combined with delivery='tool'." }) }],
            details: { error: 'invalid_request' },
          };
        }
        if (typeof p.value !== 'string' || p.value.length === 0) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_request', message: 'value must be non-empty.' }) }],
            details: { error: 'invalid_request' },
          };
        }
        if (!deps.savePastedSecret) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: 'unavailable', message: 'Direct pasted secret staging is not available in this environment.' }) }],
            details: { error: 'unavailable' },
          };
        }
        try {
          const saved = await Promise.race([
            deps.savePastedSecret(toolCallId, { label, value: p.value }),
            waitForAbort(signal),
          ]);
          return {
            content: [{ type: 'text', text: JSON.stringify({ status: 'saved', file: saved.file }) }],
            details: { status: 'saved', file: saved.file },
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: 'text', text: JSON.stringify({ status: message === 'aborted' ? 'cancelled' : 'error', message }) }],
            details: { status: message === 'aborted' ? 'cancelled' : 'error' },
          };
        }
      }

      const requestSecret = deps.resolveRequestSecret(toolCallId);
      if (!requestSecret) {
        return {
          content: [
            {
              type: 'text',
              text: 'Secret requests are not available in this environment. Explain what credential is needed without asking the user to paste secrets into plain chat.',
            },
          ],
          details: { status: 'unavailable' },
        };
      }

      const delivery: SecretRequestDelivery = p.delivery ?? (normalizedFields ? 'file' : 'tool');
      const payload: RequestSecretPayload = {
        label,
        reason,
        ...(normalizedUrl ? { url: normalizedUrl } : {}),
        ...(typeof p.placeholder === 'string' && p.placeholder.trim()
          ? { placeholder: p.placeholder.trim() }
          : {}),
        delivery,
        ...(normalizedFields ? { fields: normalizedFields } : {}),
        ...(p.supportsReference !== undefined ? { supportsReference: p.supportsReference } : {}),
      };

      try {
        const result = await Promise.race([requestSecret(payload), waitForAbort(signal)]);
        if (result.status === 'waiting') {
          return {
            content: [
              {
                type: 'text',
                text: 'Waiting for the user to provide the requested secret. End the current run now.',
              },
            ],
            details: {
              status: 'waiting',
              requestId: result.requestId,
              ...(result.expiresAt !== undefined ? { expiresAt: result.expiresAt } : {}),
            },
          };
        }
        if (result.status === 'saved') {
          const safeResult = {
            status: 'saved' as const,
            ...(result.ref ? { secretRef: result.ref } : {}),
            ...(result.refs ? { secretRefs: result.refs } : {}),
            ...(result.file ? { file: result.file } : {}),
            ...(result.files ? { files: result.files } : {}),
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(safeResult) }],
            details: safeResult,
          };
        }
        const unsaved = {
          status: result.status,
          ...(result.note ? { note: result.note } : {}),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(unsaved) }],
          details: unsaved,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === 'aborted') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ status: 'cancelled' }) }],
            details: { status: 'cancelled' },
          };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ status: 'error', message }) }],
          details: { status: 'error', message },
        };
      }
    },
  } as AgentTool;
}

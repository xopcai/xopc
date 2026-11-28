import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SecretRequestFieldView {
  readonly id: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly required?: boolean;
}

export type SecretRequestDelivery = 'tool' | 'file';
export type SecretRequestStatus = 'pending' | 'saved' | 'declined' | 'cancelled';

export interface SecretRequestView {
  readonly requestId: string;
  readonly conversationId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly label: string;
  readonly reason: string;
  readonly url?: string;
  readonly placeholder?: string;
  readonly delivery: SecretRequestDelivery;
  readonly fields?: readonly SecretRequestFieldView[];
  readonly status: SecretRequestStatus;
  readonly supportsReference: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number;
}

export type SecretRequestResponseBody =
  | {
      readonly action: 'save';
      readonly value?: string;
      readonly values?: Readonly<Record<string, string>>;
      readonly reference?: { readonly provider: string; readonly reference: string };
    }
  | { readonly action: 'decline' };

const VALID_DELIVERIES = new Set<string>(['tool', 'file']);
const VALID_STATUSES = new Set<string>(['pending', 'saved', 'declined', 'cancelled']);
const FORBIDDEN_SECRET_KEYS = new Set(['value', 'values', 'secret', 'secrets', 'secretValue', 'reference', 'rawReference']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateSecretRequestView(
  raw: unknown,
): { readonly ok: true; readonly value: SecretRequestView } | { readonly ok: false; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: ['SecretRequestView must be an object'] };
  }

  for (const key of ['requestId', 'conversationId', 'runId', 'toolCallId', 'label', 'reason'] as const) {
    if (!isNonEmptyString(raw[key])) {
      errors.push(`Missing or empty string field: ${key}`);
    }
  }

  if (typeof raw.delivery !== 'string' || !VALID_DELIVERIES.has(raw.delivery)) {
    errors.push(`Invalid delivery: ${String(raw.delivery)}`);
  }

  if (typeof raw.status !== 'string' || !VALID_STATUSES.has(raw.status)) {
    errors.push(`Invalid status: ${String(raw.status)}`);
  }

  if (typeof raw.supportsReference !== 'boolean') {
    errors.push('supportsReference must be a boolean');
  }

  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) {
    errors.push('createdAt must be a finite number');
  }

  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) {
    errors.push('updatedAt must be a finite number');
  }

  if (raw.expiresAt !== undefined && (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt))) {
    errors.push('expiresAt must be a finite number when present');
  }

  if (raw.url !== undefined && typeof raw.url !== 'string') {
    errors.push('url must be a string when present');
  }

  if (raw.placeholder !== undefined && typeof raw.placeholder !== 'string') {
    errors.push('placeholder must be a string when present');
  }

  if (raw.fields !== undefined) {
    if (!Array.isArray(raw.fields)) {
      errors.push('fields must be an array when present');
    } else {
      raw.fields.forEach((field, index) => {
        if (!isRecord(field)) {
          errors.push(`fields[${index}] must be an object`);
          return;
        }
        if (!isNonEmptyString(field.id)) errors.push(`fields[${index}].id must be a non-empty string`);
        if (!isNonEmptyString(field.label)) errors.push(`fields[${index}].label must be a non-empty string`);
        if (field.placeholder !== undefined && typeof field.placeholder !== 'string') {
          errors.push(`fields[${index}].placeholder must be a string`);
        }
        if (field.required !== undefined && typeof field.required !== 'boolean') {
          errors.push(`fields[${index}].required must be a boolean`);
        }
      });
    }
  }

  for (const forbidden of FORBIDDEN_SECRET_KEYS) {
    if (forbidden in raw && raw[forbidden] !== undefined) {
      errors.push(`SecretRequestView must not expose secret/reference field "${forbidden}"`);
    }
  }

  const serialized = JSON.stringify(raw);
  if (serialized.includes('op://')) {
    errors.push('SecretRequestView must not contain raw op:// password manager references');
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: raw as unknown as SecretRequestView };
}

export function assertZeroCanaryLeak(
  surfaceName: string,
  payload: unknown,
  canaries: readonly string[],
): void {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload) ?? '';
  for (const canary of canaries) {
    if (!canary) continue;
    if (serialized.includes(canary)) {
      throw new Error(`Canary secret leaked on surface "${surfaceName}": matched "${canary.slice(0, 4)}..."`);
    }
  }
}

export const SECRET_REQUEST_PARITY_FIXTURES: readonly SecretRequestView[] = [
  {
    requestId: 'sec-req-tool-1',
    conversationId: '00000000-0000-4000-8000-000000000101',
    runId: 'run-sec-1',
    toolCallId: 'tc-sec-1',
    label: 'OpenAI API Key',
    reason: 'Required to verify API connectivity.',
    url: 'https://platform.openai.com/api-keys',
    placeholder: 'sk-...',
    delivery: 'tool',
    status: 'pending',
    supportsReference: true,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
  {
    requestId: 'sec-req-file-2',
    conversationId: '00000000-0000-4000-8000-000000000102',
    runId: 'run-sec-2',
    toolCallId: 'tc-sec-2',
    label: 'Service Credentials',
    reason: 'Writes a 24-hour temporary credentials file for the build script.',
    delivery: 'file',
    fields: [
      { id: 'username', label: 'Username', required: true },
      { id: 'token', label: 'Access Token', placeholder: 'tok-...', required: true },
    ],
    status: 'pending',
    supportsReference: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    expiresAt: 1_700_086_400_000,
  },
];

export const CONNECTION_SM_SPEC = {
  phases: ['available', 'offline', 'connecting', 'backoff', 'connected', 'blocked'] as const,
  connectingSubstages: ['preparing', 'opening', 'synchronizing'] as const,
  syncStates: ['empty', 'cached', 'synchronizing', 'live'] as const,
  probeTimeoutsMs: {
    applicationActive: 15_000,
    retryOrNetworkOrLanProbe: 3_000,
    applicationActiveLong: 1_500,
    silentSocketHost: 500,
  },
  stableResetMs: 30_000,
  maxBackoffCeilingMs: 300_000,
  firstEstablishedDropMaxMs: 250,
} as const;

export function computeExpectedBackoffBounds(
  failureCount: number,
  wasEstablishedFirstDrop = false,
): { readonly minMs: number; readonly maxMs: number } {
  if (wasEstablishedFirstDrop && failureCount === 0) {
    return { minMs: 125, maxMs: 250 };
  }
  const exponent = Math.min(30, Math.max(0, Math.floor(failureCount)) + 1);
  const ceiling = Math.min(CONNECTION_SM_SPEC.maxBackoffCeilingMs, 1_000 * 2 ** exponent);
  return {
    minMs: Math.round(ceiling * 0.5),
    maxMs: ceiling,
  };
}

export interface ConnectionParityVector {
  readonly id: string;
  readonly description: string;
  readonly invariant:
    | 'single-retry-owner'
    | 'probe-before-reconnect'
    | 'http-failure-isolation'
    | 'transport-vs-sync-separation'
    | 'atomic-cursor-commit'
    | 'blocked-close-codes';
}

export const CONNECTION_PARITY_VECTORS: readonly ConnectionParityVector[] = [
  {
    id: 'single-retry-owner',
    description: 'Only the transport supervisor owns WebSocket reconnect timers and retry backoff',
    invariant: 'single-retry-owner',
  },
  {
    id: 'probe-healthy-keepalive',
    description: 'Foreground/network wakeup probes existing WS via realtime.ping and preserves socket on pong',
    invariant: 'probe-before-reconnect',
  },
  {
    id: 'probe-blackhole-replace',
    description: 'Silent-socket blackhole triggers probe timeout and replaces WS cleanly',
    invariant: 'probe-before-reconnect',
  },
  {
    id: 'http-500-isolation',
    description: 'HTTP 500 on /api/realtime/tickets or /api/health never closes a healthy live WS',
    invariant: 'http-failure-isolation',
  },
  {
    id: 'sync-state-separation',
    description: 'Transport stays connected while per-topic sync transitions synchronizing <-> live/cached/empty',
    invariant: 'transport-vs-sync-separation',
  },
  {
    id: 'atomic-cursor-guard',
    description: 'Topic cursor does not advance when event application throws or owner generation is stale',
    invariant: 'atomic-cursor-commit',
  },
  {
    id: 'blocked-4401-4409',
    description: 'Close codes 4401/4409 transition transport to blocked/error without retry storm',
    invariant: 'blocked-close-codes',
  },
];

export interface ClientParityCheckResult {
  readonly client: 'contract' | 'web' | 'ios' | 'android' | 'harmony';
  readonly exists: boolean;
  readonly pathsChecked: readonly string[];
  readonly missingPaths: readonly string[];
  readonly notes: readonly string[];
}

export interface FourClientParityReport {
  readonly secretCard: readonly ClientParityCheckResult[];
  readonly connectionSm: readonly ClientParityCheckResult[];
}

function checkPaths(
  repoRoot: string,
  client: ClientParityCheckResult['client'],
  candidates: readonly string[],
  validator?: (contents: Map<string, string>) => string[],
): ClientParityCheckResult {
  const missingPaths: string[] = [];
  const contents = new Map<string, string>();
  for (const rel of candidates) {
    const abs = join(repoRoot, rel);
    if (!existsSync(abs)) {
      missingPaths.push(rel);
    } else {
      contents.set(rel, readFileSync(abs, 'utf8'));
    }
  }
  const notes = validator && missingPaths.length === 0 ? validator(contents) : [];
  return {
    client,
    exists: missingPaths.length === 0,
    pathsChecked: candidates,
    missingPaths,
    notes,
  };
}

export function inspectFourClientParity(repoRoot: string): FourClientParityReport {
  const secretCard: ClientParityCheckResult[] = [
    checkPaths(repoRoot, 'contract', ['packages/gateway-contract/src/secrets.ts']),
    checkPaths(repoRoot, 'web', ['web/src/features/chat/secrets/secret-request-card.tsx']),
    checkPaths(repoRoot, 'ios', ['apps/mobile-ios/XopcMobile/Features/Assistant/SecretRequestCard.swift']),
    checkPaths(repoRoot, 'android', [
      'apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/SecretRequestCard.kt',
    ]),
    checkPaths(repoRoot, 'harmony', ['apps/mobile-harmony/entry/src/main/ets/view/SecretRequestCard.ets']),
  ];

  const connectionSm: ClientParityCheckResult[] = [
    checkPaths(repoRoot, 'contract', ['docs/internals/connection-state-machine.md']),
    checkPaths(repoRoot, 'web', [
      'packages/realtime-client/src/index.ts',
      'web/src/features/gateway/gateway-realtime.ts',
    ]),
    checkPaths(
      repoRoot,
      'ios',
      [
        'apps/mobile-ios/XopcMobile/Core/Networking/DeviceEndpointHost+Connection.swift',
        'apps/mobile-ios/XopcMobile/Core/Networking/RealtimeRunSocket.swift',
      ],
      (contents) => {
        const notes: string[] = [];
        const runSocket = contents.get('apps/mobile-ios/XopcMobile/Core/Networking/RealtimeRunSocket.swift') ?? '';
        if (runSocket.includes('let delays: [Duration] = [.zero, .milliseconds(250)')) {
          notes.push('RealtimeRunSocket.swift still contains legacy followRun local retry delay loop');
        }
        return notes;
      },
    ),
    checkPaths(repoRoot, 'android', [
      'apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/RealtimeClient.kt',
      'apps/mobile-android/app/src/main/java/ai/xopc/mobile/ui/main/GatewayViewModel.kt',
    ]),
    checkPaths(
      repoRoot,
      'harmony',
      [
        'apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets',
        'apps/mobile-harmony/entry/src/main/ets/common/realtimeProtocol.ets',
      ],
      (contents) => {
        const notes: string[] = [];
        const rc = contents.get('apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets') ?? '';
        if (!rc.includes('computeRetryDelayMs')) {
          notes.push('realtimeClient.ets missing computeRetryDelayMs');
        }
        return notes;
      },
    ),
  ];

  return { secretCard, connectionSm };
}

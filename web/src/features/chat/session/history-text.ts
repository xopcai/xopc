import type { Message } from '../messages/messages.types';
import { unpackHistoryText } from './history-text-codec';

const BATCH_CHARS = 128 * 1024;
const DECODED_CHARS = 512 * 1024;
const lengths = new WeakMap<object, { key: string; length: number }>();

export function historyFieldLength(part: object, key: string) {
  const wrapped = lengths.get(part);
  return wrapped?.key === key ? wrapped.length : undefined;
}

type Body = { value: string | Uint8Array; length: number; split: boolean; decoded?: string; slot?: WeakRef<Body> };
const pending: WeakRef<Body>[] = [];
const decoded = new Map<WeakRef<Body>, number>();
let decodedChars = 0;
let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let working = false;
let disabled = false;

function readBody(body: Body) {
  const bytes = body.value;
  if (typeof bytes === 'string') return bytes;
  // Keep cache entries weak so clearing a session releases its text immediately.
  const slot = body.slot ??= new WeakRef(body);
  if (body.decoded !== undefined) decoded.delete(slot);
  else {
    body.decoded = unpackHistoryText(bytes, body.length);
    decodedChars += body.length;
  }
  decoded.set(slot, body.length);
  while (decodedChars > DECODED_CHARS) {
    const [oldest, length] = decoded.entries().next().value!;
    decodedChars -= length;
    decoded.delete(oldest);
    const previous = oldest.deref();
    if (previous) previous.decoded = undefined;
  }
  return body.decoded;
}

function stopWorker() {
  worker?.terminate();
  worker = undefined;
  working = false;
}

function disablePacking() {
  disabled = true;
  pending.length = 0;
  stopWorker();
}

// One bounded transfer in flight. Queued work cannot keep discarded sessions alive.
function sendBatch() {
  const bodies: Body[] = [];
  const strings: string[] = [];
  let chars = 0;
  while (pending.length && chars < BATCH_CHARS) {
    const body = pending.pop()!.deref();
    if (!body || typeof body.value !== 'string') continue;
    if (chars && chars + body.length > BATCH_CHARS) {
      pending.push(new WeakRef(body));
      break;
    }
    strings.push(body.value);
    bodies.push(body);
    chars += body.length;
  }
  if (!strings.length) {
    working = false;
    idle = setTimeout(stopWorker, 2000);
    return;
  }
  try {
    worker ??= new Worker(new URL('./history-text.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = worker.onmessageerror = disablePacking;
    worker.onmessage = ({ data }: MessageEvent<(Uint8Array | null)[]>) => {
      worker!.onmessage = null;
      data.forEach((bytes, index) => {
        const body = bodies[index];
        if (bytes) body.value = bytes;
        // A short uncompressed slice must not retain the whole source string.
        else if (body.split && typeof structuredClone === 'function') {
          body.value = structuredClone(body.value);
        }
      });
      sendBatch();
    };
    worker.postMessage(strings);
  } catch {
    // A blocked worker leaves every original string readable.
    disablePacking();
  }
}

function getter(parts: Body[]) {
  if (parts.length === 1) return () => readBody(parts[0]);
  // Copy, accessibility and render selectors can read one large field many times
  // in a single commit. Share the reconstruction until that task completes.
  let snapshot: string | undefined;
  return () => {
    if (snapshot === undefined) {
      snapshot = parts.map(readBody).join('');
      queueMicrotask(() => { snapshot = undefined; });
    }
    return snapshot;
  };
}

/** Only wrap freshly cloned, committed parts. Serialization and copy still see the exact string. */
export function prepareHistoryText(message: Message) {
  if (disabled || typeof Worker === 'undefined' || typeof WeakRef === 'undefined') return;
  for (const part of message.content) {
    const key = part.type === 'tool_use' ? 'result' : 'text';
    const value = part.type === 'tool_use' ? part.result
      : part.type === 'text' || part.type === 'thinking' ? part.text : undefined;
    if (typeof value !== 'string' || value.length < 1024) continue;
    const parts: Body[] = [];
    for (let start = 0; start < value.length; start += BATCH_CHARS) {
      const chunk = value.slice(start, start + BATCH_CHARS);
      const body: Body = { value: chunk, length: chunk.length, split: value.length > BATCH_CHARS };
      parts.push(body);
      pending.push(new WeakRef(body));
    }
    Object.defineProperty(part, key, { enumerable: true, configurable: true, get: getter(parts) });
    lengths.set(part, { key, length: value.length });
  }
  if (pending.length && !working) {
    working = true;
    clearTimeout(idle);
    // Worker startup and the first structured clone compete with layout and
    // raster on a cold switch. The original strings stay readable meanwhile.
    setTimeout(sendBatch, worker ? 0 : 100);
  }
}

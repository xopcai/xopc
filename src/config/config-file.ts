import { readFileSync } from 'node:fs';

import { writeTextAtomicSync } from '../infra/write-file-atomic.js';
import { createLogger } from '../utils/logger.js';
import { ConfigSchema, type Config } from './schema.js';

const log = createLogger('ConfigFile');

const RETIRED_VOICE_REALTIME_KEYS = ['defaultEngine', 'assistant', 'tts'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripRetiredFields(raw: unknown): { current: unknown; hasRetiredFields: boolean } {
  if (!isRecord(raw)) return { current: raw, hasRetiredFields: false };

  let hasRetiredFields = false;
  let current: Record<string, unknown> = raw;

  if (Object.hasOwn(current, 'workflows')) {
    current = { ...current };
    delete current.workflows;
    hasRetiredFields = true;
  }

  if (isRecord(current.voice) && isRecord(current.voice.realtime)) {
    const realtime = current.voice.realtime;
    if (RETIRED_VOICE_REALTIME_KEYS.some((key) => Object.hasOwn(realtime, key))) {
      const nextRealtime = { ...realtime };
      for (const key of RETIRED_VOICE_REALTIME_KEYS) delete nextRealtime[key];
      current = {
        ...current,
        voice: {
          ...current.voice,
          realtime: nextRealtime,
        },
      };
      hasRetiredFields = true;
    }
  }

  return { current, hasRetiredFields };
}

/** Validate existing settings before committing removal of retired fields. */
export function readConfigFileSnapshot(path: string): {
  config: Config;
  discardRetiredFields: () => void;
} {
  const original = readFileSync(path, 'utf8');
  const raw: unknown = JSON.parse(original);
  const { current, hasRetiredFields } = stripRetiredFields(raw);
  const config = ConfigSchema.parse(current);

  return {
    config,
    discardRetiredFields: () => {
      if (!hasRetiredFields) return;
      try {
        // A validator may be asynchronous; do not overwrite a newer edit.
        if (readFileSync(path, 'utf8') !== original) return;
        writeTextAtomicSync(path, `${JSON.stringify(current, null, 2)}\n`);
      } catch (err) {
        // Read-only settings must not prevent startup with valid current values.
        log.warn({ err, path }, 'Could not remove retired configuration fields from disk');
      }
    },
  };
}

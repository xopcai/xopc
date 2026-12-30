import { readFileSync } from 'node:fs';

import { writeTextAtomicSync } from '../infra/write-file-atomic.js';
import { createLogger } from '../utils/logger.js';
import { ConfigSchema, type Config } from './schema.js';

const log = createLogger('ConfigFile');

const RETIRED_VOICE_REALTIME_KEYS = ['defaultEngine', 'assistant', 'tts'] as const;
const RETIRED_ASSISTANT_ORCHESTRATION_KEYS = ['resultVoiceRelayEnabled', 'resultVoiceRelayTimeoutMs'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function renameField(record: unknown, oldKey: string, newKey: string): Record<string, unknown> | undefined {
  if (!isRecord(record) || !Object.hasOwn(record, oldKey)) return undefined;
  const { [oldKey]: oldValue, ...renamed } = record;
  if (!Object.hasOwn(renamed, newKey)) renamed[newKey] = oldValue;
  return renamed;
}

function upgradeConfig(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;

  let current: Record<string, unknown> = raw;

  if (Object.hasOwn(current, 'workflows')) {
    current = { ...current };
    delete current.workflows;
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
    }
  }

  const { experimental } = current;
  if (isRecord(experimental)) {
    let nextExperimental: Record<string, unknown> = experimental;
    const renamed = renameField(nextExperimental, 'personalAgentMessageReactions', 'assistantMessageReactions');
    if (renamed) nextExperimental = renamed;
    if (Object.hasOwn(nextExperimental, 'workDiscoveryOnboarding')) {
      nextExperimental = { ...nextExperimental };
      delete nextExperimental.workDiscoveryOnboarding;
    }
    if (nextExperimental !== experimental) {
      current = { ...current, experimental: nextExperimental };
    }
  }

  const { userContext } = current;
  if (isRecord(userContext)) {
    let nextUserContext: Record<string, unknown> = userContext;
    if (Object.hasOwn(nextUserContext, 'homeIntelligence')) {
      nextUserContext = { ...nextUserContext };
      delete nextUserContext.homeIntelligence;
    }
    if (isRecord(nextUserContext.contextPlanning)) {
      const { contextPlanning } = nextUserContext;
      const compaction = renameField(contextPlanning.compaction, 'personalIdle', 'assistantIdle');
      if (compaction) {
        nextUserContext = {
          ...nextUserContext,
          contextPlanning: { ...contextPlanning, compaction },
        };
      }
    }
    if (nextUserContext !== userContext) {
      current = { ...current, userContext: nextUserContext };
    }
  }

  const { mcp } = current;
  if (isRecord(mcp) && Object.hasOwn(mcp, 'sessionIdleTtlMs')) {
    const nextMcp = { ...mcp };
    delete nextMcp.sessionIdleTtlMs;
    current = { ...current, mcp: nextMcp };
  }

  const { browser } = current;
  if (isRecord(browser)) {
    let nextBrowser: Record<string, unknown> = browser;
    if (isRecord(nextBrowser.driver) && nextBrowser.driver.kind === 'remote') {
      nextBrowser = { ...nextBrowser };
      delete nextBrowser.driver;
    }
    if (Object.hasOwn(nextBrowser, 'visualGrounder')) {
      nextBrowser = { ...nextBrowser };
      delete nextBrowser.visualGrounder;
    }
    if (isRecord(nextBrowser.subagent) && Object.hasOwn(nextBrowser.subagent, 'preferBatchScript')) {
      const nextSubagent = { ...nextBrowser.subagent };
      delete nextSubagent.preferBatchScript;
      nextBrowser = { ...nextBrowser, subagent: nextSubagent };
    }
    if (isRecord(nextBrowser.limits) && Object.hasOwn(nextBrowser.limits, 'maxSequenceLength')) {
      const nextLimits = { ...nextBrowser.limits };
      delete nextLimits.maxSequenceLength;
      nextBrowser = { ...nextBrowser, limits: nextLimits };
    }
    if (nextBrowser !== browser) {
      current = { ...current, browser: nextBrowser };
    }
  }

  const { assistant } = current;
  if (isRecord(assistant) && isRecord(assistant.orchestration)) {
    const orchestration = assistant.orchestration;
    if (RETIRED_ASSISTANT_ORCHESTRATION_KEYS.some((key) => Object.hasOwn(orchestration, key))) {
      const nextOrchestration = { ...orchestration };
      for (const key of RETIRED_ASSISTANT_ORCHESTRATION_KEYS) delete nextOrchestration[key];
      current = {
        ...current,
        assistant: {
          ...assistant,
          orchestration: nextOrchestration,
        },
      };
    }
  }

  return current;
}

/** Validate existing settings before persisting configuration upgrades. */
export function readConfigFileSnapshot(path: string): {
  config: Config;
  persistUpgrade: () => void;
} {
  const original = readFileSync(path, 'utf8');
  const raw: unknown = JSON.parse(original);
  const current = upgradeConfig(raw);
  const config = ConfigSchema.parse(current);

  return {
    config,
    persistUpgrade: () => {
      if (current === raw) return;
      try {
        // A validator may be asynchronous; do not overwrite a newer edit.
        if (readFileSync(path, 'utf8') !== original) return;
        writeTextAtomicSync(path, `${JSON.stringify(current, null, 2)}\n`);
      } catch (err) {
        // Read-only settings must not prevent startup with valid current values.
        log.warn({ err, path }, 'Could not persist configuration upgrade');
      }
    },
  };
}

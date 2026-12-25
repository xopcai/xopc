import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AgentDefaultsSchema, AgentEntrySchema, EffectiveAgentConfigSchema, AgentModelsOverrideSchema, RuntimePolicySchema, type AgentDefaults, type AgentEntry } from '../schema.js';
import { ConfigSchema } from '../../config/schema.js';
import { resolveEffectiveAgentConfig } from '../resolver.js';

const defaults: AgentDefaults = {
  models: {
    chat: { primary: 'anthropic/claude-sonnet', fallbacks: ['openai/gpt'] },
    intents: {
      fast: { primary: 'openai/mini', fallbacks: [] },
      coding: { primary: 'openai/codex', fallbacks: [] },
    },
  },
  skills: { mode: 'selected', include: ['general', 'research'] },
  tools: {
    exec_command: { mode: 'deny' },
    web_search: { mode: 'allow' },
  },
  runtime: { timeoutMs: 60_000, maxTurns: 20 },
};

it('exports the tool policies and allowlist in Agent configuration JSON schemas', () => {
  for (const schema of [AgentDefaultsSchema, AgentEntrySchema, EffectiveAgentConfigSchema]) {
    const json = z.toJSONSchema(schema);
    expect(json.properties?.tools).toMatchObject({ type: 'object' });
    if (schema !== AgentDefaultsSchema) expect(json.properties?.toolAllowlist).toMatchObject({ type: 'array' });
  }
});

it('normalizes installed browser restrictions before resolving per-agent permissions', () => {
  const { config } = resolveEffectiveAgentConfig({
    defaults: { ...defaults, tools: { browser_use: { mode: 'deny' }, web_extract: { mode: 'ask' } } },
    agent: agent({ toolAllowlist: ['browser_use', 'browser'], tools: {
      browser_use: { mode: 'ask', maxCallsPerTurn: 1 }, browser: { mode: 'allow', timeoutMs: 1000 },
    } }),
  });
  expect(config.toolAllowlist).toEqual(['browser']);
  expect(config.tools).toEqual({ browser: { mode: 'ask', maxCallsPerTurn: 1, timeoutMs: 1000 }, web_fetch: { mode: 'ask' } });
  const inherited = resolveEffectiveAgentConfig({ defaults: { ...defaults, tools: {
    browser_use: { mode: 'deny' }, browser: { mode: 'allow' }, managed_job: { mode: 'deny' },
  } }, agent: agent({}) });
  expect(inherited.config.tools).toEqual({ browser: { mode: 'deny' }, exec_command: { mode: 'deny' } });
});

function agent(patch: Partial<AgentEntry> = {}): AgentEntry {
  return { id: 'coder', enabled: true, ...patch };
}

describe('resolveEffectiveAgentConfig', () => {
  it('exposes all skills when no skill policy is configured', () => {
    const global = AgentDefaultsSchema.parse({ models: defaults.models });
    expect(resolveEffectiveAgentConfig({ defaults: global, agent: agent() }).config.skills)
      .toEqual({ mode: 'all-enabled', exclude: [] });
  });

  it('preserves explicit restrictions over the unrestricted default', () => {
    const global = AgentDefaultsSchema.parse({ models: defaults.models });
    expect(resolveEffectiveAgentConfig({
      defaults: global, agent: agent({ skills: { mode: 'replace', include: [] } }),
    }).config.skills).toEqual({ mode: 'selected', include: [] });
    expect(resolveEffectiveAgentConfig({
      defaults: global, agent: agent({ skills: { mode: 'merge', add: [], remove: ['project-review'] } }),
    }).config.skills).toEqual({ mode: 'all-enabled', exclude: ['project-review'] });
  });

  it('inherits Codemode limits and lets an agent turn the pilot off atomically', () => {
    const runtime = RuntimePolicySchema.parse({ codemode: { enabled: true, maxCalls: 8 } });
    const global = { ...defaults, runtime };
    expect(resolveEffectiveAgentConfig({ defaults: global, agent: agent() }).config.runtime.codemode)
      .toMatchObject({ enabled: true, maxCalls: 8 });
    const off = RuntimePolicySchema.parse({ codemode: { enabled: false } });
    const effective = resolveEffectiveAgentConfig({ defaults: global, agent: agent({ runtime: off }) });
    expect(effective.config.runtime.codemode?.enabled).toBe(false);
    expect(effective.sources['runtime.codemode.enabled']).toBe('agent');
  });
  it('lets an agent fix its thinking level without changing global runtime defaults', () => {
    const result = resolveEffectiveAgentConfig({ defaults, agent: agent({ runtime: { thinkingLevel: 'off' } }) });
    expect(result.config.runtime).toMatchObject({ thinkingLevel: 'off', timeoutMs: 60_000, maxTurns: 20 });
    expect(result.sources['runtime.thinkingLevel']).toBe('agent');
  });

  it('inherits, overrides and explicitly clears the independent background route', () => {
    const global = { ...defaults, models: { ...defaults.models, background: { primary: 'local/background', fallbacks: [] } } };
    expect(resolveEffectiveAgentConfig({ defaults: global, agent: agent() }).config.models.background?.primary).toBe('local/background');
    const overridden = resolveEffectiveAgentConfig({ defaults: global, agent: agent({ models: { background: { primary: 'cloud/background', fallbacks: [] } } }) });
    expect(overridden.config.models.background?.primary).toBe('cloud/background');
    expect(overridden.sources['models.background.primary']).toBe('agent');
    const cleared = resolveEffectiveAgentConfig({ defaults: global, agent: agent({ models: { background: null } }) });
    expect(cleared.config.models.background).toBeUndefined();
    expect(cleared.sources['models.background.primary']).toBeUndefined();
  });

  it('inherits global defaults for a minimal agent', () => {
    const result = resolveEffectiveAgentConfig({ defaults, agent: agent() });

    expect(result.config.models.chat.primary).toBe('anthropic/claude-sonnet');
    expect(result.config.skills).toEqual({ mode: 'selected', include: ['general', 'research'] });
    expect(result.config.workspace).toBe('~/.xopc/workspace/coder');
    expect(result.sources['models.chat.primary']).toBe('global');
  });

  it('replaces a chat route atomically and merges fixed model intents by key', () => {
    const result = resolveEffectiveAgentConfig({
      defaults,
      agent: agent({
        models: {
          chat: { primary: 'google/gemini', fallbacks: [] },
          intents: {
            fast: null,
            suggestion: { primary: 'openai/nano', fallbacks: ['openai/mini'] },
            review: { primary: 'anthropic/reviewer', fallbacks: [] },
          },
        },
      }),
    });

    expect(result.config.models.chat).toEqual({ primary: 'google/gemini', fallbacks: [] });
    expect(result.config.models.intents.fast).toBeUndefined();
    expect(result.config.models.intents.suggestion).toEqual({ primary: 'openai/nano', fallbacks: ['openai/mini'] });
    expect(result.config.models.intents.coding?.primary).toBe('openai/codex');
    expect(result.config.models.intents.review?.primary).toBe('anthropic/reviewer');
    expect(result.sources['models.chat.primary']).toBe('agent');
    expect(result.sources['models.intents.fast.primary']).toBeUndefined();
  });

  it('applies skill additions and removals without freezing inherited values', () => {
    const result = resolveEffectiveAgentConfig({
      defaults,
      agent: agent({ skills: { mode: 'merge', add: ['coding'], remove: ['research'] } }),
    });

    expect(result.config.skills).toEqual({ mode: 'selected', include: ['coding', 'general'] });
    expect(result.sources['skills.include']).toBe('agent');
  });

  it('tracks exclusions when the global default exposes all enabled skills', () => {
    const result = resolveEffectiveAgentConfig({
      defaults: { ...defaults, skills: { mode: 'all-enabled', exclude: ['unsafe'] } },
      agent: agent({ skills: { mode: 'merge', add: ['unsafe'], remove: ['music'] } }),
    });

    expect(result.config.skills).toEqual({ mode: 'all-enabled', exclude: ['music'] });
  });

  it('allows an agent to override a global tool decision', () => {
    const result = resolveEffectiveAgentConfig({
      defaults,
      agent: agent({ tools: { exec_command: { mode: 'allow' } } }),
    });

    expect(result.config.tools.exec_command?.mode).toBe('allow');
    expect(result.config.tools.web_search?.mode).toBe('allow');
    expect(result.sources['tools.exec_command.mode']).toBe('agent');
  });

  it('carries an Agent tool allowlist without changing inherited tool policies', () => {
    const result = resolveEffectiveAgentConfig({
      defaults,
      agent: agent({ toolAllowlist: ['xopc_use', 'tool_manual'] }),
    });
    expect(result.config.toolAllowlist).toEqual(['xopc_use', 'tool_manual']);
    expect(result.config.tools).toEqual(defaults.tools);
    expect(result.sources.toolAllowlist).toBe('agent');
  });

  it('does not mutate the declared defaults or agent override', () => {
    const localAgent = agent({ skills: { mode: 'replace', include: ['coding'] } });
    const defaultsBefore = structuredClone(defaults);
    const agentBefore = structuredClone(localAgent);

    resolveEffectiveAgentConfig({ defaults, agent: localAgent });

    expect(defaults).toEqual(defaultsBefore);
    expect(localAgent).toEqual(agentBefore);
  });

  it('rejects contradictory skill deltas', () => {
    expect(() => resolveEffectiveAgentConfig({
      defaults,
      agent: agent({ skills: { mode: 'merge', add: ['coding'], remove: ['coding'] } }),
    })).toThrow('cannot be both added and removed');
  });

  it('ignores retired phone and phoneUse keys from existing local state', () => {
    const parsedDefaults = AgentDefaultsSchema.parse({
      models: {
        chat: { primary: 'openai/gpt-4o', fallbacks: [] },
        phoneUse: { primary: 'zhipu-cn/autoglm-phone', fallbacks: [] },
      },
    });
    expect(parsedDefaults.models).not.toHaveProperty('phoneUse');
    const parsedOverride = AgentModelsOverrideSchema.parse({
      chat: { primary: 'openai/gpt-4o', fallbacks: [] },
      phoneUse: { primary: 'xopc-cloud/phone', fallbacks: [] },
    });
    expect(parsedOverride).not.toHaveProperty('phoneUse');
    const parsedConfig = ConfigSchema.parse({
      phone: { enabled: true, adbPath: '/usr/local/bin/adb' },
    });
    expect(parsedConfig).not.toHaveProperty('phone');
  });
});

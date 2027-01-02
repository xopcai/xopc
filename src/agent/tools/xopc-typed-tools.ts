import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';

import type { AgentToolWithMetadata } from './metadata.js';
import { createXopcUseTool } from './xopc-use-tool.js';
import type { XopcUseDetails, XopcUseToolDeps } from './xopc-use-shared.js';

const XopcSettingsSchema = Type.Object({
  command: Type.Union([
    Type.Literal('inspect'),
    Type.Literal('patch'),
    Type.Literal('rollback'),
    Type.Literal('changes'),
    Type.Literal('open'),
    Type.Literal('set_avatar'),
    Type.Literal('delete_avatar'),
  ], {
    description:
      'inspect (readiness snapshot across models/voice/web_search/channels/browser/profile/appearance/compaction/system), '
      + 'patch (Tier 1 immediate apply; Tier 2 dryRun preview then confirm:true), rollback (undo by changeId), '
      + 'changes (recent audit entries), open (navigation link to a settings section), set_avatar, delete_avatar.',
  }),
  domain: Type.Optional(Type.String({
    description: 'For inspect: optional domain filter (models, voice, web_search, channels, browser, profile, appearance, compaction, system).',
  })),
  target: Type.Optional(Type.String({
    description:
      'For patch: target path (e.g. appearance.activity_detail, voice.tts, voice.stt, personal_agent.profile, compaction, system.power, defaults.models, web_search, browser, channels.telegram, channels.weixin). '
      + 'For set_avatar/delete_avatar: "user" | "agent" | "personal_agent".',
  })),
  patch: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
    description: 'For patch: typed settings fields to update (never pass secrets/API keys/tokens).',
  })),
  confirm: Type.Optional(Type.Boolean({
    description: 'For Tier 2 patch: set true after previewing with dryRun:true.',
  })),
  dryRun: Type.Optional(Type.Boolean({
    description: 'Validate and preview a patch without writing. Rollback cannot be previewed.',
  })),
  changeId: Type.Optional(Type.String({ description: 'For rollback: changeId returned by a previous settings patch.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: 'For changes: max entries to list.' })),
  section: Type.Optional(Type.String({
    description: 'For open: settings section path (e.g. "system", "capabilities/models", "capabilities/search", "capabilities/voice", "agent-browser").',
  })),
  agentId: Type.Optional(Type.String({ description: 'For set_avatar/delete_avatar when target="agent".' })),
  source: Type.Optional(Type.String({ description: 'For set_avatar: media:// URI or workspace image path.' })),
  preset: Type.Optional(Type.String({ description: 'For set_avatar: built-in avatar preset id.' })),
}, { additionalProperties: false });

const XopcAgentSchema = Type.Object({
  command: Type.Union([
    Type.Literal('list'),
    Type.Literal('get'),
    Type.Literal('patch_profile'),
    Type.Literal('create'),
    Type.Literal('update'),
    Type.Literal('set_default'),
    Type.Literal('disable'),
    Type.Literal('delete'),
  ], {
    description:
      'list (discover agents + catalogRevision), get (inspect one agent + revision), '
      + 'patch_profile (atomic partial identity update preserving omitted fields), create, update, set_default (uses catalog revision from list), disable, delete.',
  }),
  id: Type.Optional(Type.String({ description: 'Target Agent ID. For "you/this assistant", use the current runtime agentId.' })),
  expectedRevision: Type.Optional(Type.Union([Type.Number(), Type.String()], {
    description: 'Concurrency revision from get (or catalog revision from list for set_default). Required for mutations other than create.',
  })),
  idempotencyKey: Type.Optional(Type.String({ description: 'Optional stable key for safe retries after uncertain writes.' })),
  profile: Type.Optional(Type.Object({
    name: Type.String(),
    description: Type.Optional(Type.String()),
    creature: Type.Optional(Type.String()),
    style: Type.Optional(Type.String()),
    language: Type.Optional(Type.String()),
    emoji: Type.Optional(Type.String()),
    instructions: Type.Optional(Type.String()),
  }, { additionalProperties: true, description: 'For create: new Agent profile.' })),
  patch: Type.Optional(Type.Record(Type.String(), Type.Unknown(), {
    description: 'For patch_profile or update: fields to change (patch_profile preserves omitted profile fields atomically).',
  })),
  dryRun: Type.Optional(Type.Boolean({ description: 'Validate without writing.' })),
}, { additionalProperties: false });

/** Strongly typed self-configuration tool delegating to the unified xopc_use settings handler. */
export function createXopcSettingsTool(deps: XopcUseToolDeps): AgentToolWithMetadata<typeof XopcSettingsSchema, XopcUseDetails> {
  let xopcUse: ReturnType<typeof createXopcUseTool> | undefined;
  return {
    name: 'xopc_settings',
    label: 'XOPC Settings',
    description:
      'Inspect and safely configure xopc settings (models, voice, web_search, channels, browser, appearance, compaction, system power/lid-awake, avatars) with typed parameters, 3-tier risk controls, rollback receipts, and clickable settingsPath links for secrets/OAuth/QR/OS-admin setup.',
    parameters: XopcSettingsSchema,
    mutatesWorkspace: true,
    mutationScope: 'external',
    requiresExclusiveWorkspaceLock: true,
    resolveLockMode: (params: unknown) => {
      if (!params || typeof params !== 'object') return 'exclusive';
      const p = params as { command?: unknown; dryRun?: unknown };
      if (p.dryRun === true) return 'none';
      return p.command === 'inspect' || p.command === 'changes' || p.command === 'open' ? 'none' : 'exclusive';
    },
    finalGuardRelevant: true,
    async execute(toolCallId, rawInput, signal, onUpdate): Promise<AgentToolResult<XopcUseDetails>> {
      const input = rawInput as Static<typeof XopcSettingsSchema>;
      const { command, dryRun, ...rest } = input;
      xopcUse ??= createXopcUseTool(deps, { typed: true });
      return xopcUse.execute(toolCallId, { mode: 'settings', command, args: rest, dryRun }, signal, onUpdate);
    },
  };
}

const XopcChatPreviewSchema = Type.Object({
  command: Type.Union([Type.Literal('create'), Type.Literal('revise'), Type.Literal('get')]),
  previewId: Type.Optional(Type.String({ description: 'For revise/get: target preview ID.' })),
  title: Type.Optional(Type.String({ description: 'Preview title.' })),
  markup: Type.Optional(Type.String({ description: 'HTML body markup.' })),
  styles: Type.Optional(Type.String({ description: 'CSS stylesheet.' })),
  script: Type.Optional(Type.String({ description: 'JS code (window.xopc exposes getState, setState, submit, exportFile).' })),
  preferredHeight: Type.Optional(Type.Integer({ minimum: 240, maximum: 720 })),
  openInSidepane: Type.Optional(Type.Boolean()),
  initialState: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  sourceHash: Type.Optional(Type.String({ description: 'For get: optional revision hash.' })),
  dryRun: Type.Optional(Type.Boolean({ description: 'Validate without writing.' })),
}, { additionalProperties: false });

/** Strongly typed interactive HTML/CSS/JS preview tool delegating to the unified xopc_use chat_preview handler. */
export function createXopcChatPreviewTool(deps: XopcUseToolDeps): AgentToolWithMetadata<typeof XopcChatPreviewSchema, XopcUseDetails> {
  let xopcUse: ReturnType<typeof createXopcUseTool> | undefined;
  return {
    name: 'xopc_chat_preview',
    label: 'XOPC Chat Preview',
    description:
      'Create, revise, or inspect a lightweight interactive HTML/CSS/JS preview or micro-app in the current conversation. Pass complete {title, markup, styles, script} in one call; keep surrounding reply to 1–2 short sentences without listing controls already visible in the preview. Write fluid, mobile-first CSS (width: 100%, avoid fixed >320px widths) so cards fit cleanly on ~360px phone screens as well as desktop.',
    parameters: XopcChatPreviewSchema,
    mutatesWorkspace: true,
    mutationScope: 'external',
    requiresExclusiveWorkspaceLock: false,
    finalGuardRelevant: true,
    async execute(toolCallId, rawInput, signal, onUpdate): Promise<AgentToolResult<XopcUseDetails>> {
      const input = rawInput as Static<typeof XopcChatPreviewSchema>;
      const { command, dryRun, ...rest } = input;
      xopcUse ??= createXopcUseTool(deps, { typed: true });
      return xopcUse.execute(toolCallId, { mode: 'chat_preview', command, args: rest, dryRun }, signal, onUpdate);
    },
  };
}

/** Strongly typed Agent catalog/profile management tool delegating to the unified xopc_use agent handler. */
export function createXopcAgentTool(deps: XopcUseToolDeps): AgentToolWithMetadata<typeof XopcAgentSchema, XopcUseDetails> {
  let xopcUse: ReturnType<typeof createXopcUseTool> | undefined;
  return {
    name: 'xopc_agent',
    label: 'XOPC Agent',
    description:
      'List, inspect, create, or update custom xopc Agents with typed parameters. Built-in baseline Agents (`main`, `coder`) are read-only — create a new Agent when customizing from them. Inspect target/revision via get first, use patch_profile { id, expectedRevision, patch } for atomic identity/style/language updates preserving omitted fields, verify the saved result, and retry once on conflict. When creating an Agent, list first, omit Project/custom workspace unless requested, verify it, and explain how to open its own conversation.',
    parameters: XopcAgentSchema,
    mutatesWorkspace: true,
    mutationScope: 'external',
    requiresExclusiveWorkspaceLock: true,
    resolveLockMode: (params: unknown) => {
      if (!params || typeof params !== 'object') return 'exclusive';
      const p = params as { command?: unknown; dryRun?: unknown };
      if (p.dryRun === true) return 'none';
      return p.command === 'list' || p.command === 'get' ? 'none' : 'exclusive';
    },
    finalGuardRelevant: true,
    async execute(toolCallId, rawInput, signal, onUpdate): Promise<AgentToolResult<XopcUseDetails>> {
      const input = rawInput as Static<typeof XopcAgentSchema>;
      const { command, dryRun, ...rest } = input;
      xopcUse ??= createXopcUseTool(deps, { typed: true });
      return xopcUse.execute(toolCallId, { mode: 'agent', command, args: rest, dryRun }, signal, onUpdate);
    },
  };
}

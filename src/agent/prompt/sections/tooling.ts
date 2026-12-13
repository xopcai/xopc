import { isExternalMessagingChannel } from '../../../channels/internal-outbound.js';
import { browserRouting } from '../browser-routing.js';
import { isEagerCoreTool } from '../../tools/toolExposure.js';
import type { PromptRole } from '../types.js';

const ALWAYS_SHOWN_SYSTEM_TOOLS = new Set([
  'tool_search',
  'codemode',
  'xopc_require_connection',
  'xopc_update_connection_objective',
]);

const CORE_TOOL_ORDER = [
  'read_file',
  'data_batch',
  'write_file',
  'apply_patch',
  'grep',
  'find',
  'list_dir',
  'exec_command',
  'update_plan',
  'web_search',
  'web_fetch',
  'web_extract',
  'browser_use',
  'send_message',
  'send_media',
  'publish_artifacts',
  'user_context_search',
  'user_context_get',
  'user_context_update',
  'knowledge_search',
  'knowledge_get',
  'knowledge_write',
  'session_recall',
  'session_search',
  'product_search',
  'session_status',
  'tool_manual',
  'delegate_task',
  'delegate_subagent',
  'wait_async',
  'automation',
  'skills_list',
  'skill_view',
  'skill_manage',
  'skills_marketplace_search',
  'skill_install',
  'todo',
  'clarify',
  'request_secret',
  'text_to_speech',
  'image',
  'image_generation',
  'image_generate',
  'video_draft',
  'music_generation',
  'create_share',
] as const;

const CORE_TOOL_SUMMARIES: Record<string, string> = {
  read_file: 'Read targeted file contents before editing',
  data_batch: 'Batch independent reads/searches; check partial results',
  write_file: 'Create new files or complete rewrites',
  apply_patch: 'Apply source edits (`*** Begin Patch` ... `*** End Patch`)',
  grep: 'Search file contents',
  find: 'Find files by glob pattern',
  list_dir: 'List directory contents',
  exec_command: 'Run tests, checks, builds, and safe inspection commands',
  update_plan: 'Track the current multi-step coding plan',
  web_search: 'Search the web for facts and static docs',
  web_fetch: 'Fetch readable content from a static URL',
  web_extract: 'Extract structured content from a static URL',
  browser_use: 'Operate the selected live browser or bound tab',
  send_message: 'Send messages to the current or configured channel',
  send_media: 'Send media attachments to the current channel',
  publish_artifacts: 'Publish completed requested files (cannot read/edit/execute)',
  user_context_search: 'Search user facts, preferences, routines, and state',
  user_context_get: 'Read one user assertion with scope/authority',
  user_context_update: 'Apply explicit user confirmation, correction, rejection, or forget',
  knowledge_search: 'Search project, workspace, and session knowledge',
  knowledge_get: 'Read one knowledge item',
  knowledge_write: 'Store scoped knowledge candidate with provenance',
  session_recall: 'Search exact raw turns in the current session',
  product_search: 'Find xopc chats, projects, tasks, or notes',
  session_search: 'Search/read owner sessions across agents and projects',
  session_status: 'Show session usage/time/model state',
  tool_manual: 'Load built-in manuals for complex tools',
  xopc_settings: 'Inspect and configure xopc settings with typed parameters and rollback',
  xopc_agent: 'List, inspect, create, or patch xopc Agents with typed parameters',
  delegate_task: 'Create and manage persistent background tasks',
  delegate_subagent: 'Spawn an isolated sub-agent (supports parallel calls, background:true, mode="browser" / "implement")',
  wait_async: 'Event-driven wait, status, list, or cancel for background commands and sub-agents',
  automation: 'Manage product automations (explicit local requests authorize directly)',
  skills_list: 'List available skills',
  skill_view: 'Load a skill SKILL.md or resource',
  skill_manage: 'Manage skills on disk',
  skills_marketplace_search: 'Search skills across marketplaces without installing',
  skill_install: 'Install a requested skill from marketplace or source (explicit request is consent)',
  todo: 'Manage in-session todos',
  clarify: 'Ask a blocking clarification question',
  request_secret: 'Request credentials via Secret Request Card (never in plain chat)',
  text_to_speech: 'Send a standalone voice message',
  image: 'Analyze an image with vision model',
  image_generation: 'Generate/revise images asynchronously in this conversation',
  image_generate: 'Generate images synchronously to workspace files',
  music_generation: 'Create songs/music asynchronously in this conversation',
  video_draft: 'Prepare/revise a video draft for confirmation',
  create_share: 'Create a shareable link for workspace files',
  sandbox_list_dir: 'List files in isolated cloud sandbox',
  sandbox_read_file: 'Read UTF-8 file in cloud sandbox',
  sandbox_write_file: 'Write UTF-8 file in cloud sandbox',
  sandbox_exec_command: 'Run shell command in cloud sandbox',
  endpoint_export_artifact: 'Export endpoint file to artifact://sha256/<hex>',
  endpoint_import_artifact: 'Import artifact://sha256/<hex> onto target endpoint',
};

export function buildToolingSection(params: {
  toolNames?: string[];
  toolSummaries?: Record<string, string>;
  currentChannel?: string;
  promptRole?: PromptRole;
}): string {
  const rawToolNames = (params.toolNames ?? []).map((tool) => tool.trim()).filter(Boolean);
  const canonicalByNormalized = new Map<string, string>();
  for (const name of rawToolNames) {
    const normalized = name.toLowerCase();
    if (!canonicalByNormalized.has(normalized)) {
      canonicalByNormalized.set(normalized, name);
    }
  }
  const resolveToolName = (normalized: string) =>
    canonicalByNormalized.get(normalized) ?? normalized;

  const normalizedTools = rawToolNames.map((tool) => tool.toLowerCase());
  const availableTools = new Set(normalizedTools);

  const externalToolSummaries = new Map<string, string>();
  for (const [key, value] of Object.entries(params.toolSummaries ?? {})) {
    const normalized = key.trim().toLowerCase();
    if (!normalized || !value?.trim()) {
      continue;
    }
    externalToolSummaries.set(normalized, value.trim());
  }

  const hasToolSearch = availableTools.has('tool_search');
  const isListedEagerly = (tool: string) =>
    !hasToolSearch
    || isEagerCoreTool(tool)
    || ALWAYS_SHOWN_SYSTEM_TOOLS.has(tool)
    || tool.startsWith('device__')
    || externalToolSummaries.has(tool);

  const extraTools = Array.from(
    new Set(normalizedTools.filter((tool) => !CORE_TOOL_ORDER.includes(tool as (typeof CORE_TOOL_ORDER)[number]))),
  );
  const enabledTools = CORE_TOOL_ORDER.filter((tool) => availableTools.has(tool));
  const orderedRegistered = [...enabledTools, ...extraTools.toSorted()];
  const toolLines: string[] = [];
  const eagerCompactNames: string[] = [];
  const deferredToolNames: string[] = [];
  for (const tool of orderedRegistered) {
    const name = resolveToolName(tool);
    if (!isListedEagerly(tool)) {
      deferredToolNames.push(name);
      continue;
    }
    if (hasToolSearch && !externalToolSummaries.has(tool)) {
      // Active tools already ship their full JSON schemas and descriptions in `tools[]`;
      // avoid duplicating every eager tool summary in the system prompt.
      eagerCompactNames.push(name);
      continue;
    }
    const summary = CORE_TOOL_SUMMARIES[tool] ?? externalToolSummaries.get(tool);
    toolLines.push(summary ? `- ${name}: ${summary}` : `- ${name}`);
  }
  if (eagerCompactNames.length > 0) {
    toolLines.unshift(`Active tools (schemas declared): ${eagerCompactNames.join(', ')}`);
  }
  if (deferredToolNames.length > 0) {
    toolLines.push(`Deferred tools (load via \`${resolveToolName('tool_search')}\`): ${deferredToolNames.join(', ')}`);
  }

  const execToolName = resolveToolName('exec_command');
  const planToolName = resolveToolName('update_plan');
  const readToolName = resolveToolName('read_file');
  const patchToolName = resolveToolName('apply_patch');
  const writeToolName = resolveToolName('write_file');
  const grepToolName = resolveToolName('grep');
  const findToolName = resolveToolName('find');
  const hasDelegate = availableTools.has('delegate_subagent');
  const hasWaitAsync = availableTools.has('wait_async');
  const delegateToolName = resolveToolName('delegate_subagent');
  const waitAsyncToolName = resolveToolName('wait_async');
  const hasToolManual = availableTools.has('tool_manual');
  const hasRead = availableTools.has('read_file');
  const hasPatch = availableTools.has('apply_patch');
  const hasWrite = availableTools.has('write_file');
  const hasGrep = availableTools.has('grep');
  const hasFind = availableTools.has('find');
  const hasExec = availableTools.has('exec_command');
  const hasPlan = availableTools.has('update_plan');
  const hasPublishArtifacts = availableTools.has('publish_artifacts');
  const hasSendMedia = availableTools.has('send_media');
  const hasImageGenerate = availableTools.has('image_generate');
  const mediaCardTools = (['image_generation', 'music_generation', 'video_draft'] as const)
    .filter((name) => availableTools.has(name));
  const hasXopcUse = availableTools.has('xopc_use');
  const hasDeviceUse = availableTools.has('device_use');
  const hasDeviceEndpointTools = normalizedTools.some((tool) => tool.startsWith('device__'));
  const currentChannel = params.currentChannel?.trim().toLowerCase();
  const isExternalChannel = isExternalMessagingChannel(currentChannel);
  const isPersonalDelegating = params.promptRole === 'personal' && availableTools.has('delegate_task');

  const hasBrowser = availableTools.has('browser_use');
  const orchestrationLines: string[] = [];
  if (hasDelegate) {
    orchestrationLines.push(
      `- Sub-agent delegation → \`${delegateToolName}(goal, context?, mode?, capabilities?, toolset?, budgetTier?, maxIterations?, resumeId?, background?)\` (\`implement\` worktree; \`browser\` live web). Run independent calls in parallel; use \`background: true\` only for slow multi-minute tasks when other work remains. Resume via \`resumeId\`; never poll.`,
    );
  }
  if (hasWaitAsync) {
    const asyncSources = [
      hasExec ? `yielded \`${execToolName}\`` : '',
      availableTools.has('managed_job') ? `\`${resolveToolName('managed_job')}\`` : '',
      hasDelegate ? `background \`${delegateToolName}\`` : '',
    ].filter(Boolean);
    const sourcePhrase = asyncSources.length > 0 ? asyncSources.join(', ') : 'background handles';
    orchestrationLines.push(
      `- Async coordination → call \`${waitAsyncToolName}\` (\`wakeOn="any"|"all"\`) to wait on ${sourcePhrase} instead of polling; completed handles notify automatically, and inspect interrupted post-restart handles before retrying.`,
    );
  }
  if (hasBrowser) orchestrationLines.push(browserRouting(availableTools));

  return [
    '## Tooling',
    'Tool availability (filtered by policy):',
    (hasToolSearch || availableTools.has('xopc_require_connection') || availableTools.has('browser_use'))
      ? 'Use exact case-sensitive schema names; never probe invented names. On policy denial or missing prerequisites, state the blocker (unconnected external apps are recoverable via discovery, setup, or browser_use).'
      : 'Use exact case-sensitive schema names; never probe invented names. Missing prerequisites: state the blocker without unrelated calls.',
    hasToolSearch ? 'Use tool_search (keywords + optional server="<name>") for discovery. Call loaded tools directly.' : '',
    availableTools.has('codemode') ? 'Prefer codemode for allowed batch reads, loops and filtering large payloads.' : '',
    availableTools.has('xopc_tool_describe') && availableTools.has('xopc_tool_execute')
      ? 'Use xopc_tool_describe then xopc_tool_execute only for unresolved externalTools.' : '',
    mediaCardTools.length > 0
      ? `For image, music, or video creation in this conversation, prefer the built-in async media tools (${mediaCardTools.map((n) => `\`${resolveToolName(n)}\``).join(', ')}${hasToolSearch ? '; load via `tool_search` if deferred' : ''}) over external MCP media tools; results deliver automatically.`
      : '',
    (hasDeviceEndpointTools || hasDeviceUse || hasToolSearch)
      ? [
          'For current-device requests (location/weather/nearby, battery, device info, local calendar/contacts/photos/camera/files), call the matching `[CURRENT SOURCE DEVICE]` `device__*` tool directly'
            + (hasToolSearch ? ' (or load via `tool_search`)' : '') + '.',
          hasDeviceUse
            ? 'For another connected device, use `device_use` (`discover` then `select`); never silently substitute an offline/ambiguous device. For cross-device location, call the single matching device\'s `get_location` directly (host handles approval/background waits).'
            : '',
        ].filter(Boolean).join(' ')
      : '',
    hasPublishArtifacts && !hasRead && !hasWrite && !hasPatch && !hasExec
      ? 'Only publication is available for workspace files. For edit-then-publish requests, editing is blocked: make no publication call and explain the limitation. Publish an existing file only when requested without an outstanding edit.'
      : '',
    !isExternalChannel
      ? 'Reuse exact xopc product links returned by tools as Markdown links with a short localized label (e.g. [打开会话](url)); do not alter params, escape brackets, wrap in code spans, or repeat raw URLs/internal metadata.'
      : '',
    toolLines.length > 0
      ? toolLines.join('\n')
      : '- No tools are registered for this session.',
    hasExec && !isPersonalDelegating
      ? `For long waits, use \`${execToolName}\` with a sufficient timeout; avoid rapid polling. Runs in workspace (use cwd otherwise); avoid shell chains and bound output with maxOutputChars.`
      : hasExec
        ? `For long waits, use \`${execToolName}\` with a sufficient timeout; avoid rapid polling.`
        : '',
    hasRead
      ? `Use \`${readToolName}\` for targeted file inspection before editing; reuse unchanged content already returned.`
      : '',
    hasPatch && !isPersonalDelegating
      ? `Use \`${patchToolName}\` for focused source edits.`
      : '',
    hasWrite && !isPersonalDelegating
      ? `Use \`${writeToolName}\` only for new files or intentional complete rewrites.`
      : '',
    availableTools.has('xopc_agent') || hasXopcUse
      ? `For structured Agent settings use ${availableTools.has('xopc_agent') ? '`xopc_agent`' : '`xopc_use` mode `agent`'}. When the user explicitly asks to change or customize the current agent's name, style or instructions, inspect first and persist the change. Target only the current runtime agent unless another is named, then verify the saved result. To create an Agent, list first, create the Agent without a Project or custom workspace unless requested, verify it and explain how to open its own conversation.`
      : '',
    availableTools.has('xopc_settings')
      ? 'Prefer `xopc_settings` for product settings. Inspect first, preview when required, confirm within the requested scope, read back and resume the original task.'
      : '',
    (hasGrep || hasFind) && !isPersonalDelegating
      ? `Use ${[
          hasGrep ? `\`${grepToolName}\`` : '',
          hasFind ? `\`${findToolName}\`` : '',
        ].filter(Boolean).join(' and ')} for text/file discovery; prefer code graph/symbol tools when available.`
      : '',
    !hasExec && (hasWrite || hasPatch)
      ? 'Without execution, inspect source and callers before editing once, and note tests could not run.'
      : '',
    availableTools.has('review_workspace') && !isPersonalDelegating
      ? `After code changes, use \`${resolveToolName('review_workspace')}\` to inspect the final diff.`
      : '',
    isExternalChannel
      ? hasSendMedia
        ? `You are replying in an external messaging channel (\`${currentChannel}\`). Do not output \`xopc://\` or \`file://\` links. To deliver a workspace file or image, send it directly with \`${resolveToolName('send_media')}\`${hasImageGenerate ? ` (\`${resolveToolName('image_generate')}\` already delivers new images)` : ''}.`
        : `You are replying in an external messaging channel (\`${currentChannel}\`). Do not output \`xopc://\` or \`file://\` links.`
      : (hasWrite || hasExec)
        ? 'Link delivered workspace files with `xopc://workspace/file?path=<workspace-relative-path>` (URL-encoded; never invent HTTP or `file://` URLs).'
        : '',
    hasPublishArtifacts
      ? hasExec
        ? `Default delivery is a workspace link. Only when downloadable copies are requested, declare them in \`${execToolName}.outputs\` (or \`${resolveToolName('publish_artifacts')}\` if missing a receipt); never publish originals when a requested edit is blocked or republish after a receipt.`
        : `Publish completed user-facing files with \`${resolveToolName('publish_artifacts')}\` (exclude temporary/source/test files unless requested). This tool cannot create, edit, or verify content; if editing is unavailable, report the blocker without publishing the original.`
      : '',
    hasPlan && !isPersonalDelegating
      ? `Use \`${planToolName}\` for multi-step coding work (one active step at a time).`
      : '',
    hasToolManual
      ? 'Read the relevant `tool_manual` topic when the workflow or arguments are unclear.'
      : '',
    ...orchestrationLines,
  ]
    .filter(Boolean)
    .join('\n');
}

export function hasSkillsTools(toolNames: string[]): boolean {
  const normalized = new Set(toolNames.map((t) => t.trim().toLowerCase()));
  return normalized.has('skill_view');
}

import { isExternalMessagingChannel } from '../../../channels/internal-outbound.js';
import { browserRouting } from '../browser-routing.js';
import {
  BUILTIN_DEFERRED_GROUP_LABELS,
  BUILTIN_DEFERRED_GROUP_ORDER,
  BUILTIN_TOOL_BY_ID,
  BUILTIN_TOOL_CATALOG,
  type BuiltinToolDeferredGroup,
} from '../../tools/builtin-catalog.js';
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
  'write_file',
  'apply_patch',
  'grep',
  'find',
  'list_dir',
  'exec_command',
  'update_plan',
  'web_search',
  'web_fetch',
  'browser',
  'browser_request_input',
  'browser_takeover',
  'send_message',
  'send_media',
  'publish_artifacts',
  'memory_write',
  'memory_read',
  'memory_search',
  'session_search',
  'product_search',
  'session_status',
  'delegate_task',
  'delegate_subagent',
  'wait_async',
  'automation',
  'skills_list',
  'skill_view',
  'skill_manage',
  'clarify',
  'request_secret',
  'text_to_speech',
  'image_generation',
  'video_draft',
  'music_generation',
  'create_share',
] as const;

const CORE_TOOL_SUMMARIES: Record<string, string> = Object.fromEntries(
  BUILTIN_TOOL_CATALOG.map((entry) => [entry.id, entry.promptSummary]),
);

function formatGroupedDeferredTools(deferredToolNames: readonly string[]): string {
  const byGroup = new Map<BuiltinToolDeferredGroup, string[]>();
  const other: string[] = [];
  for (const name of deferredToolNames) {
    const group = BUILTIN_TOOL_BY_ID.get(name.toLowerCase())?.deferredGroup;
    if (group) {
      let list = byGroup.get(group);
      if (!list) {
        list = [];
        byGroup.set(group, list);
      }
      list.push(name);
    } else {
      other.push(name);
    }
  }
  const segments: string[] = [];
  for (const group of BUILTIN_DEFERRED_GROUP_ORDER) {
    const names = byGroup.get(group);
    if (!names?.length) continue;
    const label = group === 'workspace' && !names.some((n) => n.toLowerCase() === 'xopc_use')
      ? 'workspace'
      : BUILTIN_DEFERRED_GROUP_LABELS[group];
    segments.push(`${label}: ${names.join(', ')}`);
  }
  if (other.length > 0) {
    segments.push(`other: ${other.join(', ')}`);
  }
  return segments.join('; ');
}

export function buildToolingSection(params: {
  toolNames?: string[];
  toolSummaries?: Record<string, string>;
  currentChannel?: string;
  promptRole?: PromptRole;
  agentId?: string;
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
    || isEagerCoreTool(tool, params.agentId, { assistantConversation: params.promptRole === 'personal' })
    || ALWAYS_SHOWN_SYSTEM_TOOLS.has(tool)
    || tool.startsWith('device__')
    || externalToolSummaries.has(tool);

  const extraTools = Array.from(
    new Set(normalizedTools.filter((tool) => !CORE_TOOL_ORDER.includes(tool as (typeof CORE_TOOL_ORDER)[number]))),
  );
  const enabledTools = CORE_TOOL_ORDER.filter((tool) => availableTools.has(tool));
  const orderedRegistered = [...enabledTools, ...extraTools.toSorted()];
  const toolLines: string[] = [];
  const deferredToolNames: string[] = [];
  for (const tool of orderedRegistered) {
    const name = resolveToolName(tool);
    if (!isListedEagerly(tool)) {
      deferredToolNames.push(name);
      continue;
    }
    if (hasToolSearch && !externalToolSummaries.has(tool)) {
      // Active tools already ship their full JSON schemas and descriptions in `tools[]`;
      // avoid duplicating eager tool names or summaries in the system prompt.
      continue;
    }
    const summary = CORE_TOOL_SUMMARIES[tool] ?? externalToolSummaries.get(tool);
    toolLines.push(summary ? `- ${name}: ${summary}` : `- ${name}`);
  }
  if (deferredToolNames.length > 0) {
    toolLines.push(`Deferred tools (load via \`${resolveToolName('tool_search')}\`): ${formatGroupedDeferredTools(deferredToolNames)}`);
  }

  const execToolName = resolveToolName('exec_command');
  const hasDelegate = availableTools.has('delegate_subagent');
  const hasWaitAsync = availableTools.has('wait_async');
  const delegateToolName = resolveToolName('delegate_subagent');
  const waitAsyncToolName = resolveToolName('wait_async');
  const hasRead = availableTools.has('read_file');
  const hasPatch = availableTools.has('apply_patch');
  const hasWrite = availableTools.has('write_file');
  const hasExec = availableTools.has('exec_command');
  const hasPublishArtifacts = availableTools.has('publish_artifacts');
  const hasSendMedia = availableTools.has('send_media');
  const hasImageGeneration = availableTools.has('image_generation');
  const mediaCardTools = (['music_generation', 'video_draft'] as const)
    .filter((name) => availableTools.has(name));
  const hasXopcUse = availableTools.has('xopc_use');
  const hasDeviceUse = availableTools.has('device_use');
  const hasDeviceEndpointTools = normalizedTools.some((tool) => tool.startsWith('device__'));
  const currentChannel = params.currentChannel?.trim().toLowerCase();
  const isExternalChannel = isExternalMessagingChannel(currentChannel);

  const hasBrowser = availableTools.has('browser');
  const orchestrationLines: string[] = [];
  if (hasDelegate) {
    orchestrationLines.push(
      `- Sub-agents → \`${delegateToolName}\` (\`coding\` worktree; \`browser\` live web): run independent calls in parallel; use \`background: true\` only for slow tasks when other work remains; resume via \`resumeId\`, never poll.`,
    );
  }
  if (hasWaitAsync) {
    const asyncSources = [
      hasExec ? `yielded \`${execToolName}\`` : '',
      hasDelegate ? `background \`${delegateToolName}\`` : '',
    ].filter(Boolean);
    const sourcePhrase = asyncSources.length > 0 ? asyncSources.join(', ') : 'background handles';
    orchestrationLines.push(
      `- Async wait → call \`${waitAsyncToolName}\` (\`wakeOn="any"|"all"\`) on ${sourcePhrase} instead of polling; inspect interrupted post-restart handles before retrying.`,
    );
  }
  if (hasBrowser) orchestrationLines.push(browserRouting(availableTools));

  return [
    '## Tooling',
    'Use exact case-sensitive schema names; state blockers honestly on policy denials or missing prerequisites.',
    hasToolSearch ? 'Use `tool_search` (keywords + optional `server`) to discover/load deferred tools.' : '',
    availableTools.has('codemode') ? 'Prefer `codemode` for batch reads, loops, and filtering large payloads.' : '',
    availableTools.has('xopc_tool_describe') && availableTools.has('xopc_tool_execute')
      ? 'Use `xopc_tool_describe` then `xopc_tool_execute` only for unresolved externalTools.' : '',
    mediaCardTools.length > 0
      ? `Prefer built-in async media tools (${mediaCardTools.map((n) => `\`${resolveToolName(n)}\``).join(', ')}) over MCP media tools.`
      : '',
    (hasDeviceEndpointTools || hasDeviceUse || hasToolSearch)
      ? [
          'Current-device requests: call matching `[CURRENT SOURCE DEVICE]` `device__*` directly'
            + (hasToolSearch ? ' (or via `tool_search`)' : '') + '.',
          hasDeviceUse
            ? 'Other devices: `device_use` (`discover`→`select`; never substitute offline/ambiguous).'
            : '',
        ].filter(Boolean).join(' ')
      : '',
    hasPublishArtifacts && !hasRead && !hasWrite && !hasPatch && !hasExec
      ? 'Only publication is available for workspace files; if an edit is required first, report the blocker without publishing.'
      : '',
    !isExternalChannel
      ? 'Reuse tool-returned xopc links verbatim as short Markdown links (never alter params or repeat raw URLs).'
      : '',
    toolLines.length > 0
      ? toolLines.join('\n')
      : !hasToolSearch
        ? '- No tools are registered for this session.'
        : '',
    hasExec
      ? `For long waits, use \`${execToolName}\` with a sufficient timeout instead of rapid polling.`
      : '',
    availableTools.has('xopc_agent') || hasXopcUse
      ? `Agent customization: load/use ${availableTools.has('xopc_agent') ? '`xopc_agent`' : '`xopc_use` mode `agent`'} (target current runtime agent unless named, except built-in baselines \`main\`/\`coder\` are read-only so create a new agent instead; inspect and verify).`
      : '',
    !hasExec && (hasWrite || hasPatch)
      ? 'Without execution, inspect source and callers before editing once, and note tests could not run.'
      : '',
    isExternalChannel
      ? hasSendMedia
        ? `External messaging channel (\`${currentChannel}\`): do not output \`xopc://\` or \`file://\` links; deliver files/images with \`${resolveToolName('send_media')}\`${hasImageGeneration ? ` (\`${resolveToolName('image_generation')}\` delivers new images automatically)` : ''}.`
        : `External messaging channel (\`${currentChannel}\`): do not output \`xopc://\` or \`file://\` links.`
      : (hasWrite || hasExec)
        ? 'Link delivered workspace files with `xopc://workspace/file?path=<workspace-relative-path>` (URL-encoded; never invent HTTP or `file://` URLs).'
        : '',
    hasPublishArtifacts
      ? hasExec
        ? `Default delivery: workspace link. For downloadable copies, declare \`${execToolName}.outputs\` (or \`${resolveToolName('publish_artifacts')}\` if missing a receipt); never republish or publish unedited originals.`
        : `Publish completed user-facing files with \`${resolveToolName('publish_artifacts')}\` (exclude temp/source/test files unless requested). This tool cannot create, edit, or verify content; if editing is unavailable, report the blocker without publishing the original.`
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

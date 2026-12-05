import { isExternalMessagingChannel } from '../../../channels/internal-outbound.js';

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
  data_batch: 'Read or search independent data items together; keep dependent queries separate and check partial results',
  write_file: 'Create new files or intentional complete rewrites',
  apply_patch: 'Apply source edits with patches that begin exactly with *** Begin Patch and end exactly with *** End Patch',
  grep: 'Search file contents for literals, errors, config values, and docs',
  find: 'Find files by glob pattern',
  list_dir: 'List directory contents',
  exec_command: 'Run tests, type checks, builds, package scripts, and safe inspection commands',
  update_plan: 'Keep the current multi-step coding plan visible and accurate',
  web_search: 'Search the web for facts, news, and static documentation',
  web_fetch: 'Fetch and extract readable content from a static URL',
  web_extract: 'Extract structured content from a static URL',
  browser_use: 'Operate the live browser for interactive web apps, JS-rendered sites, forms/filters, authenticated portals, and localhost UI checks (prefer delegate_subagent with mode="browser" for multi-step browsing)',
  send_message: 'Send messages to the current conversation or an explicit configured channel',
  send_media: 'Send media attachments to the current channel',
  publish_artifacts: 'Publish completed requested files; cannot read, edit, or execute',
  user_context_search: 'Search typed user facts, preferences, routines, and current state',
  user_context_get: 'Read one typed user assertion with its scope and authority',
  user_context_update: 'Apply an explicit user confirmation, correction, rejection, or forget request to an existing assertion',
  knowledge_search: 'Search scoped project, workspace, and session knowledge',
  knowledge_get: 'Read one knowledge item returned by search',
  knowledge_write: 'Store a scoped knowledge candidate with provenance',
  session_recall: 'Search exact raw turns in the current session, including compacted history',
  product_search: 'Find existing xopc chats, projects, tasks, or notes and return clickable results',
  session_search: 'List, search, read, or summarize owner chat sessions across agents and projects (supports since/until, agentId, projectId, conversationId)',
  session_status: 'Show session usage/time/model state',
  tool_manual: 'Load built-in usage manuals for complex tools',
  delegate_task: 'Create and manage persistent delegated tasks',
  delegate_subagent: 'Spawn an isolated sub-agent for a bounded subtask (including mode="browser" for live web interaction and UI verification)',
  automation: 'Manage product automations; explicit local create/edit/pause/resume/delete requests authorize that operation without duplicate confirmation',
  skills_list: 'List available skills',
  skill_view: 'Load a skill SKILL.md or sub-documents',
  skill_manage: 'Create or update skills on disk',
  skills_marketplace_search: 'Search and rank skills across Store, ClawHub, and skills.sh without installing',
  skill_install: 'Install a skill from a marketplace or explicit source when the user requests installation; that request is consent, do not ask again',
  todo: 'Manage in-session todo items',
  clarify: 'Ask the user a blocking clarification question',
  request_secret: 'Request credentials securely via a Secret Request Card (never ask for secrets in plain chat; use delivery="file" for shell commands)',
  text_to_speech: 'Send a standalone voice message',
  image: 'Analyze an image with the configured vision model',
  image_generation: 'Generate or revise images asynchronously and inspect existing image jobs in this conversation',
  image_generate: 'Generate images synchronously to workspace files with the configured image model',
  music_generation: 'Create songs or instrumental music asynchronously and inspect existing jobs in this conversation',
  video_draft: 'Prepare or revise a text-to-video or image-to-video draft for user confirmation in this conversation',
  create_share: 'Create a shareable link for workspace files',
  sandbox_list_dir: 'List files and directories inside the isolated cloud sandbox workspace',
  sandbox_read_file: 'Read a UTF-8 file from the isolated cloud sandbox workspace',
  sandbox_write_file: 'Write a UTF-8 file inside the isolated cloud sandbox workspace',
  sandbox_exec_command: 'Execute a shell command inside the isolated cloud sandbox workspace',
  endpoint_export_artifact: 'Export a file from an endpoint into an immutable artifact://sha256/<hex> handle for cross-endpoint transfer',
  endpoint_import_artifact: 'Import an immutable artifact://sha256/<hex> handle onto a target endpoint with server-verified SHA-256 integrity',
};

export function buildToolingSection(params: {
  toolNames?: string[];
  toolSummaries?: Record<string, string>;
  currentChannel?: string;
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

  const extraTools = Array.from(
    new Set(normalizedTools.filter((tool) => !CORE_TOOL_ORDER.includes(tool as (typeof CORE_TOOL_ORDER)[number]))),
  );
  const enabledTools = CORE_TOOL_ORDER.filter((tool) => availableTools.has(tool));
  const toolLines = enabledTools.map((tool) => {
    const summary = CORE_TOOL_SUMMARIES[tool] ?? externalToolSummaries.get(tool);
    const name = resolveToolName(tool);
    return summary ? `- ${name}: ${summary}` : `- ${name}`;
  });
  for (const tool of extraTools.toSorted()) {
    const summary = CORE_TOOL_SUMMARIES[tool] ?? externalToolSummaries.get(tool);
    const name = resolveToolName(tool);
    toolLines.push(summary ? `- ${name}: ${summary}` : `- ${name}`);
  }

  const execToolName = resolveToolName('exec_command');
  const planToolName = resolveToolName('update_plan');
  const readToolName = resolveToolName('read_file');
  const patchToolName = resolveToolName('apply_patch');
  const writeToolName = resolveToolName('write_file');
  const grepToolName = resolveToolName('grep');
  const findToolName = resolveToolName('find');
  const hasDelegate = availableTools.has('delegate_subagent');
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
  const hasToolSearch = availableTools.has('tool_search');
  const hasDeviceEndpointTools = normalizedTools.some((tool) => tool.startsWith('device__'));
  const currentChannel = params.currentChannel?.trim().toLowerCase();
  const isExternalChannel = isExternalMessagingChannel(currentChannel);

  const hasBrowser = availableTools.has('browser_use');
  const orchestrationLines: string[] = [];
  if (hasDelegate) {
    orchestrationLines.push(
      '- Sub-agent delegation → use `delegate_subagent(goal, context?, mode?, capabilities?, toolset?, budgetTier?, maxIterations?, resumeId?)` (light/standard/deep; `implement` for isolated worktree changes; `browser` for isolated live web tasks). Supply facts and a clear stopping condition; resume incomplete work from handoff rather than repeating.',
    );
  }
  if (hasDelegate && hasBrowser) {
    orchestrationLines.push(
      '- Live web & browser UI tasks → call `delegate_subagent(mode="browser", goal, context?)` directly on the first turn whenever the task involves interactive web apps, JS-rendered pages (flights, hotels, shopping, maps, filters, forms), authenticated portals, multi-step browsing, or visually inspecting/testing a `localhost` web UI. Do NOT substitute `curl`, `exec_command`, or `web_fetch` for live web UI workflows (unless the user explicitly asks for a CLI command like `curl`), and avoid running multi-step `browser_use` loops in the main conversation. When the browser sub-agent pauses for user login/CAPTCHA/payment or finishes a flow that needs follow-up on the same tab, call `delegate_subagent(mode="browser", resumeId=...)` to continue in the same open browser session. Reserve `web_search`/`web_fetch` for static documentation, raw text URLs, and simple factual lookups.',
    );
  } else if (hasBrowser) {
    orchestrationLines.push(
      '- Live web & browser UI tasks → use `browser_use` directly for interactive web apps, JS-rendered pages (flights, hotels, shopping, maps, filters, forms), authenticated portals, and `localhost` UI inspection instead of `curl`/`web_fetch`; reserve `web_search`/`web_fetch` for static documentation and simple factual lookups.',
    );
  }


  return [
    '## Tooling',
    'Tool availability (filtered by policy):',
    (hasToolSearch || availableTools.has('xopc_require_connection') || availableTools.has('browser_use'))
      ? 'Use only case-sensitive names in current schemas; never probe invented names. On policy denial or missing prerequisites, state the blocker (unconnected external apps are recoverable via discovery, setup, or browser_use).'
      : 'Use only case-sensitive names in current schemas; never probe invented names. Missing prerequisites: state the blocker without unrelated calls.',
    (availableTools.has('tool_search') || availableTools.has('xopc_tool_execute'))
      ? (availableTools.has('codemode')
        ? 'Use tool_search (with concise keywords and optional server="<name>" to scope or browse an MCP server) to load and call tools directly for focused 1-2 step operations; use codemode when batching >2 calls, looping, or filtering large payloads; externalTools require xopc_tool_describe then xopc_tool_execute.'
        : 'Use tool_search (with concise keywords and optional server="<name>" to scope or browse an MCP server) for tool discovery; externalTools require xopc_tool_describe then xopc_tool_execute.')
      : '',
    mediaCardTools.length > 0
      ? `For user-requested image, music, or video creation in this conversation, always prefer the built-in async media tools (${mediaCardTools.map((n) => `\`${resolveToolName(n)}\``).join(', ')}) directly instead of external MCP media tools; results are delivered automatically to the conversation when ready.`
      : '',
    (hasDeviceEndpointTools || hasDeviceUse || hasToolSearch)
      ? [
          'For requests about the user\'s current device (location/weather/nearby, battery, device info, local calendar, contacts, recent photos, camera, or file picking), check the source device context and call the matching `[CURRENT SOURCE DEVICE]` `device__*` tool directly'
            + (hasToolSearch ? ' (or load it with `tool_search` using concise capability keywords)' : '') + '.',
          hasDeviceUse
            ? 'When targeting another connected device, use `device_use` (`discover` then `select`); never silently substitute another device if the intended one is offline or ambiguous—ask the user to clarify only when multiple candidate devices match. For cross-device location requests (such as checking weather with a phone), load and call the single matching device\'s `get_location` tool directly: the host handles pre-authorized approximate queries directly, prompts in-chat one-time approval when required, and waits automatically if the phone is in the background.'
            : '',
        ].filter(Boolean).join(' ')
      : '',
    hasPublishArtifacts && !hasRead && !hasWrite && !hasPatch && !hasExec
      ? 'Only publication is available for workspace files. For a request to edit then publish, editing is blocked: make no publication call and explain the limitation. Publish an existing file only when the user requests that existing content without an outstanding edit.' : '',
    !isExternalChannel
      ? 'When a tool returns an xopc product link, reuse its exact URL in a Markdown link with a short descriptive label in the user\'s language (for example, [打开会话](url)). Do not invent link parameters, escape the link brackets/parentheses, or wrap a navigation link in a code span. Avoid repeating raw URLs or internal object metadata unless requested.'
      : '',
    toolLines.length > 0
      ? toolLines.join('\n')
      : '- No tools are registered for this session.',
    hasExec ? `For long waits, use \`${execToolName}\` with a sufficient timeout; avoid rapid polling.` : '',
    hasRead
      ? `Use \`${readToolName}\` for targeted file inspection before editing; do not rely on filenames alone. Reuse unchanged content already returned; read again only for changed files, truncation, a failed read, or an unresolved fact.`
      : '',
    hasPatch
      ? `Use \`${patchToolName}\` for source changes; keep patches focused and inspect failures carefully.`
      : '',
    hasWrite
      ? `Use \`${writeToolName}\` only for new files or intentional complete rewrites.`
      : '',
    hasXopcUse && hasRead && hasWrite
      ? `When the user explicitly asks to change or customize the current agent's name, identity, personality, instructions, working style, tools, or workspace, persist the change instead of only drafting advice. Inspect the current state first; use \`${readToolName}\` and \`${writeToolName}\` for the current agent's profile Markdown, and use \`xopc_use\` mode \`agent\` for structured settings. Target only the current runtime agent unless the user names another one, verify the saved result, and ask before consequential capability or scope expansion when intent is ambiguous.`
      : '',
    hasXopcUse
      ? 'When the user explicitly asks to create an Agent, use `xopc_use` mode `agent`: list first, create the Agent without a Project or custom workspace unless the user requests one, verify the result, and clearly identify the created Agent so the user can open its own conversation for further customization.'
      : '',
    hasGrep || hasFind
      ? `Use ${[
          hasGrep ? `\`${grepToolName}\`` : '',
          hasFind ? `\`${findToolName}\`` : '',
        ].filter(Boolean).join(' and ')} for text/file discovery; use code graph or symbol tools when available for definitions and call relationships.`
      : '',
    hasExec
      ? `Use \`${execToolName}\` for local verification and workspace inspection; use file editing tools for routine edits. Commands start in the workspace (use cwd for another directory); run checks directly without shell chains or output filters, and bound output via maxOutputChars.`
      : '',
    !hasExec && (hasWrite || hasPatch) ? 'Without execution, inspect the source and callers/samples before editing, make the bounded edit once, and explicitly note tests could not be run because execution is unavailable.' : '',
    availableTools.has('review_workspace')
      ? `After code changes, use \`${resolveToolName('review_workspace')}\` to inspect the final diff.`
      : '',
    isExternalChannel
      ? hasSendMedia
        ? `You are replying in an external messaging channel (\`${currentChannel}\`). Do not output \`xopc://\` or \`file://\` links because users in external channels cannot open them. When delivering a workspace file or image to the user, send it directly with \`${resolveToolName('send_media')}\`${hasImageGenerate ? ` (newly generated images from \`${resolveToolName('image_generate')}\` are already delivered automatically; use \`${resolveToolName('send_media')}\` to send existing files or resend)` : ''}.`
        : `You are replying in an external messaging channel (\`${currentChannel}\`). Do not output \`xopc://\` or \`file://\` links because users in external channels cannot open them.`
      : (hasWrite || hasExec)
        ? 'When delivering a user-facing workspace file, include a clickable Markdown link in the final response using `xopc://workspace/file?path=<workspace-relative-path>`; URL-encode spaces and special characters, and do not invent an HTTP or `file://` URL.'
        : '',
    hasPublishArtifacts
      ? hasExec
        ? `Default delivery is a link to the completed workspace file. Only when downloadable copies are requested, declare those files in \`${execToolName}.outputs\`; use \`${resolveToolName('publish_artifacts')}\` only for requested downloads still missing a receipt. Keep source, tests and helpers in the workspace unless downloadable copies were explicitly requested. Publication requires a completed requested deliverable; never publish an original file when its requested edit is blocked. A successful receipt completes delivery: do not publish or rerun a check just to attach it again.`
        : `Publish completed user-facing files with \`${resolveToolName('publish_artifacts')}\`; exclude temporary files and source/test attachments unless downloadable copies were requested. This tool cannot create, edit, or verify content. If required editing is unavailable, report the blocker without publishing the original or probing publication.`
      : '',
    hasPlan
      ? `Use \`${planToolName}\` for multi-step coding work: keep exactly one active step when work is in progress, and update it after meaningful progress or review.`
      : '',
    hasToolManual
      ? 'Some complex tools have built-in manuals. Use `tool_manual(tool)` before non-trivial use.'
      : '',
    ...orchestrationLines,
    hasDelegate ? 'Do not poll delegate status in a tight loop; check on-demand or wait for completion.' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function hasSkillsTools(toolNames: string[]): boolean {
  const normalized = new Set(toolNames.map((t) => t.trim().toLowerCase()));
  return normalized.has('skill_view');
}

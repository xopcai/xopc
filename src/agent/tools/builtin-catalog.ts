import { EXTERNAL_TOOL_NAMES } from '../external-tools/gateway-tools.js';

export type BuiltinToolCategory =
  | 'files'
  | 'web'
  | 'memory'
  | 'orchestration'
  | 'personal'
  | 'workspace'
  | 'media'
  | 'skills'
  | 'discovery'
  | 'devices';

export type BuiltinToolExposure = 'eager' | 'deferred' | 'system' | 'hidden';

export type BuiltinToolScope =
  | 'all'
  | 'assistant_only'
  | 'task_execution'
  | 'subagent_research'
  | 'policy_only';

export type BuiltinToolDeferredGroup =
  | 'workspace'
  | 'schedule'
  | 'browser'
  | 'media'
  | 'delivery'
  | 'memory'
  | 'skills_mcp'
  | 'devices'
  | 'personal'
  | 'orchestration';

export interface BuiltinToolCatalogEntry {
  readonly id: string;
  readonly category: BuiltinToolCategory;
  readonly exposure: BuiltinToolExposure;
  readonly eagerForAgents?: readonly string[];
  readonly deferredGroup?: BuiltinToolDeferredGroup;
  readonly readOnly: boolean;
  readonly scope: BuiltinToolScope;
  readonly promptSummary: string;
  readonly description: {
    readonly en: string;
    readonly zh: string;
  };
}

/**
 * Single source of truth for all built-in xopc agent tools.
 *
 * Consumed by:
 * - Gateway configuration UI catalog (`src/gateway/agent-builtin-tools.ts`)
 * - Core tool exposure policy (`src/agent/tools/toolExposure.ts`)
 * - System prompt tooling section (`src/agent/prompt/sections/tooling.ts`)
 * - Tool contract parity tests (`src/agent/tools/__tests__/builtin-catalog-contract.test.ts`)
 */
export const BUILTIN_TOOL_CATALOG = [
  // 1. Read, search, edit & command execution
  {
    id: 'read_file',
    category: 'files',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Read workspace files, attachments (media://), documents (PDF/Office), and images',
    description: {
      en: 'Read workspace files, attachments (media://), documents (PDF/Office), and images.',
      zh: '读取工作区文件、附件（media://）、文档（PDF/Office）与图片。',
    },
  },
  {
    id: 'list_dir',
    category: 'files',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'List directory contents',
    description: {
      en: 'List files and folders in a directory.',
      zh: '列出目录中的文件和文件夹。',
    },
  },
  {
    id: 'grep',
    category: 'files',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search file contents',
    description: {
      en: 'Search file contents for text or patterns.',
      zh: '在文件内容中搜索文本或模式。',
    },
  },
  {
    id: 'find',
    category: 'files',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Find files by glob pattern',
    description: {
      en: 'Find files and folders by name or path.',
      zh: '按名称或路径查找文件和文件夹。',
    },
  },
  {
    id: 'write_file',
    category: 'files',
    exposure: 'eager',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Create new files or complete rewrites',
    description: {
      en: 'Create or replace a file in the workspace.',
      zh: '在工作区中创建或覆盖文件。',
    },
  },
  {
    id: 'apply_patch',
    category: 'files',
    exposure: 'eager',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Apply source edits (`*** Begin Patch` ... `*** End Patch`)',
    description: {
      en: 'Apply precise, reviewable changes to workspace files.',
      zh: '对工作区文件应用精确且便于审查的修改。',
    },
  },
  {
    id: 'exec_command',
    category: 'files',
    exposure: 'eager',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Run commands and manage background jobs (status/wait/stdin/resize/list/cancel)',
    description: {
      en: 'Run shell commands and manage background jobs in the workspace.',
      zh: '在工作区中运行终端命令并管理后台任务。',
    },
  },
  {
    id: 'worktree_delivery',
    category: 'files',
    exposure: 'deferred',
    eagerForAgents: ['coder'],
    deferredGroup: 'orchestration',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Inspect, apply, or discard changes from an isolated git worktree',
    description: {
      en: 'Inspect, commit, or deliver changes from an isolated git worktree.',
      zh: '检查、提交或交付隔离 Git Worktree 中的代码变更。',
    },
  },

  // 2. Web & browser
  {
    id: 'web_search',
    category: 'web',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search the web for facts and static docs',
    description: {
      en: 'Search the web for current information.',
      zh: '搜索互联网中的最新信息。',
    },
  },
  {
    id: 'web_fetch',
    category: 'web',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Fetch readable or structured content (optional instruction) from a static URL',
    description: {
      en: 'Fetch readable or extracted content from a web address.',
      zh: '获取或按指令提取网页地址中的可读内容。',
    },
  },
  {
    id: 'browser',
    category: 'web',
    exposure: 'deferred',
    deferredGroup: 'browser',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Run Playwright JavaScript (`page`, `playbooks`, `state`) in the live browser',
    description: {
      en: 'Navigate and interact with websites in a guarded browser sandbox.',
      zh: '在受控浏览器沙箱中访问并操作网页。',
    },
  },
  {
    id: 'browser_request_input',
    category: 'web',
    exposure: 'deferred',
    deferredGroup: 'browser',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Collect website logins, OTPs, or missing personal details securely via Vault or modal',
    description: {
      en: 'Request secure webpage form input via Vault selection or a secure modal and fill directly without exposing plaintext.',
      zh: '通过密码本选择或安全弹窗收集网页登录账密、验证码或个人资料并零知识直填页面。',
    },
  },
  {
    id: 'browser_takeover',
    category: 'web',
    exposure: 'deferred',
    deferredGroup: 'browser',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Hand the live browser tab to the user for QR login, CAPTCHA, payment, or manual steps',
    description: {
      en: 'Request direct user browser takeover for QR sign-in, CAPTCHA, payment confirmation, or manual interaction.',
      zh: '在扫码登录、人机验证、支付确认等场景发起一步直达的浏览器人工接管。',
    },
  },

  // 3. Memory, sessions & search
  {
    id: 'memory_search',
    category: 'memory',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search Markdown memory notes across ~/.xopc/memory/',
    description: {
      en: 'Search persistent Markdown memory notes.',
      zh: '搜索持久化 Markdown 记忆笔记。',
    },
  },
  {
    id: 'memory_write',
    category: 'memory',
    exposure: 'eager',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Save, update, pin, or forget persistent Markdown memory notes',
    description: {
      en: 'Save, update, pin, or forget persistent Markdown memory notes.',
      zh: '保存、更新、置顶或遗忘持久化记忆笔记。',
    },
  },
  {
    id: 'memory_read',
    category: 'memory',
    exposure: 'deferred',
    deferredGroup: 'memory',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Read a Markdown memory file from ~/.xopc/memory/',
    description: {
      en: 'Read a Markdown memory file.',
      zh: '读取一篇 Markdown 记忆文件。',
    },
  },
  {
    id: 'session_search',
    category: 'memory',
    exposure: 'deferred',
    deferredGroup: 'memory',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search/read current (scope="current") or other owner sessions across agents and projects',
    description: {
      en: 'Search current or previous conversation sessions.',
      zh: '搜索当前或过去的对话会话。',
    },
  },
  {
    id: 'product_search',
    category: 'memory',
    exposure: 'deferred',
    deferredGroup: 'memory',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Find xopc chats, projects, tasks, or notes',
    description: {
      en: 'Search across xopc projects, notes, tasks, and workspace records.',
      zh: '跨项目、笔记、任务等工作区对象进行统一检索。',
    },
  },
  {
    id: 'session_status',
    category: 'memory',
    exposure: 'deferred',
    deferredGroup: 'memory',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Show session usage/time/model state',
    description: {
      en: 'Inspect the current session status and usage.',
      zh: '查看当前会话状态和用量。',
    },
  },

  // 4. Orchestration, planning, delegation & interaction
  {
    id: 'update_plan',
    category: 'orchestration',
    exposure: 'deferred',
    eagerForAgents: ['coder'],
    deferredGroup: 'orchestration',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Track the current multi-step plan',
    description: {
      en: 'Create and update the progress plan for a task.',
      zh: '创建并更新任务的执行计划。',
    },
  },
  {
    id: 'delegate_subagent',
    category: 'orchestration',
    exposure: 'eager',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Spawn an isolated sub-agent (supports parallel calls, background:true, mode="browser" / "coding")',
    description: {
      en: 'Delegate a focused subtask to a sub-agent.',
      zh: '将明确的子任务委派给子智能体。',
    },
  },
  {
    id: 'wait_async',
    category: 'orchestration',
    exposure: 'deferred',
    deferredGroup: 'orchestration',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Event-driven wait, status, list, or cancel for background commands and sub-agents',
    description: {
      en: 'Wait for background commands or delegated subtasks to finish.',
      zh: '等待后台命令或委派子任务执行完成。',
    },
  },
  {
    id: 'clarify',
    category: 'orchestration',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Ask a blocking clarification question',
    description: {
      en: 'Ask the user a structured clarification question.',
      zh: '向用户提出结构化的澄清问题。',
    },
  },
  {
    id: 'request_secret',
    category: 'orchestration',
    exposure: 'deferred',
    deferredGroup: 'orchestration',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Request credentials via Secret Request Card (never in plain chat)',
    description: {
      en: 'Collect credentials or secrets securely from the user without exposing them in chat.',
      zh: '安全向用户收集凭据或密钥，避免明文暴露在对话中。',
    },
  },
  {
    id: 'delegate_task',
    category: 'personal',
    exposure: 'eager',
    readOnly: false,
    scope: 'assistant_only',
    promptSummary: 'Create, manage, and read results of persistent background tasks',
    description: {
      en: 'Create and manage persistent delegated tasks from the personal assistant.',
      zh: '从个人助手创建和管理持久委派任务。',
    },
  },
  {
    id: 'task_collaboration',
    category: 'orchestration',
    exposure: 'eager',
    readOnly: false,
    scope: 'task_execution',
    promptSummary: 'Read task handoffs and coordinate progress or questions during task execution',
    description: {
      en: 'Read task handoffs and coordinate progress or questions during task execution.',
      zh: '在任务执行期间读取交接上下文并同步进度或提问。',
    },
  },

  // 5. Personal assistant proactivity & inbox (Ada only)
  {
    id: 'follow_up',
    category: 'personal',
    exposure: 'deferred',
    deferredGroup: 'personal',
    readOnly: false,
    scope: 'assistant_only',
    promptSummary: 'Manage personal proactivity settings and inspect or stop legacy follow-ups',
    description: {
      en: 'Manage personal proactivity settings and inspect or resolve legacy follow-ups.',
      zh: '管理个人助手主动性设置，并查看或停止历史跟进事项。',
    },
  },
  {
    id: 'inbox',
    category: 'personal',
    exposure: 'deferred',
    deferredGroup: 'personal',
    readOnly: false,
    scope: 'assistant_only',
    promptSummary: 'Inspect and triage pending Proactive Inbox items (drafts, alerts, digests)',
    description: {
      en: 'Review and triage proactive inbox items in the personal assistant.',
      zh: '在个人助手中查看并分拣主动收件箱条目。',
    },
  },

  // 6. Workspace objects, settings, schedules & interactive UI
  {
    id: 'xopc_use',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Operate xopc projects, notes, tasks, local apps, and setup flows',
    description: {
      en: 'Operate xopc projects, notes, tasks, local apps, previews, and setup flows.',
      zh: '操作项目、笔记、任务、本地应用、对话预览与引导配置等对象。',
    },
  },
  {
    id: 'xopc_settings',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Inspect and configure xopc settings with typed parameters and rollback',
    description: {
      en: 'Inspect and safely update xopc settings with typed validation and rollback.',
      zh: '查看并安全修改 xopc 系统设置，支持风险校验与回滚。',
    },
  },
  {
    id: 'xopc_agent',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'List, inspect, create, or patch xopc Agents with typed parameters',
    description: {
      en: 'List, inspect, create, or update xopc agents and profiles.',
      zh: '查看、创建或更新 xopc 智能体及其配置档案。',
    },
  },
  {
    id: 'xopc_chat_preview',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Create, revise, or inspect interactive HTML/CSS/JS previews in chat',
    description: {
      en: 'Create, revise, or inspect lightweight interactive HTML/CSS/JS previews in chat.',
      zh: '在当前会话中创建、修订或查看交互式 HTML/CSS/JS 预览与微应用。',
    },
  },
  {
    id: 'automation',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'schedule',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Manage standalone scheduled/event automations (explicit local requests authorize directly)',
    description: {
      en: 'Create and manage scheduled or recurring automations.',
      zh: '创建和管理定时或重复执行的自动化。',
    },
  },
  {
    id: 'chat_schedule',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'schedule',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Create, propose, inspect, pause, or stop an in-chat sidecar Watch or follow-up reminder',
    description: {
      en: 'Schedule delayed or recurring follow-up prompts in the current conversation.',
      zh: '在当前会话中安排延迟或定期触发的跟进提醒。',
    },
  },
  {
    id: 'emit_a2ui_surface',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Emit an interactive A2UI surface card in the current conversation',
    description: {
      en: 'Emit an interactive A2UI surface inside supported conversations.',
      zh: '在支持的会话中输出交互式 A2UI 界面。',
    },
  },
  {
    id: 'update_a2ui_surface',
    category: 'workspace',
    exposure: 'deferred',
    deferredGroup: 'workspace',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Update an active A2UI surface in place',
    description: {
      en: 'Update an active interactive A2UI surface in place.',
      zh: '原地更新当前会话中的交互式 A2UI 界面。',
    },
  },

  // 7. Messaging, media & sharing
  {
    id: 'send_message',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'delivery',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Send messages to the current or configured channel',
    description: {
      en: 'Send a message through the current or configured channel.',
      zh: '通过当前或已配置的渠道发送消息。',
    },
  },
  {
    id: 'send_media',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'delivery',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Send media attachments to the current channel',
    description: {
      en: 'Send an image, audio, video, or file.',
      zh: '发送图片、音频、视频或文件。',
    },
  },
  {
    id: 'publish_artifacts',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'delivery',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Publish completed requested files (cannot read/edit/execute)',
    description: {
      en: 'Publish workspace files as deliverable session or task artifacts.',
      zh: '将工作区文件发布为可交付的会话或任务产物。',
    },
  },
  {
    id: 'create_share',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'delivery',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Create a shareable link for workspace files',
    description: {
      en: 'Create a shareable link for supported content.',
      zh: '为受支持的内容创建分享链接。',
    },
  },
  {
    id: 'text_to_speech',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'media',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Send a standalone voice message',
    description: {
      en: 'Convert text into spoken audio.',
      zh: '将文本转换为语音音频。',
    },
  },
  {
    id: 'image_generation',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'media',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Generate or revise images',
    description: {
      en: 'Generate or edit images from instructions.',
      zh: '根据指令生成或编辑图片。',
    },
  },
  {
    id: 'music_generation',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'media',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Create songs/music asynchronously in this conversation',
    description: {
      en: 'Generate music tracks in async media conversations.',
      zh: '在异步媒体会话中生成音乐作品。',
    },
  },
  {
    id: 'video_draft',
    category: 'media',
    exposure: 'deferred',
    deferredGroup: 'media',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Prepare/revise a video draft for confirmation',
    description: {
      en: 'Create video draft jobs in async media conversations.',
      zh: '在异步媒体会话中创建视频草稿任务。',
    },
  },

  // 8. Skills & MCP setup
  {
    id: 'skills_list',
    category: 'skills',
    exposure: 'deferred',
    deferredGroup: 'skills_mcp',
    readOnly: true,
    scope: 'all',
    promptSummary: 'List installed skills or search skill marketplaces (source="marketplace")',
    description: {
      en: 'List installed skills or search skill marketplaces.',
      zh: '列出已安装技能或搜索技能市场。',
    },
  },
  {
    id: 'skill_view',
    category: 'skills',
    exposure: 'eager',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Load a skill SKILL.md or resource',
    description: {
      en: 'Read the instructions for a selected skill.',
      zh: '读取指定技能的使用说明。',
    },
  },
  {
    id: 'skill_manage',
    category: 'skills',
    exposure: 'deferred',
    deferredGroup: 'skills_mcp',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Manage and install skills (status/enable/disable/install/create/edit/patch/delete)',
    description: {
      en: 'Install, create, update, enable, disable, or remove managed skills.',
      zh: '安装、创建、更新、启用、停用或移除托管技能。',
    },
  },
  {
    id: 'mcp_setup',
    category: 'skills',
    exposure: 'deferred',
    deferredGroup: 'skills_mcp',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Discover, configure, authenticate, or manage MCP servers in conversation',
    description: {
      en: 'Discover, configure, authenticate, or manage MCP servers in conversation.',
      zh: '在对话中发现、配置、授权或管理 MCP 服务。',
    },
  },

  // 9. Discovery, CodeMode & external connectors
  {
    id: 'tool_search',
    category: 'discovery',
    exposure: 'system',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search and load deferred built-in tools, MCP tools, and connector tools on demand',
    description: {
      en: 'Search and load deferred built-in tools, MCP tools, and connector tools on demand.',
      zh: '按需搜索并加载延迟暴露的内置工具、MCP 工具与连接器工具。',
    },
  },
  {
    id: 'codemode',
    category: 'discovery',
    exposure: 'system',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Batch allowed read, browser, and MCP calls inside a sandboxed JavaScript script',
    description: {
      en: 'Batch allowed read, browser, and MCP calls inside a sandboxed JavaScript script.',
      zh: '在沙箱 JavaScript 脚本中批量编排只读、浏览器与 MCP 调用。',
    },
  },
  {
    id: EXTERNAL_TOOL_NAMES.search,
    category: 'discovery',
    exposure: 'hidden',
    readOnly: true,
    scope: 'policy_only',
    promptSummary: 'Allow external connector discovery through tool search',
    description: {
      en: 'Allow external connector discovery through tool search.',
      zh: '允许通过工具发现检索外部连接器与扩展能力。',
    },
  },
  {
    id: EXTERNAL_TOOL_NAMES.describe,
    category: 'discovery',
    exposure: 'deferred',
    deferredGroup: 'skills_mcp',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Load the exact contract for an external tool returned by tool_search',
    description: {
      en: 'Load the exact contract for an external tool.',
      zh: '读取外部工具的完整调用约定。',
    },
  },
  {
    id: EXTERNAL_TOOL_NAMES.execute,
    category: 'discovery',
    exposure: 'deferred',
    deferredGroup: 'skills_mcp',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Execute a selected external tool with its exact contract revision and validated input',
    description: {
      en: 'Execute a selected external tool with validated input.',
      zh: '使用已验证的参数执行选定的外部工具。',
    },
  },
  {
    id: EXTERNAL_TOOL_NAMES.requireConnection,
    category: 'discovery',
    exposure: 'system',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Request user authorization, installation, or account selection for an integration',
    description: {
      en: 'Request user authorization, installation, or account selection for an integration.',
      zh: '请求用户为外部集成完成授权、安装或账号选择。',
    },
  },
  {
    id: EXTERNAL_TOOL_NAMES.updateConnectionObjective,
    category: 'discovery',
    exposure: 'system',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Update or cancel an objective currently waiting for a connection',
    description: {
      en: 'Update or cancel an objective currently waiting for a connection.',
      zh: '更新或取消当前等待连接授权的挂起目标。',
    },
  },

  // 10. Devices, local companion projects & remote sandboxes
  {
    id: 'device_use',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Discover connected devices and select the execution device for a task',
    description: {
      en: 'Discover connected devices and select the execution device for a task.',
      zh: '发现已连接设备并为当前任务选择执行设备。',
    },
  },
  {
    id: 'companion_project_list',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'List authorized local desktop projects or files inside a mounted project',
    description: {
      en: 'List authorized local desktop projects or files inside a mounted project.',
      zh: '列出已连接桌面端授权挂载的本地项目或项目目录文件。',
    },
  },
  {
    id: 'companion_project_read',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Read a source file from an authorized local desktop project',
    description: {
      en: 'Read a UTF-8 file from an authorized local desktop project.',
      zh: '读取已连接桌面端授权本地项目中的文件内容。',
    },
  },
  {
    id: 'companion_project_grep',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Search text or regex matches inside an authorized local desktop project',
    description: {
      en: 'Search text or regex patterns inside an authorized local desktop project.',
      zh: '在已连接桌面端授权本地项目中搜索文本或正则匹配。',
    },
  },
  {
    id: 'companion_project_git',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Inspect git branch, status, and diff inside an authorized local desktop project',
    description: {
      en: 'Inspect git branch, status, and diff inside an authorized local desktop project.',
      zh: '查看已连接桌面端授权本地项目的 Git 状态与差异。',
    },
  },
  {
    id: 'companion_project_edit',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Patch or write a file inside an authorized local desktop project',
    description: {
      en: 'Apply patches or write files inside an authorized local desktop project.',
      zh: '在已连接桌面端授权本地项目中修补或写入文件。',
    },
  },
  {
    id: 'companion_project_exec',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Run dev/test/lint/build commands inside an authorized local desktop project',
    description: {
      en: 'Run commands inside an authorized local desktop project with remote approval when needed.',
      zh: '在已连接桌面端授权本地项目中运行开发或测试命令。',
    },
  },
  {
    id: 'companion_coding_run',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Start or resume a local desktop coding agent run (Claude Code / Codex) inside an authorized project',
    description: {
      en: 'Start or resume a local desktop coding agent run inside an authorized project.',
      zh: '在已连接桌面端授权本地项目中启动或续跑本地编码智能体任务。',
    },
  },
  {
    id: 'companion_coding_status',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Inspect status and output of a running local desktop coding job',
    description: {
      en: 'Inspect status and progress of a local desktop coding agent job.',
      zh: '查看桌面端本地编码智能体任务的运行状态与输出。',
    },
  },
  {
    id: 'companion_coding_cancel',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Cancel an active local desktop coding job',
    description: {
      en: 'Cancel a running local desktop coding agent job.',
      zh: '取消正在运行的桌面端本地编码智能体任务。',
    },
  },
  {
    id: 'companion_coding_respond',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Send an approval or follow-up reply to a waiting local desktop coding job',
    description: {
      en: 'Respond to a waiting prompt or approval from a local desktop coding agent job.',
      zh: '向等待中的桌面端本地编码智能体任务发送回复或审批决定。',
    },
  },
  {
    id: 'companion_coding_diff',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Inspect the unified git diff produced by a local desktop coding job',
    description: {
      en: 'Inspect the unified git diff and changed files from a local coding agent job.',
      zh: '查看桌面端本地编码智能体任务产出的完整 Git Diff 与变更文件列表。',
    },
  },
  {
    id: 'companion_coding_finalize',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Merge, keep branch, or discard a completed local coding agent Git worktree',
    description: {
      en: 'Merge, keep, or discard a completed local coding agent Git worktree branch.',
      zh: '合并、保留分支或清理桌面端本地编码任务产出的 Git Worktree。',
    },
  },
  {
    id: 'sandbox_list_dir',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'List files in isolated cloud sandbox',
    description: {
      en: 'List files and directories inside a remote execution sandbox.',
      zh: '列出远端执行沙箱工作区中的文件与目录。',
    },
  },
  {
    id: 'sandbox_read_file',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: true,
    scope: 'all',
    promptSummary: 'Read UTF-8 file in cloud sandbox',
    description: {
      en: 'Read a text file from a remote execution sandbox.',
      zh: '从远端执行沙箱工作区读取文本文件。',
    },
  },
  {
    id: 'sandbox_write_file',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Write UTF-8 file in cloud sandbox',
    description: {
      en: 'Write a text file inside a remote execution sandbox.',
      zh: '在远端执行沙箱工作区写入文本文件。',
    },
  },
  {
    id: 'sandbox_exec_command',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Run shell command in cloud sandbox',
    description: {
      en: 'Run a shell command inside a remote execution sandbox.',
      zh: '在远端执行沙箱工作区中运行终端命令。',
    },
  },
  {
    id: 'endpoint_export_artifact',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Export endpoint file to artifact://sha256/<hex>',
    description: {
      en: 'Export a file from an endpoint into an immutable artifact handle.',
      zh: '从端点导出文件并生成不可变的产物句柄。',
    },
  },
  {
    id: 'endpoint_import_artifact',
    category: 'devices',
    exposure: 'deferred',
    deferredGroup: 'devices',
    readOnly: false,
    scope: 'all',
    promptSummary: 'Import artifact://sha256/<hex> onto target endpoint',
    description: {
      en: 'Import a verified artifact handle onto a target endpoint.',
      zh: '将已校验的产物句柄导入到目标端点。',
    },
  },
] as const satisfies readonly BuiltinToolCatalogEntry[];

export const BUILTIN_TOOL_BY_ID: ReadonlyMap<string, BuiltinToolCatalogEntry> = new Map(
  BUILTIN_TOOL_CATALOG.map((entry) => [entry.id, entry]),
);

export const BUILTIN_TOOL_IDS: readonly string[] = BUILTIN_TOOL_CATALOG.map((entry) => entry.id);

export const BUILTIN_DEFERRED_GROUP_LABELS: Readonly<Record<BuiltinToolDeferredGroup, string>> = {
  workspace: 'workspace(project/note/task/app/ui)',
  schedule: 'schedule/watch',
  browser: 'browser',
  media: 'media',
  delivery: 'delivery/share',
  memory: 'recall/status',
  skills_mcp: 'skills/mcp/connectors',
  devices: 'devices/sandbox/local-project',
  personal: 'personal',
  orchestration: 'planning/async',
};

export const BUILTIN_DEFERRED_GROUP_ORDER: readonly BuiltinToolDeferredGroup[] = [
  'browser',
  'workspace',
  'schedule',
  'memory',
  'media',
  'delivery',
  'skills_mcp',
  'devices',
  'personal',
  'orchestration',
];

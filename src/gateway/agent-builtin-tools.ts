import { EXTERNAL_TOOL_NAMES } from '../agent/external-tools/index.js';

export type GatewayBuiltinToolSummary = {
  id: string;
  description: { en: string; zh: string };
};

/** Built-in agent tools exposed by the gateway configuration UI. */
export const GATEWAY_BUILTIN_TOOLS = [
  // Read & search
  { id: 'read_file', description: { en: 'Read workspace files, attachments (media://), documents (PDF/Office), and images.', zh: '读取工作区文件、附件（media://）、文档（PDF/Office）与图片。' } },
  { id: 'list_dir', description: { en: 'List files and folders in a directory.', zh: '列出目录中的文件和文件夹。' } },
  { id: 'grep', description: { en: 'Search file contents for text or patterns.', zh: '在文件内容中搜索文本或模式。' } },
  { id: 'find', description: { en: 'Find files and folders by name or path.', zh: '按名称或路径查找文件和文件夹。' } },
  { id: 'web_search', description: { en: 'Search the web for current information.', zh: '搜索互联网中的最新信息。' } },
  { id: 'web_fetch', description: { en: 'Fetch readable or extracted content from a web address.', zh: '获取或按指令提取网页地址中的可读内容。' } },
  { id: 'session_status', description: { en: 'Inspect the current session status and usage.', zh: '查看当前会话状态和用量。' } },

  // Edit files & delivery
  { id: 'write_file', description: { en: 'Create or replace a file in the workspace.', zh: '在工作区中创建或覆盖文件。' } },
  { id: 'apply_patch', description: { en: 'Apply precise, reviewable changes to workspace files.', zh: '对工作区文件应用精确且便于审查的修改。' } },
  { id: 'worktree_delivery', description: { en: 'Inspect, commit, or deliver changes from an isolated git worktree.', zh: '检查、提交或交付隔离 Git Worktree 中的代码变更。' } },

  // Run commands & code
  { id: 'exec_command', description: { en: 'Run shell commands and manage background jobs in the workspace.', zh: '在工作区中运行终端命令并管理后台任务。' } },
  { id: 'codemode', description: { en: 'Batch allowed read, browser, and MCP calls inside a sandboxed JavaScript script.', zh: '在沙箱 JavaScript 脚本中批量编排只读、浏览器与 MCP 调用。' } },
  { id: 'wait_async', description: { en: 'Wait for background commands or delegated subtasks to finish.', zh: '等待后台命令或委派子任务执行完成。' } },

  // Memory & search
  { id: 'memory_search', description: { en: 'Search persistent Markdown memory notes.', zh: '搜索持久化 Markdown 记忆笔记。' } },
  { id: 'memory_read', description: { en: 'Read a Markdown memory file.', zh: '读取一篇 Markdown 记忆文件。' } },
  { id: 'memory_write', description: { en: 'Save, update, pin, or forget persistent memory notes.', zh: '保存、更新、置顶或遗忘持久化记忆笔记。' } },
  { id: 'session_search', description: { en: 'Search current or previous conversation sessions.', zh: '搜索当前或过去的对话会话。' } },
  { id: 'product_search', description: { en: 'Search across xopc projects, notes, tasks, and workspace records.', zh: '跨项目、笔记、任务等工作区对象进行统一检索。' } },

  // Browser, devices & remote sandboxes
  { id: 'browser', description: { en: 'Navigate and interact with websites in a guarded browser sandbox.', zh: '在受控浏览器沙箱中访问并操作网页。' } },
  { id: 'device_use', description: { en: 'Discover connected devices and select the execution device for a task.', zh: '发现已连接设备并为当前任务选择执行设备。' } },
  { id: 'sandbox_list_dir', description: { en: 'List files and directories inside a remote execution sandbox.', zh: '列出远端执行沙箱工作区中的文件与目录。' } },
  { id: 'sandbox_read_file', description: { en: 'Read a text file from a remote execution sandbox.', zh: '从远端执行沙箱工作区读取文本文件。' } },
  { id: 'sandbox_write_file', description: { en: 'Write a text file inside a remote execution sandbox.', zh: '在远端执行沙箱工作区写入文本文件。' } },
  { id: 'sandbox_exec_command', description: { en: 'Run a shell command inside a remote execution sandbox.', zh: '在远端执行沙箱工作区中运行终端命令。' } },
  { id: 'endpoint_export_artifact', description: { en: 'Export a file from an endpoint into an immutable artifact handle.', zh: '从端点导出文件并生成不可变的产物句柄。' } },
  { id: 'endpoint_import_artifact', description: { en: 'Import a verified artifact handle onto a target endpoint.', zh: '将已校验的产物句柄导入到目标端点。' } },

  // Messaging, media & sharing
  { id: 'send_message', description: { en: 'Send a message through the current or configured channel.', zh: '通过当前或已配置的渠道发送消息。' } },
  { id: 'send_media', description: { en: 'Send an image, audio, video, or file.', zh: '发送图片、音频、视频或文件。' } },
  { id: 'publish_artifacts', description: { en: 'Publish workspace files as deliverable session or task artifacts.', zh: '将工作区文件发布为可交付的会话或任务产物。' } },
  { id: 'create_share', description: { en: 'Create a shareable link for supported content.', zh: '为受支持的内容创建分享链接。' } },
  { id: 'text_to_speech', description: { en: 'Convert text into spoken audio.', zh: '将文本转换为语音音频。' } },
  { id: 'image_generation', description: { en: 'Generate or edit images from instructions.', zh: '根据指令生成或编辑图片。' } },
  { id: 'music_generation', description: { en: 'Generate music tracks in async media conversations.', zh: '在异步媒体会话中生成音乐作品。' } },
  { id: 'video_draft', description: { en: 'Create video draft jobs in async media conversations.', zh: '在异步媒体会话中创建视频草稿任务。' } },

  // Delegation, collaboration & planning
  { id: 'update_plan', description: { en: 'Create and update the progress plan for a task.', zh: '创建并更新任务的执行计划。' } },
  { id: 'delegate_subagent', description: { en: 'Delegate a focused subtask to a sub-agent.', zh: '将明确的子任务委派给子智能体。' } },
  { id: 'delegate_task', description: { en: 'Create and manage persistent delegated tasks from the personal assistant.', zh: '从个人助手创建和管理持久委派任务。' } },
  { id: 'task_collaboration', description: { en: 'Read task handoffs and coordinate progress or questions during task execution.', zh: '在任务执行期间读取交接上下文并同步进度或提问。' } },
  { id: 'research_checkpoint', description: { en: 'Save intermediate research findings and remaining steps inside research sub-agents.', zh: '在研究子智能体中保存阶段性调研结果与待办步骤。' } },
  { id: 'clarify', description: { en: 'Ask the user a structured clarification question.', zh: '向用户提出结构化的澄清问题。' } },
  { id: 'request_secret', description: { en: 'Collect credentials or secrets securely from the user without exposing them in chat.', zh: '安全向用户收集凭据或密钥，避免明文暴露在对话中。' } },

  // Workspace objects, automations & proactivity
  { id: 'xopc_use', description: { en: 'Operate xopc projects, notes, calendar, tasks, local apps, previews, and setup flows.', zh: '操作项目、笔记、日历、任务、本地应用、对话预览与引导配置等对象。' } },
  { id: 'xopc_settings', description: { en: 'Inspect and safely update xopc settings with typed validation and rollback.', zh: '查看并安全修改 xopc 系统设置，支持风险校验与回滚。' } },
  { id: 'xopc_agent', description: { en: 'List, inspect, create, or update xopc agents and profiles.', zh: '查看、创建或更新 xopc 智能体及其配置档案。' } },
  { id: 'automation', description: { en: 'Create and manage scheduled or recurring automations.', zh: '创建和管理定时或重复执行的自动化。' } },
  { id: 'chat_schedule', description: { en: 'Schedule delayed or recurring follow-up prompts in the current conversation.', zh: '在当前会话中安排延迟或定期触发的跟进提醒。' } },
  { id: 'follow_up', description: { en: 'Create, inspect, or resolve tracked follow-up matters in the personal assistant.', zh: '在个人助手中创建、跟踪或结案持续关注事项。' } },
  { id: 'inbox', description: { en: 'Review and triage proactive inbox items in the personal assistant.', zh: '在个人助手中查看并分拣主动收件箱条目。' } },
  { id: 'emit_a2ui_surface', description: { en: 'Emit an interactive A2UI surface inside supported conversations.', zh: '在支持的会话中输出交互式 A2UI 界面。' } },
  { id: 'update_a2ui_surface', description: { en: 'Update an active interactive A2UI surface in place.', zh: '原地更新当前会话中的交互式 A2UI 界面。' } },

  // Skills, MCP & external connectors
  { id: 'skills_list', description: { en: 'List installed skills or search skill marketplaces.', zh: '列出已安装技能或搜索技能市场。' } },
  { id: 'skill_view', description: { en: 'Read the instructions for a selected skill.', zh: '读取指定技能的使用说明。' } },
  { id: 'skill_manage', description: { en: 'Install, create, update, enable, disable, or remove managed skills.', zh: '安装、创建、更新、启用、停用或移除托管技能。' } },
  { id: 'mcp_setup', description: { en: 'Discover, configure, authenticate, or manage MCP servers in conversation.', zh: '在对话中发现、配置、授权或管理 MCP 服务。' } },
  { id: 'tool_search', description: { en: 'Search and load deferred built-in tools, MCP tools, and connector tools on demand.', zh: '按需搜索并加载延迟暴露的内置工具、MCP 工具与连接器工具。' } },
  { id: EXTERNAL_TOOL_NAMES.search, description: { en: 'Allow external connector discovery through tool search.', zh: '允许通过工具发现检索外部连接器与扩展能力。' } },
  { id: EXTERNAL_TOOL_NAMES.describe, description: { en: 'Load the exact contract for an external tool.', zh: '读取外部工具的完整调用约定。' } },
  { id: EXTERNAL_TOOL_NAMES.execute, description: { en: 'Execute a selected external tool with validated input.', zh: '使用已验证的参数执行选定的外部工具。' } },
  { id: EXTERNAL_TOOL_NAMES.requireConnection, description: { en: 'Request user authorization, installation, or account selection for an integration.', zh: '请求用户为外部集成完成授权、安装或账号选择。' } },
  { id: EXTERNAL_TOOL_NAMES.updateConnectionObjective, description: { en: 'Update or cancel an objective currently waiting for a connection.', zh: '更新或取消当前等待连接授权的挂起目标。' } },
] as const satisfies readonly GatewayBuiltinToolSummary[];

export const GATEWAY_BUILTIN_TOOL_IDS = GATEWAY_BUILTIN_TOOLS.map(({ id }) => id);

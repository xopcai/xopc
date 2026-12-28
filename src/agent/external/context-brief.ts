import { productReferenceDeepLink } from '@xopcai/gateway-contract';

import type { ExternalContextAccess } from '../../agent-config/schema.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { DEFAULT_EXTERNAL_CONTEXT_ACCESS } from './mcp-bridge.js';
import { loadConfig } from '../../config/loader.js';
import type { Config } from '../../config/schema.js';
import { buildMediaGenerationContextPrompt } from '../../media/generation-prompt-context.js';
import { ProjectContextRepository } from '../../projects/project-context-repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { listCollaborationRules } from '../../storage/sqlite/collaboration-rule-repository.js';
import { getSessionMetadata } from '../../storage/sqlite/session-read-repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { getUserProfileSnapshot, listUserGoals } from '../../user-model/index.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ExternalContextBrief');

const MAX_CONTEXT_SECTIONS_CHARS = 2_000;

function clip(value: string | undefined, max: number): string {
  const cleaned = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

/**
 * Build a concise, privacy-filtered warm context brief for external runtimes
 * (Codex `developerInstructions`, ACP `systemPrompt`, Claude `--append-system-prompt`).
 * Respects both `execution.contextAccess` and `resolveUserContextSessionAccess`.
 */
export function buildExternalWarmContextBrief(params: {
  conversationId: string;
  projectId?: string;
  contextAccess?: ExternalContextAccess;
  builtInMcpMounted: boolean;
  cfg?: Config;
}): string | undefined {
  const accessTier: ExternalContextAccess = params.contextAccess ?? DEFAULT_EXTERNAL_CONTEXT_ACCESS;
  if (accessTier === 'off') return undefined;

  const contextSections: string[] = [];

  try {
    const cfg = params.cfg ?? loadConfig();
    const userAccess = resolveUserContextSessionAccess(cfg, params.conversationId);
    const matchesProject = (scope: { type: string; id?: string }) =>
      !params.projectId
      || scope.type === 'global'
      || scope.type === 'workspace'
      || (scope.type === 'project' && scope.id === params.projectId);

    if (userAccess.userModel) {
      const userLines: string[] = [];
      const profile = getUserProfileSnapshot();
      const identityBits = [
        profile.callName ? `Preferred name: ${clip(profile.callName, 60)}` : '',
        profile.role ? `Role: ${clip(profile.role, 80)}` : '',
        profile.timezone ? `Timezone: ${clip(profile.timezone, 40)}` : '',
        profile.locale ? `Locale: ${clip(profile.locale, 24)}` : '',
      ].filter(Boolean);
      if (identityBits.length > 0) {
        userLines.push(identityBits.join(' | '));
      }

      const rules = listCollaborationRules()
        .filter((rule) => rule.status === 'active' && matchesProject(rule.scope))
        .sort((a, b) => b.priority - a.priority)
        .slice(0, 6);
      if (rules.length > 0) {
        userLines.push('Collaboration rules:');
        for (const rule of rules) {
          const stmt = clip(rule.statement, 160);
          if (stmt) userLines.push(`- ${stmt}`);
        }
      }

      const goals = listUserGoals()
        .filter((goal) => goal.status === 'active' && matchesProject(goal.scope))
        .slice(0, 3);
      if (goals.length > 0) {
        userLines.push('Active goals:');
        for (const goal of goals) {
          const title = clip(goal.title, 100);
          const outcome = clip(goal.desiredOutcome, 120);
          if (title) userLines.push(`- ${title}${outcome ? `: ${outcome}` : ''}`);
        }
      }

      if (userLines.length > 0) {
        contextSections.push(`## User Context\n${userLines.join('\n')}`);
      }
    }
  } catch (error) {
    log.debug({ err: error, conversationId: params.conversationId }, 'Skipped user context section in external brief');
  }

  const sourceChannel = (() => {
    try {
      return getSessionMetadata(params.conversationId)?.sourceChannel;
    } catch {
      return undefined;
    }
  })();
  const isExternalChannel = isExternalMessagingChannel(sourceChannel);

  if (params.projectId) {
    try {
      const project = new ProjectStore().get(params.projectId);
      if (project) {
        const projectLink = !isExternalChannel
          ? `, link: ${productReferenceDeepLink({ kind: 'project', id: project.id })}`
          : '';
        const projectLines: string[] = [`Project: ${clip(project.name, 120)} (id: ${project.id}${projectLink})`];
        const summary = clip(project.brief || project.description, 360);
        if (summary) projectLines.push(`Summary: ${summary}`);
        const outcome = clip(project.outcome, 200);
        if (outcome) projectLines.push(`Target outcome: ${outcome}`);
        if (project.successCriteria?.length) {
          const items = project.successCriteria.slice(0, 3).map((s) => clip(s, 100)).filter(Boolean);
          if (items.length > 0) projectLines.push(`Success criteria: ${items.join('; ')}`);
        }
        if (project.nonGoals?.length) {
          const items = project.nonGoals.slice(0, 3).map((s) => clip(s, 100)).filter(Boolean);
          if (items.length > 0) projectLines.push(`Non-goals: ${items.join('; ')}`);
        }
        const pinnedContext = new ProjectContextRepository().list(project.id, 6).slice(0, 4);
        if (pinnedContext.length > 0) {
          projectLines.push('Key context & links:');
          for (const item of pinnedContext) {
            const detail = item.summary ? ` — ${clip(item.summary, 90)}` : '';
            const ref = item.url || (item.target !== item.title ? item.target : '');
            projectLines.push(`- ${clip(item.title, 80)}${ref ? ` (${clip(ref, 120)})` : ''}${detail}`);
          }
        }
        contextSections.push(`## Active Project\n${projectLines.join('\n')}`);
      }
    } catch (error) {
      log.debug({ err: error, projectId: params.projectId }, 'Skipped project section in external brief');
    }
  }

  try {
    const mediaGenPrompt = buildMediaGenerationContextPrompt(params.conversationId);
    if (mediaGenPrompt) {
      contextSections.push(mediaGenPrompt);
    }
  } catch (error) {
    log.debug({ err: error, conversationId: params.conversationId }, 'Skipped media generation section in external brief');
  }

  let mcpSection: string | undefined;
  if (params.builtInMcpMounted && (accessTier === 'read_only' || accessTier === 'read_write')) {
    const modeLabel = accessTier === 'read_write' ? 'read/write' : 'read-only';
    const browserEnabled = (() => {
      try {
        return (params.cfg ?? loadConfig()).browser.enabled !== false;
      } catch {
        return true;
      }
    })();

    const lines: string[] = [
      `## xopc MCP Tools (${modeLabel})`,
      'You are running inside **xopc**, the user’s host workspace. Whenever the user asks to create, schedule, organize, track, or manage workspace objects, ALWAYS prefer xopc’s built-in `xopc_*` MCP tools over your own runtime-native features (such as local schedule/cron tools, OS crontab/launchd, runtime-private todo/task lists, local memory/notes files, or private browser/subagent tools) so everything persists natively in the user’s xopc UI — unless the user explicitly asks to use your runtime’s local mechanism.',
    ];

    if (accessTier === 'read_write') {
      lines.push(
        'Host-first routing (use these xopc MCP tools by default):',
        '- Scheduled / recurring / event-driven tasks (定时任务 / 自动化): `xopc_automations_create` / `update` / `set_enabled` / `run` / `delete` (do NOT use runtime-local cron/schedule tools or OS crontab). For ongoing watch/follow-up attached to this chat (e.g. watching PR comments/CI, anomaly alerts, periodic check-ins), probe read-only first; call `xopc_chat_schedule_create` for concrete low-risk monitors/reminders, or `xopc_chat_schedule_propose` (with `initialWatcherState` JSON baseline) when ambiguous or high-risk, and `xopc_chat_schedule_stop` when verified complete.',
        '- Projects (项目): `xopc_projects_create` / `update` / `delete` / `create_milestone` / `create_update` / `save_context` (use `xopc_projects_save_context` for high-value PR/doc/Slack links, key entry files, or decisions).',
        '- Tasks (任务): `xopc_tasks_create` (default `capture` for backlog/ready, or `activation: { mode: "start", executor: { kind: "agent", agentId } }` to start immediately) and `xopc_tasks_command` / `update` / `delete` (do NOT substitute runtime-private todo lists for durable user tasks).',
        '- Sessions (会话): `xopc_sessions_create` / `update` / `delete` and `xopc_sessions_list` / `xopc_sessions_search` / `xopc_sessions_read`.',
        '- Notes, Calendar & Memory (笔记 / 日历 / 记忆): `xopc_notes_create` / `capture` / `append` / `update` / `delete`, `xopc_calendar_create` / `agenda` / `list` / `update` / `delete`, `xopc_knowledge_write` / `xopc_knowledge_search` / `xopc_user_context_profile`, and `xopc_workspace_search` / `xopc_files_*`.',
        '- Agents, Delegation & Spaces: `xopc_agents_*`, `xopc_agent_runs_*`, and `xopc_local_apps_*`.',
        '- Rich Interactive UI (交互卡片 / 预览 / MCP Apps): default to plain Markdown (or ```chart blocks for standalone charts); use `xopc_ui_surface_emit` / `xopc_ui_surface_update` (read `xopc://ui/a2ui-guide` for schema) for interactive A2UI forms, comparison cards, progress boards, or KPI dashboards; use `xopc_chat_preview_create` / `revise` / `get` for custom interactive HTML/CSS/JS previews; use `xopc_mcp_apps_list_tools` + `xopc_mcp_apps_call` when invoking third-party MCP tools that expose `_meta.ui` MCP Apps so xopc renders them inline.',
        '- Media, Image Generation & Deliverables (生图 / 媒体与文件交付): prefer `xopc_media_generate_image` when asked to draw or generate/edit images (uses xopc’s configured image model and attaches results directly inline). Whenever you create images, charts, audio, video, or final user-facing files via scripts/commands (e.g. PNG/SVG/MP4/MP3/PDF/HTML/PPTX/DOCX), call `xopc_media_send` or `xopc_artifacts_publish` so xopc renders them inline with preview/lightbox and delivers them on messaging channels. Use `xopc_share_create` for share links, `xopc_media_tts` for voice replies, `xopc_media_music_generation` for songs/instrumentals, and `xopc_media_video_draft` for video drafts.',
      );
      if (browserEnabled) {
        lines.push(
          '- Web Browsing (浏览器): use `xopc_browser_read({})` for a snapshot of the current tab and `xopc_browser_act({code, idempotencyKey})` for Playwright scripts (pass a fresh unique `idempotencyKey` per distinct action). For login, CAPTCHA, MFA or payment, request user takeover with `await user.takeover({category, reason})`. Never bypass these checks.',
        );
      }
      lines.push(
        isExternalChannel
          ? `- External Messaging Channel (\`${sourceChannel}\`): do NOT output \`xopc://\` or \`file://\` links.`
          : '- Clickable Links & Inline Images (可点击内部链接与内联图片): when citing or delivering xopc objects (notes, projects, tasks, automations, sessions, calendar events, agents, apps), reuse the Markdown `Open in xopc:` link returned by `xopc_*` tools (format `[Title](xopc://open?kind=<note|project|task|automation|session|calendar_event|agent|local_app>&id=<id>)`). Link delivered or modified workspace files with `[filename](xopc://workspace/file?path=<url-encoded-relative-path>)` (optional `&line=<n>`), and embed workspace images inline with `![caption](xopc://workspace/file?path=<url-encoded-relative-path>)`; never invent HTTP or `file://` URLs.',
      );
    } else {
      lines.push(
        'Read-only workspace tools available: `xopc_workspace_search`, `xopc_projects_*`, `xopc_notes_*`, `xopc_tasks_*`, `xopc_files_*`, `xopc_sessions_list` / `xopc_sessions_search` / `xopc_sessions_read`, `xopc_automations_list` / `get` / `history`, `xopc_calendar_agenda` / `list`, `xopc_user_context_profile` / `xopc_knowledge_search`, `xopc_agents_list` / `xopc_agent_runs_agents`, and `xopc_local_apps_list`.',
        'If the user asks to create/modify xopc objects (automations, projects, tasks, sessions, notes, calendar events) while this agent is in read-only/plan mode, do NOT work around it with OS crontab or runtime-private substitutes — inform the user that switching context access to read/write (or exiting plan mode) enables direct creation in xopc.',
        'For ongoing chat-attached watching (e.g. PR comments/CI, anomaly alerts, periodic check-ins), probe read-only first; call `xopc_chat_schedule_create` for concrete low-risk monitors/reminders, or `xopc_chat_schedule_propose` (with `initialWatcherState`) when ambiguous or high-risk, and `xopc_chat_schedule_stop` when verified complete.',
        'For rich interactive UI in this chat, you can also call `xopc_ui_surface_emit` / `xopc_ui_surface_update` (A2UI v1.0 cards; see `xopc://ui/a2ui-guide`) and `xopc_chat_preview_create` / `revise` / `get` (sandboxed HTML/CSS/JS previews); keep surrounding prose to 1-2 short sentences.',
      );
      if (browserEnabled) {
        lines.push(
          'For read-only web inspection, use `xopc_browser_read({})` to inspect an existing browser session. Navigation requires write access.',
        );
      }
      lines.push(
        isExternalChannel
          ? `You are replying in an external messaging channel (\`${sourceChannel}\`). Do not output \`xopc://\` or \`file://\` links.`
          : 'When referencing xopc objects returned by `xopc_*` tools, reuse their Markdown `Open in xopc:` link (`[Title](xopc://open?kind=...&id=...)`). Link workspace files with `[filename](xopc://workspace/file?path=<url-encoded-relative-path>)` (optional `&line=<n>`), and embed workspace images inline with `![caption](xopc://workspace/file?path=<url-encoded-relative-path>)`; never invent HTTP or `file://` URLs.',
      );
    }

    mcpSection = lines.join('\n');
  }

  const finalSections: string[] = [];
  if (contextSections.length > 0) {
    const contextBody = contextSections.join('\n\n');
    finalSections.push(
      contextBody.length > MAX_CONTEXT_SECTIONS_CHARS
        ? `${contextBody.slice(0, MAX_CONTEXT_SECTIONS_CHARS - 1).trimEnd()}…`
        : contextBody,
    );
  }
  if (mcpSection) {
    // Never truncate the host-platform routing policy & MCP tool instructions.
    finalSections.push(mcpSection);
  }

  if (finalSections.length === 0) return undefined;
  return `<xopc_context>\n${finalSections.join('\n\n')}\n</xopc_context>`;
}

import { productReferenceDeepLink } from '@xopcai/gateway-contract';

import type { ExternalContextAccess } from '../../agent-config/schema.js';
import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { DEFAULT_EXTERNAL_CONTEXT_ACCESS, resolveBuiltInCapabilityIds } from './mcp-bridge.js';
import { loadConfig } from '../../config/loader.js';
import type { Config } from '../../config/schema.js';
import { summarizeDeferredDomains } from '../../mcp/capability-registry.js';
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
  agentId?: string;
  projectId?: string;
  contextAccess?: ExternalContextAccess;
  builtInMcpMounted: boolean;
  grantedCapabilityIds?: readonly string[];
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
        const summary = clip(project.description || project.brief, 800);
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
    const cfg = params.cfg ?? (() => {
      try { return loadConfig(); } catch { return undefined; }
    })();
    const grantedIds = params.grantedCapabilityIds ?? resolveBuiltInCapabilityIds({
      contextAccess: accessTier,
      agentId: params.agentId,
      conversationId: params.conversationId,
      cfg,
    });
    const granted = new Set(grantedIds);
    const modeLabel = accessTier === 'read_write' ? 'read/write' : 'read-only';

    const lines: string[] = [
      `## xopc Host Workspace (${modeLabel})`,
      'You are running inside **xopc**. For durable workspace objects (automations, chat watches, projects, tasks, notes, memory, sessions, spaces) or host media/UI delivery, ALWAYS prefer xopc MCP tools over runtime-private cron/todo/memory/browser tools unless the user asks for a runtime-local mechanism.',
    ];

    const directOutlets: string[] = [];
    if (granted.has('xopc.media.generate_image') || granted.has('xopc.media.send') || granted.has('xopc.artifacts.publish')) {
      const mediaTools = [
        granted.has('xopc.media.generate_image') ? '`xopc_media_generate_image`' : '',
        granted.has('xopc.media.send') ? '`xopc_media_send`' : '',
        granted.has('xopc.artifacts.publish') ? '`xopc_artifacts_publish`' : '',
      ].filter(Boolean).join(' / ');
      directOutlets.push(`Media & deliverables: use ${mediaTools} so images/audio/video/files render inline with lightbox and send natively on messaging channels.`);
    }
    if (granted.has('xopc.ui_surface.emit') || granted.has('xopc.chat_preview.create')) {
      directOutlets.push('Rich UI: default to Markdown/```chart; escalate to `xopc_ui_surface_emit` (read `xopc://guides/a2ui`) or `xopc_chat_preview_create` for interactive cards/previews.');
    }
    if (granted.has('xopc.browser.read')) {
      const hasInteractive = granted.has('xopc.browser.request_input') || granted.has('xopc.browser.takeover');
      directOutlets.push(
        granted.has('xopc.browser.act')
          ? hasInteractive
            ? 'Browser: `xopc_browser_read` + `xopc_browser_act` + `xopc_browser_request_input` (logins/OTP/personal info via Vault) + `xopc_browser_takeover` (CAPTCHA/QR/payment/manual steps; never bypass).'
            : 'Browser: `xopc_browser_read` + `xopc_browser_act` (use `await user.takeover({category, reason})` for login/CAPTCHA/MFA/payment; never bypass).'
          : 'Browser (read-only): `xopc_browser_read` to inspect the active tab.',
      );
    }
    if (granted.has('xopc.task_worker.handoff_read')) {
      directOutlets.push(
        'Delegated Task Mode: treat `<original-user-request>` as authoritative for intent and external side-effect boundaries; use `xopc_task_handoff_read` for pinned sources, `xopc_task_report_progress` for major milestones, `xopc_task_ask_owner` (then end turn) when genuinely blocked on a user decision, and `xopc_task_ack_instruction` when receiving owner follow-ups.',
      );
    }
    for (const outlet of directOutlets) lines.push(`- ${outlet}`);

    const deferredDomains = summarizeDeferredDomains(grantedIds);
    if (deferredDomains.length > 0) {
      lines.push(
        `- Progressive domains (call \`xopc_discover({ query | domain })\` → \`xopc_call({ capability, input, idempotencyKey? })\`): ${deferredDomains.join(', ')}.`,
      );
    }

    if (accessTier === 'read_only') {
      lines.push(
        '- Read-only/plan mode: do NOT work around write restrictions with OS crontab or runtime-private substitutes; tell the user read/write mode enables direct creation in xopc.',
      );
    }

    lines.push(
      isExternalChannel
        ? `- External channel (\`${sourceChannel}\`): do NOT output \`xopc://\` or \`file://\` links.`
        : '- Links & inline images: reuse `Open in xopc:` links (`[Title](xopc://open?kind=...&id=...)`), link workspace files as `[file](xopc://workspace/file?path=<encoded>)`, and embed workspace images as `![caption](xopc://workspace/file?path=<encoded>)`; never invent `http://` or `file://` URLs.',
    );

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

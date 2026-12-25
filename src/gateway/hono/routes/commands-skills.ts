import {
  chatSkillsQuerySchema,
  deleteSkillQuerySchema,
  installHubSkillBodySchema,
  installMarketplaceSkillBodySchema,
  patchSkillEnabledBodySchema,
  patchWorkspaceTrustBodySchema,
  skillsMarketplaceQuerySchema,
  workspaceTrustQuerySchema,
} from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { resolveDefaultAgentId } from '../../../agent/agent-scope.js';
import {
  isSkillInstallTarget,
  type SkillInstallTarget,
} from '../../../agent/skills/install-target.js';
import { isRegisteredProvider } from '../../../agent/skills/skills-marketplace.js';
import { commandRegistry } from '../../../chat-commands/index.js';
import { resolveEffectiveAgentProfile } from '../../../config/agent-profile.js';
import { ProjectService } from '../../../projects/index.js';
import { getProjectForSession } from '../../../projects/workspace.js';
import { buildReviewContext, resolveGitRoot } from '../../../review/review-git.js';
import { effectiveWorkspacePathForSession, projectWorkspacePath } from '../../../session/session-workspace.js';
import { getSessionMetadata } from '../../../storage/sqlite/session-repository.js';
import { defineGatewayRoute } from './define-route.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const BUNDLE_ID = 'commands-skills';

function parseMarketplaceProviderQuery(raw: string | undefined): string | undefined {
  const v = raw?.trim().toLowerCase();
  if (v && isRegisteredProvider(v)) return v;
  return undefined;
}

function optionalSkillInstallTarget(value: unknown): SkillInstallTarget | undefined {
  if (value == null || value === '') return undefined;
  return isSkillInstallTarget(value) ? value : undefined;
}

function skillHubInstallStatus(err: unknown): 400 | 409 | 502 {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('already exists')) return 409;
  if (
    message.startsWith('HTTP ') ||
    message.includes('fetching archive') ||
    message.includes('git clone failed') ||
    message.includes('Git operation failed')
  ) {
    return 502;
  }
  return 400;
}

export function registerCommandsSkillsRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  // ========== Chat slash commands (CommandRegistry) ==========

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/commands',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const all = commandRegistry.list();
      const commands = all
        .filter((cmd) => cmd.scope.includes('global') || cmd.scope.includes('private'))
        .map((cmd) => ({
          id: cmd.id,
          name: cmd.name,
          aliases: cmd.aliases ?? [],
          description: cmd.description,
          category: cmd.category,
          scope: cmd.scope,
          acceptsArgs: cmd.acceptsArgs ?? false,
          acceptsContext: cmd.acceptsContext ?? false,
          examples: cmd.examples ?? [],
        }));
      const extensionCommands = all
        .filter((cmd) => cmd.category === 'extension')
        .map((cmd) => ({
          id: cmd.id,
          name: cmd.name,
          description: cmd.description,
          extensionId: cmd.id.startsWith('ext.') ? cmd.id.split('.')[1] : undefined,
        }));
      return c.json({ ok: true, payload: { commands, extensionCommands } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/review/context',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const conversationId = c.req.query('conversationId')?.trim();
      try {
        const agentId = c.req.query('agentId')?.trim();
        const projectId = c.req.query('projectId')?.trim();
        const project = !conversationId && projectId ? new ProjectService().get(projectId) : null;
        if (!conversationId && projectId && !project) throw new Error('Project not found');
        const workspace = conversationId
          ? effectiveWorkspacePathForSession(
            service.getConfig(),
            conversationId,
            null,
            getProjectForSession(conversationId),
          )
          : projectWorkspacePath(project) ?? resolveEffectiveAgentProfile(agentId || resolveDefaultAgentId()).resolvedWorkspacePath;
        const cwd = await resolveGitRoot(workspace);
        const payload = await buildReviewContext(cwd);
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'REVIEW_CONTEXT_FAILED',
              message: err instanceof Error ? err.message : 'Failed to load review context',
            },
          },
          400,
        );
      }
    },
  });

  // ========== Skills (managed global skills under ~/.xopc/skills) ==========

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/chat/skills',
    bundleId: BUNDLE_ID,
    querySchema: chatSkillsQuerySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, query }) => {
      if (query.conversationId && !getSessionMetadata(query.conversationId)) {
        return c.json({ ok: false, error: 'Conversation not found' }, 404);
      }
      const agentId = query.agentId || resolveDefaultAgentId();
      const payload = query.conversationId
        ? await service.marketplace.getSessionSkillsApi(query.conversationId)
        : service.marketplace.getAgentSkillsApi(agentId);
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/chat/workspace-trust',
    bundleId: BUNDLE_ID,
    querySchema: workspaceTrustQuerySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, query }) => {
      if (!getSessionMetadata(query.conversationId)) {
        return c.json({ ok: false, error: 'Conversation not found' }, 404);
      }
      const payload = await service.marketplace.getSessionWorkspaceTrustApi(query.conversationId);
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/chat/workspace-trust',
    bundleId: BUNDLE_ID,
    bodySchema: patchWorkspaceTrustBodySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, body }) => {
      if (!getSessionMetadata(body.conversationId)) {
        return c.json({ ok: false, error: 'Conversation not found' }, 404);
      }
      const payload = await service.marketplace.setSessionWorkspaceTrustApi(body.conversationId, body.trusted);
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/chat/capabilities',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const payload = service.agentService.getCapabilityCatalog(c.req.query('conversationId')?.trim());
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const payload = service.marketplace.getSkillsApi();
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/status',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const payload = service.marketplace.getSkillsStatusApi();
      return c.json({ ok: true, payload });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/:skillName/content',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      const raw = c.req.param('skillName');
      if (!raw) {
        return c.json({ ok: false, error: 'Missing skill name' }, 400);
      }
      let skillName: string;
      try {
        skillName = decodeURIComponent(raw);
      } catch {
        return c.json({ ok: false, error: 'Invalid skill name' }, 400);
      }
      const data = service.marketplace.getSkillMarkdownSource(skillName);
      if (!data) {
        return c.json({ ok: false, error: 'Skill not found' }, 404);
      }
      return c.json({ ok: true, payload: data });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/skills/reload',
    bundleId: BUNDLE_ID,
    handler: ({ c }) => {
      service.marketplace.reloadSkills();
      return c.json({ ok: true });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'patch',
    path: '/api/skills/enabled',
    bundleId: BUNDLE_ID,
    bodySchema: patchSkillEnabledBodySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: ({ c, body }) => {
      try {
        service.marketplace.patchSkillEnabled(body.skillName, body.enabled);
        return c.json({ ok: true });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Update failed' },
          400,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/marketplace',
    bundleId: BUNDLE_ID,
    querySchema: skillsMarketplaceQuerySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, query }) => {
      const provider = parseMarketplaceProviderQuery(query.provider);
      try {
        const payload = await service.marketplace.fetchSkillsCatalog(
          {
            q: query.q,
            page: query.page,
            pageSize: query.pageSize,
            sort: query.sort,
            category: query.category,
          },
          provider,
        );
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Marketplace request failed' },
          502,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/marketplace/provider',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const info = await service.marketplace.getSkillsProvider();
      return c.json({ ok: true, payload: info });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/marketplace/providers',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const [providers, current] = await Promise.all([
        service.marketplace.getSkillsProviders(),
        service.marketplace.getSkillsProvider(),
      ]);
      return c.json({ ok: true, payload: { providers, current: current.provider } });
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/marketplace/categories',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const provider = parseMarketplaceProviderQuery(c.req.query('provider'));
      const locale = c.req.query('locale')
        ?? c.req.header('X-XOPC-Locale')
        ?? c.req.header('Accept-Language')?.split(',')[0];
      try {
        const payload = await service.marketplace.fetchSkillsCategories(provider, locale);
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Marketplace categories failed' },
          502,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'get',
    path: '/api/skills/marketplace/packages/:pkgName',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      const raw = c.req.param('pkgName');
      if (!raw) {
        return c.json({ ok: false, error: 'Missing package name' }, 400);
      }
      let pkgName: string;
      try {
        pkgName = decodeURIComponent(raw);
      } catch {
        return c.json({ ok: false, error: 'Invalid package name' }, 400);
      }
      try {
        const provider = parseMarketplaceProviderQuery(c.req.query('provider'));
        const payload = await service.marketplace.fetchSkillsPackageDetail(pkgName, provider);
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Marketplace request failed' },
          502,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/skills/marketplace/install',
    bundleId: BUNDLE_ID,
    bodySchema: installMarketplaceSkillBodySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, body }) => {
      const provider = parseMarketplaceProviderQuery(body.provider);
      try {
        const payload = await service.marketplace.installSkill({
          name: body.name,
          version: body.version,
          overwrite: body.overwrite,
          provider,
          target: body.target,
        });
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Install failed' },
          400,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/skills/hub/install',
    bundleId: BUNDLE_ID,
    bodySchema: installHubSkillBodySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: async ({ c, body }) => {
      try {
        const payload = await service.marketplace.installSkillFromSource({
          source: body.source,
          ref: body.ref,
          path: body.path,
          skillId: body.skillId,
          target: body.target,
          force: body.force,
          strictScan: body.strictScan,
        });
        return c.json({ ok: true, payload });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Install failed' },
          skillHubInstallStatus(err),
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'post',
    path: '/api/skills/upload',
    bundleId: BUNDLE_ID,
    handler: async ({ c }) => {
      let body: Record<string, unknown>;
      try {
        body = await c.req.parseBody({ all: true });
      } catch {
        return c.json({ ok: false, error: 'Invalid multipart body' }, 400);
      }
      const file = body['file'];
      if (!file || typeof file !== 'object') {
        return c.json({ ok: false, error: 'Missing file field' }, 400);
      }
      let buf: Buffer;
      if (file instanceof File) {
        buf = Buffer.from(await file.arrayBuffer());
      } else if (typeof (file as Blob).arrayBuffer === 'function') {
        buf = Buffer.from(await (file as Blob).arrayBuffer());
      } else {
        return c.json({ ok: false, error: 'Invalid file upload' }, 400);
      }
      const skillIdRaw = body['skillId'];
      const overwriteRaw = body['overwrite'];
      const skillId = typeof skillIdRaw === 'string' && skillIdRaw.trim() ? skillIdRaw.trim() : undefined;
      const overwrite =
        overwriteRaw === 'true' ||
        overwriteRaw === true ||
        overwriteRaw === '1';
      const targetRaw = body['target'];
      const target = optionalSkillInstallTarget(targetRaw);
      if (targetRaw != null && targetRaw !== '' && !target) {
        return c.json({ ok: false, error: 'Expected target to be "workspace" or "global"' }, 400);
      }

      try {
        const result = service.marketplace.installSkillZip(buf, { skillId, overwrite, target });
        return c.json({ ok: true, payload: result });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Install failed' },
          400,
        );
      }
    },
  });

  defineGatewayRoute(authenticated, {
    method: 'delete',
    path: '/api/skills/:id',
    bundleId: BUNDLE_ID,
    querySchema: deleteSkillQuerySchema,
    errorFormat: 'legacy-ok-error-string',
    handler: ({ c, query }) => {
      const id = c.req.param('id');
      if (!id) {
        return c.json({ ok: false, error: 'Missing id' }, 400);
      }
      try {
        service.marketplace.deleteSkill(id, query.target);
        return c.json({ ok: true });
      } catch (err) {
        return c.json(
          { ok: false, error: err instanceof Error ? err.message : 'Delete failed' },
          400,
        );
      }
    },
  });
}

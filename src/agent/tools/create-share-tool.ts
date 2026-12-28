/**
 * Agent tool: create_share
 *
 * Hands a generated artefact (file, folder, HTML site) to the share-auto
 * pipeline and returns a public URL the model can paste into its reply.
 *
 * Public internet sharing publishes through the dedicated xopc-share service
 * (`static_site` / `file_artifact`). Private local direct links are only used
 * when explicitly requested (`delivery: 'private_local'`) or on non-Cloud
 * private networks when hosted sharing is unavailable for eligible local-only
 * artifacts (directories / large binaries).
 */
import { Type } from '@sinclair/typebox';
import { basename, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { AgentTool, type AgentToolResult } from '@earendil-works/pi-agent-core';
import { turnOutcomeKindFromFileName } from '@xopcai/gateway-contract';

import { assertWorkspaceTreeReadable, checkedFilePath } from '../sandbox/fileAccess.js';
import type { Config } from '../../config/schema.js';
import { resolveGatewayEffectiveHost } from '../../config/gateway-bind.js';
import { resolveReverseProxyPublicUrl } from '../../gateway/public-url.js';
import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';
import {
  HostedFileArtifactBuilder,
  HostedFileArtifactError,
  isHostedFileArtifactEligible,
  publishHostedFileArtifact,
} from '../../share/hosted-file-publication.js';
import {
  HostedPublicationPublisher,
  HostedShareAuthorizationError,
  HostedShareBindingStore,
} from '../../share/hosted-session-share.js';
import { publishHostedStaticSite } from '../../share/hosted-static-site-publish.js';
import {
  audienceDefaults,
  decideShareKind,
  makeDescription,
  makeTitle,
  probeShareTarget,
  rememberStagedSite,
  stageSingleHtmlAsSite,
  type ShareAudience,
  type ShareAutoMode,
} from '../../share/share-auto.js';
import { resolveShareConfig } from '../../share/share-config.js';
import { getShareStore } from '../../share/share-store.js';
import { scheduleThumbnail } from '../../share/share-thumbnail.js';
import { resolveShareUrl, resolveSiteShareUrl } from '../../share/share-url.js';
import { mergeWithDefaults as resolveSiteShareConfigFromRaw } from '../../share/site-share-config.js';
import { getSiteShareStore } from '../../share/site-share-store.js';
import {
  resolveToolLocale,
  shareToolErrorLine,
  shareToolSuccessLines,
} from '../../i18n/share-tool-bundle.js';
import { resolvePathUnderWorkspace } from './tool-paths.js';

const CreateShareSchema = Type.Object({
  filePath: Type.String({
    description:
      'File or folder to share. Relative paths resolve under the agent workspace; absolute paths are used as given (must be inside the workspace).',
  }),
  audience: Type.Optional(Type.Enum(
    { friend: 'friend', colleague: 'colleague', public: 'public' },
    {
      description:
        'Who the recipient is — controls default TTL/view caps. friend=3d unlimited, colleague=7d unlimited, public=24h capped at 100 views. Default: friend.',
    },
  )),
  delivery: Type.Optional(Type.Enum(
    { auto: 'auto', hosted: 'hosted', private_local: 'private_local' },
    {
      description:
        "Delivery target. Default 'auto' prefers xopc-share hosted public links; 'hosted' requires xopc-share; 'private_local' serves directly on LAN/Tailnet/self-hosted domain only.",
    },
  )),
  title: Type.Optional(Type.String({ description: 'Override title shown on the social card. Default: file basename without extension.' })),
  description: Type.Optional(Type.String({ description: 'Optional 1-line description for the social card.' })),
  mode: Type.Optional(Type.Enum(
    { auto: 'auto', 'force-file': 'force-file', 'force-site': 'force-site', 'force-zip': 'force-zip' },
    { description: "Override routing. Default 'auto'. Use 'force-site' to publish a single HTML as a hosted page." },
  )),
  ttlMs: Type.Optional(Type.Number({ description: 'Optional custom time-to-live in milliseconds.' })),
  maxViews: Type.Optional(Type.Union([Type.Number(), Type.Null()], { description: 'Optional custom view limit (null for unlimited).' })),
});

type CreateShareParams = {
  filePath: string;
  audience?: ShareAudience;
  delivery?: 'auto' | 'hosted' | 'private_local';
  title?: string;
  description?: string;
  mode?: ShareAutoMode;
  ttlMs?: number;
  maxViews?: number | null;
};

export interface CreateShareToolDeps {
  workspace: string;
  getConfig: () => Config | undefined;
  getAgentId?: () => string | undefined;
  getLocale?: () => string | undefined;
}

export function isShareToolAvailable(cfg: Config | undefined): boolean {
  if (!cfg || !cfg.gateway) return false;
  const gw = cfg.gateway as Record<string, unknown>;
  const fileEnabled = (gw.share as { enabled?: boolean } | undefined)?.enabled !== false;
  const siteEnabled = (gw.siteShare as { enabled?: boolean } | undefined)?.enabled !== false;
  return fileEnabled || siteEnabled;
}

function gatewayPortOf(cfg: Config | undefined): number {
  return cfg?.gateway?.port ?? 18790;
}

function hashCreator(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
}

export function createCreateShareTool(deps: CreateShareToolDeps): AgentTool {
  const { workspace, getConfig } = deps;

  return {
    name: 'create_share',
    description:
      'Create a share link for a file, folder, or HTML site. Public shares publish through xopc-share (HTML as live pages, supported files as hosted file shares). Returns shareUrl + thumbnailUrl + expiry.',
    parameters: CreateShareSchema,
    label: '🔗 Create Share',

    async execute(
      _toolCallId: string,
      params: any,
      _signal?: AbortSignal,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const p = params as CreateShareParams;
      const audience: ShareAudience = p.audience ?? 'friend';
      const mode: ShareAutoMode = p.mode ?? 'auto';
      const cloudCell = isCloudCellMode();
      const requestedDelivery = p.delivery ?? (cloudCell ? 'hosted' : 'auto');
      const locale = resolveToolLocale(deps.getLocale?.());

      if (cloudCell && requestedDelivery === 'private_local') {
        return errorResult(locale, 'Local direct sharing is unavailable in Cloud mode. Use hosted delivery instead.');
      }

      const cfg = getConfig();
      const shareCfg = resolveShareConfig(
        (cfg?.gateway as Record<string, unknown> | undefined)?.share,
      );
      const siteCfg = resolveSiteShareConfigFromRaw(
        (cfg?.gateway as Record<string, unknown> | undefined)?.siteShare,
      );
      const gatewayHost = cfg ? resolveGatewayEffectiveHost(cfg) : '127.0.0.1';
      const gatewayPort = gatewayPortOf(cfg);
      const reverseProxyPublicUrl = resolveReverseProxyPublicUrl(cfg);
      const urlCtx = { gatewayHost, gatewayPort, reverseProxyPublicUrl };
      const tokenHash = hashCreator(deps.getAgentId?.() ?? 'agent-tool');

      let relPath: string;
      try {
        const root = checkedFilePath(workspace, workspace, 'read');
        const absolutePath = checkedFilePath(workspace, resolvePathUnderWorkspace(p.filePath, workspace), 'read');
        relPath = relative(root, absolutePath).replace(/\\/g, '/');
        if (relPath) assertWorkspaceTreeReadable(workspace, absolutePath);
      } catch (err) {
        return errorResult(locale, `Cannot read target: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!relPath) {
        return errorResult(locale, 'Cannot share the workspace root itself.');
      }

      let probe;
      try {
        probe = await probeShareTarget(workspace, relPath);
      } catch (err) {
        return errorResult(locale, `Cannot read target: ${err instanceof Error ? err.message : String(err)}`);
      }

      let decision;
      try {
        decision = decideShareKind(probe, mode);
      } catch (err) {
        return errorResult(locale, err instanceof Error ? err.message : String(err));
      }

      const defaults = audienceDefaults(audience);
      const ttlMs = p.ttlMs ?? defaults.ttlMs;
      const maxViews = p.maxViews !== undefined ? p.maxViews : defaults.maxViews;
      const publisher = new HostedPublicationPublisher(shareCfg.hosted);
      const bindings = new HostedShareBindingStore();

      try {
        if (decision.kind === 'site') {
          const siteStore = getSiteShareStore(siteCfg);
          let sitePath = relPath;
          let stagedDir: string | null = null;
          const titleOut = makeTitle(
            probe.kind === 'directory'
              ? (relPath.split('/').pop() || relPath)
              : (probe.absolutePath.split(/[\\/]/).pop() || relPath),
            p.title,
          );
          const directUrl = resolveSiteShareUrl({
            ...urlCtx,
            token: 'reachability-check',
            subdomainLabel: 'reachability-check',
            publicHostSuffix: siteCfg.publicHostSuffix,
          });
          const useHostedSite =
            cloudCell
            || requestedDelivery === 'hosted'
            || (requestedDelivery === 'auto' && directUrl.reachability !== 'public');

          if (useHostedSite) {
            const { binding } = await publishHostedStaticSite(
              {
                workspaceRoot: workspace,
                path: sitePath,
                title: titleOut,
                description: p.description,
                spaFallback: true,
                ttlMs,
                maxViews: maxViews ?? null,
                agentId: deps.getAgentId?.(),
              },
              { publisher, bindings },
            );
            return successResult(locale, {
              kind: 'site',
              delivery: 'hosted',
              shareUrl: binding.shareUrl,
              thumbnailUrl: '',
              reachability: 'public',
              reachabilityHint: null,
              title: binding.title,
              description: makeDescription({ audience, expiresAt: binding.expiresAt, override: p.description }),
              expiresAt: binding.expiresAt,
              maxViews: binding.maxViews,
              routing: { reason: decision.reason, hint: decision.hint },
            });
          }

          if (probe.kind === 'file') {
            const staged = await stageSingleHtmlAsSite(workspace, probe.absolutePath);
            sitePath = staged.relativePath;
            stagedDir = staged.stagingDir;
          }
          const siteRec = await siteStore.create({
            kind: 'static',
            path: sitePath,
            ttlMs,
            description: p.description,
            spaFallback: true,
            rewriteMode: 'html-css',
            workspaceRoot: workspace,
            gatewayTokenHash: tokenHash,
          });
          if (stagedDir) rememberStagedSite(siteRec.id, stagedDir);

          const subdomainLabel = siteRec.subdomain ?? siteRec.token;
          const resolved = resolveSiteShareUrl({
            ...urlCtx,
            token: siteRec.token,
            subdomainLabel,
            publicHostSuffix: siteCfg.publicHostSuffix,
          });
          scheduleThumbnail(
            { scope: 'site', token: siteRec.token, recordId: siteRec.id },
            {
              config: shareCfg.thumbnail,
              internalBaseUrl: shareCfg.thumbnail.internalGatewayUrl ?? `http://127.0.0.1:${gatewayPort}`,
            },
          );
          siteStore.setThumbnailStatus(siteRec.id, 'pending');

          const descOut = makeDescription({ audience, expiresAt: siteRec.expiresAt, override: p.description });
          return successResult(locale, {
            kind: 'site',
            delivery: 'private_local',
            shareUrl: resolved.shareUrl,
            thumbnailUrl: resolved.thumbnailUrl,
            reachability: resolved.reachability,
            reachabilityHint: resolved.reachabilityHint,
            title: titleOut,
            description: descOut,
            expiresAt: siteRec.expiresAt,
            routing: { reason: decision.reason, hint: decision.hint },
          });
        }

        const directFileReachability = resolveShareUrl('reachability-check', urlCtx).reachability;
        const mustUseHosted = cloudCell || requestedDelivery === 'hosted';
        const tryHostedFile =
          probe.kind === 'file'
          && (mustUseHosted || (requestedDelivery === 'auto' && directFileReachability !== 'public'));

        if (mustUseHosted && probe.kind === 'directory') {
          return errorResult(locale, 'Directory sharing without index.html is only available for private local networks.');
        }

        if (tryHostedFile && probe.kind === 'file') {
          const eligibility = isHostedFileArtifactEligible(probe.mimeType, probe.size);
          if (eligibility.eligible) {
            try {
              const titleOut = makeTitle(basename(probe.absolutePath), p.title);
              const { binding } = await publishHostedFileArtifact(
                {
                  workspaceRoot: workspace,
                  absolutePath: probe.absolutePath,
                  mimeType: probe.mimeType,
                  title: titleOut,
                  description: p.description,
                  sourceHint: 'workspace',
                  sourceId: relPath,
                  generatedByAi: true,
                  ttlMs,
                  maxViews: maxViews ?? null,
                  agentId: deps.getAgentId?.(),
                },
                { builder: new HostedFileArtifactBuilder(), publisher, bindings },
              );
              return successResult(locale, {
                kind: 'file',
                delivery: 'hosted',
                shareUrl: binding.shareUrl,
                thumbnailUrl: `${binding.shareUrl}/thumbnail`,
                reachability: 'public',
                reachabilityHint: null,
                title: binding.title,
                description: makeDescription({ audience, expiresAt: binding.expiresAt, override: p.description }),
                expiresAt: binding.expiresAt,
                maxViews: binding.maxViews,
                routing: { reason: decision.reason, hint: decision.hint },
              });
            } catch (err) {
              if (mustUseHosted || !(err instanceof HostedShareAuthorizationError)) {
                throw err;
              }
            }
          } else if (mustUseHosted) {
            throw new HostedFileArtifactError(
              eligibility.reason === 'file_too_large_for_hosted'
                ? `File exceeds hosted share limit (${Math.round((eligibility.limitBytes ?? 0) / (1024 * 1024))} MB)`
                : `File type "${probe.mimeType}" is not supported for hosted sharing`,
              eligibility.reason!,
            );
          }
        }

        if (cloudCell) {
          return errorResult(locale, 'Local direct sharing is unavailable in Cloud mode.');
        }

        const fileStore = getShareStore(shareCfg);
        const rec = await fileStore.create({
          path: relPath,
          workspaceRoot: workspace,
          gatewayTokenHash: tokenHash,
          ttlMs,
          maxViews: maxViews === undefined ? undefined : maxViews,
          description: p.description,
          kind: probe.kind === 'directory' ? 'directory' : 'file',
          directoryMode: decision.kind === 'zip' ? 'zip-only' : (probe.kind === 'directory' ? 'browse' : undefined),
        });
        const resolved = resolveShareUrl(rec.token, urlCtx);
        const thumbnailUrl = `${resolved.shareUrl}/thumbnail`;
        scheduleThumbnail(
          { scope: 'file', token: rec.token, recordId: rec.id },
          {
            config: shareCfg.thumbnail,
            internalBaseUrl: shareCfg.thumbnail.internalGatewayUrl ?? `http://127.0.0.1:${gatewayPort}`,
          },
        );
        fileStore.setThumbnailStatus(rec.id, 'pending');
        const titleOut = makeTitle(rec.fileName, p.title);
        const descOut = makeDescription({ audience, expiresAt: rec.expiresAt, override: p.description });

        return successResult(locale, {
          kind: decision.kind,
          delivery: 'private_local',
          shareUrl: resolved.shareUrl,
          thumbnailUrl,
          reachability: resolved.reachability,
          reachabilityHint: resolved.reachabilityHint,
          title: titleOut,
          description: descOut,
          expiresAt: rec.expiresAt,
          maxViews: rec.maxViews,
          routing: { reason: decision.reason, hint: decision.hint },
        });
      } catch (err) {
        return errorResult(locale, err instanceof Error ? err.message : String(err));
      }
    },
  } as any;
}

function successResult(
  locale: ReturnType<typeof resolveToolLocale>,
  payload: Record<string, unknown>,
): AgentToolResult<Record<string, unknown>> {
  const lines = shareToolSuccessLines(locale, {
    kind: String(payload.kind ?? ''),
    shareUrl: String(payload.shareUrl ?? ''),
    title: String(payload.title ?? ''),
    expiresAt: String(payload.expiresAt ?? ''),
    thumbnailUrl: String(payload.thumbnailUrl ?? ''),
    reachability: String(payload.reachability ?? ''),
    reachabilityHint: String(payload.reachabilityHint ?? ''),
    isPublic: payload.reachability === 'public',
  }).filter(Boolean);
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    details: {
      ...payload,
      artifacts: [{
        artifactId: `share:${String(payload.shareUrl ?? '')}`,
        title: String(payload.title ?? 'Shared result'),
        kind: payload.kind === 'site'
          ? 'site'
          : payload.kind === 'zip'
            ? 'archive'
            : turnOutcomeKindFromFileName(String(payload.title ?? 'Shared result')),
        availability: 'available',
        location: 'artifact_store',
        capabilities: payload.kind === 'site' ? ['preview', 'share'] : ['download', 'share'],
        shareUrl: String(payload.shareUrl ?? ''),
        ...(typeof payload.thumbnailUrl === 'string' ? { thumbnailUrl: payload.thumbnailUrl } : {}),
        ...(typeof payload.expiresAt === 'string' ? { expiresAt: payload.expiresAt } : {}),
      }],
    },
  };
}

function errorResult(
  locale: ReturnType<typeof resolveToolLocale>,
  message: string,
): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: shareToolErrorLine(locale, message) }],
    details: { error: message },
  };
}

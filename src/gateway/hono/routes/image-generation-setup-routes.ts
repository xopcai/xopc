import type { Hono } from 'hono';

import {
  getImageGenerationProvider,
  reloadImageGenerationProviders,
  resolveImageGenerationCredentialMode,
} from '../../../agent/image/generation/provider-registry.js';
import { CredentialResolver } from '../../../auth/credentials.js';
import {
  getModelsJsonPath,
  loadModelsJson,
  saveModelsJson,
} from '../../../config/models-json.js';
import type { Config } from '../../../config/schema.js';
import { getModelRegistry } from '../../../providers/index.js';
import { withModelUsageOrigin } from '../../../providers/model-usage.js';
import {
  deleteCustomImageProvider,
  listCustomImageProviders,
  upsertCustomImageProvider,
} from '../../custom-image-providers.js';
import {
  applyImageGenerationCatalogUpdate,
  getAgentImageGenerationConfig,
  getDefaultImageGenerationConfig,
  getImageGenerationCatalog,
  prepareDefaultImageGenerationSetup,
  prepareImageGenerationSetup,
  verifyImageGenerationCredential,
} from '../../image-generation-setup.js';
import type { AuthenticatedRouteDeps } from './deps.js';

type PreparedSetup =
  | ReturnType<typeof prepareDefaultImageGenerationSetup>
  | ReturnType<typeof prepareImageGenerationSetup>;

async function applyPreparedImageGenerationSetup(
  service: AuthenticatedRouteDeps['service'],
  body: Record<string, unknown>,
  prepared: Extract<PreparedSetup, { ok: true }>,
): Promise<
  | { ok: true; verification: { verified: boolean; supported: boolean; message?: string } }
  | { ok: false; status: 400 | 500; message: string }
> {
  const resolver = new CredentialResolver();
  const imageProvider = getImageGenerationProvider(prepared.providerId)!;
  const usesApiKey = resolveImageGenerationCredentialMode(imageProvider) === 'api-key';
  const previousKey = usesApiKey
    ? await resolver.revealGatewayStoredApiKey(prepared.providerId)
    : undefined;
  const suppliedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const effectiveKey = usesApiKey
    ? suppliedKey || await resolver.resolveApiKey(prepared.providerId)
    : undefined;
  if (usesApiKey && !effectiveKey) {
    return { ok: false, status: 400, message: 'API key is required' };
  }

  const verification = usesApiKey && suppliedKey
    ? await verifyImageGenerationCredential({
        providerId: prepared.providerId,
        apiKey: suppliedKey,
        baseUrl: typeof (body.providerConfig as Record<string, unknown> | undefined)?.baseUrl === 'string'
          ? (body.providerConfig as Record<string, string>).baseUrl
          : undefined,
      })
    : { verified: false, supported: false };
  if (verification.supported && !verification.verified) {
    return { ok: false, status: 400, message: verification.message ?? 'Credential verification failed' };
  }

  if (usesApiKey && suppliedKey) {
    await resolver.saveApiKey(prepared.providerId, suppliedKey, { profileName: 'default' });
  }
  const saved = await service.saveConfig(prepared.config);
  if (!saved.saved) {
    if (usesApiKey && suppliedKey) {
      if (previousKey) {
        await resolver.saveApiKey(prepared.providerId, previousKey, { profileName: 'default' });
      } else {
        await resolver.deleteProfile(`${prepared.providerId}:default`);
      }
    }
    return { ok: false, status: 500, message: saved.error ?? 'Failed to save configuration' };
  }
  await applyImageGenerationCatalogUpdate(prepared.catalogUpdate);
  return { ok: true, verification };
}

export function registerImageGenerationSetupRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  authenticated.get('/api/image-generation/catalog', (c) => {
    return c.json({
      ok: true,
      payload: { providers: getImageGenerationCatalog(service.currentConfig as Config) },
    });
  });

  authenticated.get('/api/image-generation/custom-providers', (c) => {
    const loaded = loadModelsJson(getModelsJsonPath());
    if (loaded.error) {
      return c.json({ ok: false, error: { message: loaded.error } }, 409);
    }
    return c.json({
      ok: true,
      payload: { providers: listCustomImageProviders(loaded.config) },
    });
  });

  authenticated.put(
    '/api/image-generation/custom-providers/:providerId',
    strictRateLimitMiddleware,
    async (c) => {
      const loaded = loadModelsJson(getModelsJsonPath());
      if (loaded.error) {
        return c.json({ ok: false, error: { message: loaded.error } }, 409);
      }
      try {
        const body = await c.req.json();
        const next = upsertCustomImageProvider(
          loaded.config,
          c.req.param('providerId'),
          body,
        );
        const saved = saveModelsJson(getModelsJsonPath(), next);
        if (!saved.success) {
          return c.json({ ok: false, error: { message: saved.error } }, 400);
        }
        getModelRegistry().refresh();
        reloadImageGenerationProviders(next);
        service.emit('models-json.updated', { modelCount: getModelRegistry().getAll().length });
        return c.json({
          ok: true,
          payload: {
            provider: listCustomImageProviders(next).find(
              (entry) => entry.providerId === c.req.param('providerId'),
            ),
            providers: getImageGenerationCatalog(service.currentConfig as Config),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          400,
        );
      }
    },
  );

  authenticated.delete(
    '/api/image-generation/custom-providers/:providerId',
    strictRateLimitMiddleware,
    (c) => {
      const loaded = loadModelsJson(getModelsJsonPath());
      if (loaded.error) {
        return c.json({ ok: false, error: { message: loaded.error } }, 409);
      }
      try {
        const next = deleteCustomImageProvider(loaded.config, c.req.param('providerId'));
        const saved = saveModelsJson(getModelsJsonPath(), next);
        if (!saved.success) {
          return c.json({ ok: false, error: { message: saved.error } }, 400);
        }
        getModelRegistry().refresh();
        reloadImageGenerationProviders(next);
        service.emit('models-json.updated', { modelCount: getModelRegistry().getAll().length });
        return c.json({
          ok: true,
          payload: {
            deleted: c.req.param('providerId'),
            providers: getImageGenerationCatalog(service.currentConfig as Config),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          400,
        );
      }
    },
  );

  authenticated.put(
    '/api/image-generation/providers/:providerId/credential',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      const provider = getImageGenerationProvider(providerId);
      if (!provider) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      if (resolveImageGenerationCredentialMode(provider) !== 'api-key') {
        return c.json({ ok: false, error: { message: 'This provider does not use an API key' } }, 400);
      }
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!apiKey) {
        return c.json({ ok: false, error: { message: 'API key is required' } }, 400);
      }
      await new CredentialResolver().saveApiKey(providerId, apiKey, { profileName: 'default' });
      return c.json({ ok: true, payload: { providerId, saved: true } });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/reveal-api-key',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      if (!getImageGenerationProvider(providerId)) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      const apiKey = await new CredentialResolver().revealGatewayStoredApiKey(providerId);
      return c.json({
        ok: true,
        payload: { providerId, apiKey: apiKey ?? null, source: apiKey ? 'credential' : 'none' },
      });
    },
  );

  authenticated.delete(
    '/api/image-generation/providers/:providerId/credential',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      if (!getImageGenerationProvider(providerId)) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      await new CredentialResolver().deleteProviderCredential(providerId);
      return c.json({ ok: true, payload: { providerId, deleted: true } });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/test',
    strictRateLimitMiddleware,
    async (c) => {
      const providerId = c.req.param('providerId').trim();
      const provider = getImageGenerationProvider(providerId);
      if (!provider) {
        return c.json({ ok: false, error: { message: `Unknown image provider: ${providerId}` } }, 404);
      }
      if (!provider.isConfigured({ cfg: service.currentConfig as Config })) {
        return c.json({ ok: false, error: { message: 'Provider credential is not configured' } }, 400);
      }
      const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
      const modelId = typeof body.modelId === 'string' && body.modelId.trim()
        ? body.modelId.trim()
        : provider.defaultModel;
      if (!provider.models.includes(modelId)) {
        return c.json({ ok: false, error: { message: `Unknown ${providerId} image model: ${modelId}` } }, 400);
      }
      const prompt = typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim()
        : 'A simple blue circle centered on a white background.';
      try {
        const result = await withModelUsageOrigin('interactive', () => provider.generateImage({
          provider: providerId,
          model: modelId,
          prompt,
          count: 1,
          cfg: service.currentConfig as Config,
          timeoutMs: 120_000,
        }));
        return c.json({
          ok: true,
          payload: {
            providerId,
            modelId: result.model ?? modelId,
            images: result.images.map((image) => ({
              mimeType: image.mimeType,
              fileName: image.fileName,
              dataUrl: `data:${image.mimeType};base64,${image.buffer.toString('base64')}`,
              ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}),
            })),
          },
        });
      } catch (error) {
        return c.json(
          { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
          502,
        );
      }
    },
  );

  authenticated.get('/api/image-generation/default', (c) => c.json({
    ok: true,
    payload: getDefaultImageGenerationConfig(),
  }));

  authenticated.post(
    '/api/image-generation/default/setup',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.providerId !== 'string') {
        return c.json({ ok: false, error: { message: 'providerId is required' } }, 400);
      }
      const prepared = prepareDefaultImageGenerationSetup(
        service.currentConfig as Config,
        {
          providerId: body.providerId,
          ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
          ...(body.providerConfig && typeof body.providerConfig === 'object' && !Array.isArray(body.providerConfig)
            ? { providerConfig: body.providerConfig as Record<string, unknown> }
            : {}),
        },
      );
      if (prepared.ok === false) {
        return c.json({ ok: false, error: { message: prepared.error } }, 400);
      }
      const applied = await applyPreparedImageGenerationSetup(service, body, prepared);
      if (applied.ok === false) {
        return c.json({ ok: false, error: { message: applied.message } }, applied.status);
      }
      return c.json({
        ok: true,
        payload: {
          default: getDefaultImageGenerationConfig(),
          providers: getImageGenerationCatalog(service.currentConfig as Config),
          verification: applied.verification,
        },
      });
    },
  );

  authenticated.get('/api/agents/:agentId/image-generation', (c) => {
    try {
      return c.json({
        ok: true,
        payload: getAgentImageGenerationConfig(c.req.param('agentId')),
      });
    } catch (error) {
      return c.json(
        { ok: false, error: { message: error instanceof Error ? error.message : String(error) } },
        404,
      );
    }
  });

  authenticated.post(
    '/api/agents/:agentId/image-generation/setup',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.providerId !== 'string') {
        return c.json({ ok: false, error: { message: 'providerId is required' } }, 400);
      }
      const prepared = prepareImageGenerationSetup(
        service.currentConfig as Config,
        c.req.param('agentId'),
        {
          providerId: body.providerId,
          ...(typeof body.modelId === 'string' ? { modelId: body.modelId } : {}),
          ...(body.providerConfig && typeof body.providerConfig === 'object' && !Array.isArray(body.providerConfig)
            ? { providerConfig: body.providerConfig as Record<string, unknown> }
            : {}),
        },
      );
      if (prepared.ok === false) {
        return c.json({ ok: false, error: { message: prepared.error } }, 400);
      }
      const applied = await applyPreparedImageGenerationSetup(service, body, prepared);
      if (applied.ok === false) {
        return c.json({ ok: false, error: { message: applied.message } }, applied.status);
      }
      return c.json({
        ok: true,
        payload: {
          agent: getAgentImageGenerationConfig(c.req.param('agentId')),
          providers: getImageGenerationCatalog(service.currentConfig as Config),
          verification: applied.verification,
        },
      });
    },
  );

  authenticated.post(
    '/api/image-generation/providers/:providerId/verify',
    strictRateLimitMiddleware,
    async (c) => {
      const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body.apiKey !== 'string') {
        return c.json({ ok: false, error: { message: 'apiKey is required' } }, 400);
      }
      const result = await verifyImageGenerationCredential({
        providerId: c.req.param('providerId'),
        apiKey: body.apiKey,
        baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      });
      return c.json({ ok: true, payload: result });
    },
  );
}

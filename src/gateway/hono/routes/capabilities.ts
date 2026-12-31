import { Hono } from 'hono';

import type { Config } from '../../../config/schema.js';
import { ConfigPersistenceError, persistConfigMutation } from '../../../config/config-mutation.js';
import { withGatewayConfigWriteLock } from '../lib/config-write-lock.js';
import type { ConnectorInstallInput } from '../../../connectors/types.js';
import {
  getStoreConnectorInstallPlan,
  installStoreConnector,
  listEnrichedRecommendedStoreConnections,
  listStoreConnectors,
} from '../../../capabilities/store-connector.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { listCapabilities, mobileCapabilityCategories } from '../../../capabilities/capability-catalog.js';
import { registerMobileCapabilityActions } from './mobile-capability-actions.js';
import { listRecommendedStoreConnections } from '../../../agent/skills/marketplace/adapters/store/store-api-client.js';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function optionalVersion(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>).version;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function registerCapabilityRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;
  registerMobileCapabilityActions(authenticated, deps);

  authenticated.get('/api/capabilities/mobile-catalog', async (c) => {
    const requested = c.req.query('category') ?? 'skills';
    const category = mobileCapabilityCategories.find(value => value === requested);
    if (!category) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown capability category' } }, 400);
    const locale = c.req.query('locale') ?? c.req.header('Accept-Language') ?? 'en';
    const loader = service.getExtensionLoader();
    const payload = await listCapabilities({
      config: service.currentConfig,
      skills: category === 'skills' ? service.marketplace.getSkillsApi().catalog : [],
      channelSnapshot: category === 'channels' ? (loader?.getManifestSnapshot() ?? undefined) : undefined,
      runningChannels: category === 'channels' ? new Set(service.getRunningChannelIds()) : undefined,
    }, category, locale);
    return c.json({ ok: true, payload });
  });

  authenticated.get('/api/capabilities/connectors', async (c) => {
    try {
      const page = Number(c.req.query('page') ?? '1');
      const pageSize = Number(c.req.query('pageSize') ?? '24');
      const benefitRaw = c.req.query('benefit');
      const benefit = benefitRaw === 'understand' || benefitRaw === 'act' || benefitRaw === 'reach'
        ? benefitRaw
        : undefined;
      const result = await listStoreConnectors(service.currentConfig as Config, {
        q: c.req.query('q'),
        page: Number.isFinite(page) ? Math.max(1, page) : 1,
        pageSize: Number.isFinite(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 24,
        sort: c.req.query('sort') === 'newest' ? 'newest' : 'downloads',
        category: c.req.query('category'),
        benefit,
      });
      return c.json({ ok: true, payload: result });
    } catch (error) {
      return c.json({ ok: false, error: errorMessage(error) }, 502);
    }
  });

  authenticated.get('/api/capabilities/connectors/recommended', async (c) => {
    try {
      const locale = c.req.query('locale') ?? c.req.header('Accept-Language') ?? 'en';
      const payload = c.req.query('enrich') === '1'
        ? await listEnrichedRecommendedStoreConnections(service.currentConfig as Config, locale)
        : await listRecommendedStoreConnections(service.currentConfig, locale);
      return c.json({ ok: true, payload });
    } catch (error) {
      return c.json({ ok: false, error: errorMessage(error) }, 502);
    }
  });

  authenticated.post('/api/capabilities/connectors/:name/install-plan', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const plan = await getStoreConnectorInstallPlan(
        service.currentConfig as Config,
        c.req.param('name'),
        optionalVersion(body),
      );
      return c.json({ ok: true, payload: { plan } });
    } catch (error) {
      return c.json({ ok: false, error: errorMessage(error) }, 400);
    }
  });

  authenticated.post('/api/capabilities/connectors/:name/install', strictRateLimitMiddleware, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const input: ConnectorInstallInput = body && typeof body === 'object' && !Array.isArray(body)
      ? body as ConnectorInstallInput
      : {};
    try {
      const { instance, plan } = await withGatewayConfigWriteLock(service, () => {
        const config = service.currentConfig as Config;
        return persistConfigMutation({
          config,
          mutate: () => installStoreConnector(
            config,
            c.req.param('name'),
            input,
            optionalVersion(body),
            typeof (body as Record<string, unknown>).reviewHash === 'string'
              ? (body as Record<string, unknown>).reviewHash as string
              : undefined,
          ),
          save: () => service.saveConfig(config),
        });
      });
      return c.json({ ok: true, payload: { instance, plan } });
    } catch (error) {
      return c.json({ ok: false, error: errorMessage(error) }, error instanceof ConfigPersistenceError ? 500 : 400);
    }
  });
}

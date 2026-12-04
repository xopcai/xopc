import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COMPOSIO_AGENT_READY_TOOLKITS,
  connectorDefinitionFromComposioToolkit,
} from '../composio-catalog.js';
import { composioLogoResponse } from '../composio-logo.js';
import {
  COMPOSIO_CONNECTORS,
  scopeForComposioAction,
  toolkitFromComposioSlug,
} from '../composio.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Composio agent-ready catalog', () => {
  it('ships 29 verified toolkit contracts with stable logos', () => {
    expect(COMPOSIO_AGENT_READY_TOOLKITS).toHaveLength(29);
    for (const slug of COMPOSIO_AGENT_READY_TOOLKITS) {
      const definition = connectorDefinitionFromComposioToolkit({
        slug,
        name: slug,
        isNoAuth: false,
        connected: false,
      });
      expect(definition).toMatchObject({
        id: `composio-${slug}`,
        source: 'registry',
        verificationLevel: 'verified',
        runtime: { type: 'composio', toolkit: slug, role: 'toolkit' },
        auth: { mode: 'oauth', provider: 'composio' },
      });
      expect(definition.branding?.logoUrl).toMatch(/^\/connector-icons\//);
    }
  });

  it('uses local logos for core productivity connectors', () => {
    const logoById = new Map(COMPOSIO_CONNECTORS.map((definition) => [definition.id, definition.branding?.logoUrl]));

    expect(logoById.has('composio-api-key')).toBe(false);
    expect(logoById.get('composio-airtable')).toBe('/connector-icons/airtable.svg');
    expect(logoById.get('composio-clickup')).toBe('/connector-icons/clickup.svg');
    expect(logoById.get('composio-gmail')).toBe('/connector-icons/gmail.svg');
    expect(logoById.get('composio-googlecalendar')).toBe('/connector-icons/google-calendar.svg');
    expect(logoById.get('composio-googledrive')).toBe('/connector-icons/google-drive.svg');
    expect(logoById.has('composio-notion')).toBe(false);
    expect(logoById.has('composio-todoist')).toBe(false);
  });

  it('keeps native channels separate and uses Composio for GitHub', () => {
    const strategyById = new Map(COMPOSIO_CONNECTORS.map((definition) => [definition.id, definition.integrationStrategy]));

    expect(strategyById.get('composio-telegram')).toEqual({
      lane: 'native',
      workload: 'core',
      preferred: false,
      alternative: { kind: 'channel', id: 'telegram' },
    });
    expect(strategyById.get('composio-github')).toEqual({
      lane: 'composio',
      workload: 'core',
      preferred: true,
    });

  });

  it('marks only connectors with implemented learning plans as personal context', () => {
    for (const slug of [
      'gmail', 'googlecalendar', 'googledrive', 'github', 'linear',
    ]) {
      const definition = connectorDefinitionFromComposioToolkit({
        slug,
        name: slug,
        isNoAuth: false,
        connected: false,
      });
      expect(definition.capabilities).toEqual(expect.arrayContaining(['context', 'memory_source']));
    }
    for (const slug of ['notion', 'slack']) {
      const definition = connectorDefinitionFromComposioToolkit({ slug, name: slug, isNoAuth: false, connected: false });
      expect(definition.capabilities).not.toContain('memory_source');
    }
    const outlook = connectorDefinitionFromComposioToolkit({
      slug: 'outlook', name: 'Outlook', isNoAuth: false, connected: false,
    });
    expect(outlook.capabilities).not.toContain('memory_source');
    expect(outlook.benefits).not.toContain('understand');
  });

  it('describes user benefits explicitly and allows one app in multiple filters', () => {
    const gmail = connectorDefinitionFromComposioToolkit({ slug: 'gmail', name: 'Gmail', isNoAuth: false, connected: false });
    const github = connectorDefinitionFromComposioToolkit({ slug: 'github', name: 'GitHub', isNoAuth: false, connected: false });
    const todoist = connectorDefinitionFromComposioToolkit({ slug: 'todoist', name: 'Todoist', isNoAuth: false, connected: false });

    expect(gmail.benefits).toEqual(['understand', 'act', 'reach']);
    expect(github.benefits).toEqual(['understand', 'act']);
    expect(todoist.benefits).toEqual(['act']);
  });

  it('publishes only implemented read-only understanding plans as onboarding-ready', () => {
    const definition = (slug: string) => connectorDefinitionFromComposioToolkit({
      slug,
      name: slug,
      isNoAuth: false,
      connected: false,
    });

    expect(definition('gmail').understanding).toEqual({
      mode: 'activity',
      bootstrapWindowDays: 180,
      readOnly: true,
    });
    expect(definition('github').understanding?.mode).toBe('activity');
    expect(definition('googledrive').understanding?.mode).toBe('inventory');
    expect(definition('outlook').understanding).toBeUndefined();
  });

  it('gives every built-in Composio connector a logo', () => {
    expect(COMPOSIO_CONNECTORS).toHaveLength(COMPOSIO_AGENT_READY_TOOLKITS.length);
    for (const definition of COMPOSIO_CONNECTORS) {
      expect(definition.source).toBe('builtin');
      expect(definition.branding?.logoUrl).toMatch(/^\/connector-icons\/[^/]+\.svg$/);
    }
  });

  it('proxies logo images with bounded public caching and content hardening', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      { headers: { 'Content-Type': 'image/svg+xml' } },
    ));

    const response = await composioLogoResponse('GitHub');

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('max-age=86400');
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://logos.composio.dev/api/github',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('rejects unsafe logo slugs before making an upstream request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const response = await composioLogoResponse('../github');

    expect(response.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('classifies common actions conservatively across every agent-ready toolkit', () => {
    for (const toolkit of COMPOSIO_AGENT_READY_TOOLKITS) {
      const prefix = toolkit.toUpperCase();
      expect(toolkitFromComposioSlug(`${prefix}_LIST_ITEMS`)).toBe(toolkit);
      expect(scopeForComposioAction(`${prefix}_LIST_ITEMS`)).toMatchObject({ scope: 'read', curated: true });
      expect(scopeForComposioAction(`${prefix}_CREATE_ITEM`)).toMatchObject({ scope: 'write', curated: true });
      expect(scopeForComposioAction(`${prefix}_DELETE_ITEM`)).toMatchObject({ scope: 'admin', curated: true });
      expect(scopeForComposioAction(`${prefix}_DO_SOMETHING_UNRECOGNIZED`)).toMatchObject({ scope: 'admin', curated: false });
    }
  });

  it('uses provider effect hints for newly published actions while retaining higher local risk', () => {
    expect(scopeForComposioAction('GITHUB_LIST_WORKFLOWS')).toMatchObject({ scope: 'read', curated: true });
    expect(scopeForComposioAction('GITHUB_CREATE_AN_ISSUE')).toMatchObject({ scope: 'write', curated: true });
    expect(scopeForComposioAction('GITHUB_ADD_A_REPOSITORY_COLLABORATOR')).toMatchObject({ scope: 'admin', curated: true });
    expect(scopeForComposioAction('GMAIL_CHECK_AND_SEND')).toMatchObject({ scope: 'write', curated: true });
    expect(scopeForComposioAction('SLACK_OPEN_DM', ['readOnlyHint'])).toMatchObject({ scope: 'write', curated: true });
    expect(scopeForComposioAction('LINEAR_MATERIALIZE_ISSUE', ['createHint'])).toMatchObject({ scope: 'write', curated: true });
    expect(scopeForComposioAction('LINEAR_MATERIALIZE_ISSUE', ['updateHint'])).toMatchObject({ scope: 'write', curated: true });
    expect(scopeForComposioAction('GOOGLE_ANALYTICS_FETCH_REPORT', [], 'google_analytics')).toMatchObject({
      toolkit: 'google_analytics', scope: 'read', curated: true,
    });
    expect(scopeForComposioAction('LINEAR_INSPECT_ISSUE', ['readOnlyHint'])).toMatchObject({ scope: 'read', curated: true });
    expect(scopeForComposioAction('LINEAR_INSPECT_ISSUE', ['readOnlyHint', 'destructiveHint'])).toMatchObject({ scope: 'admin', curated: true });
    expect(scopeForComposioAction('SLACK_DELETES_A_MESSAGE_FROM_A_CHAT', ['readOnlyHint'])).toMatchObject({ scope: 'admin', curated: true });
  });
});

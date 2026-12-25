import { replaceConnectorCatalogEntries } from '../../storage/sqlite/connector-repository.js';
import { connectorDefinitionFromComposioToolkit } from '../composio-catalog.js';
import { COMPOSIO_AGENT_READY_TOOLKITS } from '../composio-toolkits.js';

const names: Record<string, string> = {
  gmail: 'Gmail', github: 'GitHub', googlecalendar: 'Google Calendar', googledrive: 'Google Drive',
  slack: 'Slack', outlook: 'Outlook', dropbox: 'Dropbox', discord: 'Discord', linear: 'Linear',
};

export function seedComposioCatalog(slugs: readonly string[] = COMPOSIO_AGENT_READY_TOOLKITS) {
  const definitions = slugs.map(slug => connectorDefinitionFromComposioToolkit({
    slug, name: names[slug] ?? slug, isNoAuth: false, connected: false,
  }));
  replaceConnectorCatalogEntries('composio', definitions.map(definition => ({
    connectorId: definition.id, provider: 'composio', definition, fetchedAt: new Date().toISOString(),
  })));
  return definitions;
}

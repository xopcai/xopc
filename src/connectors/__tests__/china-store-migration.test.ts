import { describe, expect, it } from 'vitest';

import { getConnectorDefinition, listLocalConnectors } from '../catalog.js';
import { isExcludedStoreConnector } from '../excluded-connectors.js';

describe('China connectors move to Store', () => {
  it('keeps local sources separate from the Store and Composio', () => {
    const ids = listLocalConnectors().map(definition => definition.id);
    expect(ids).toContain('filesystem');
    expect(ids).toContain('local-files');
    expect(ids).not.toContain('composio-gmail');
    for (const id of ['tencent-meeting', 'tencent-docs', 'amap-maps', 'bailian-web-search', 'dida365', 'flomo', 'railway-12306', 'antv-chart']) {
      expect(ids).not.toContain(id);
      expect(getConnectorDefinition(id)).toBeUndefined();
    }
  });

  it('allows the canonical Store Amap entry while keeping plugin duplicates excluded', () => {
    expect(isExcludedStoreConnector('amap')).toBe(false);
    expect(isExcludedStoreConnector('supabase-readonly')).toBe(false);
    expect(isExcludedStoreConnector('notion')).toBe(true);
    expect(isExcludedStoreConnector('todoist-mcp')).toBe(true);
  });
});

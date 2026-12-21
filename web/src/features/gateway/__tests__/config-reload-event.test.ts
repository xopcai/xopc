import { describe, expect, it } from 'vitest';

import {
  configReloadSection,
  isSkillCatalogConfigReload,
  isSkillsOnlyConfigReload,
} from '../config-reload-event';

describe('config-reload-event helpers', () => {
  it('classifies skill-affecting config.reload sections including extensions and full reloads', () => {
    expect(configReloadSection({ section: 'skills' })).toBe('skills');
    expect(isSkillsOnlyConfigReload({ section: 'skills' })).toBe(true);
    expect(isSkillsOnlyConfigReload({ section: 'extensions' })).toBe(false);

    expect(isSkillCatalogConfigReload({ section: 'skills' })).toBe(true);
    expect(isSkillCatalogConfigReload({ section: 'agents' })).toBe(true);
    expect(isSkillCatalogConfigReload({ section: 'extensions' })).toBe(true);
    expect(isSkillCatalogConfigReload({ section: 'full' })).toBe(true);
    expect(isSkillCatalogConfigReload(undefined)).toBe(true);
    expect(isSkillCatalogConfigReload({})).toBe(true);

    expect(isSkillCatalogConfigReload({ section: 'models' })).toBe(false);
    expect(isSkillCatalogConfigReload({ section: 'channels' })).toBe(false);
    expect(isSkillCatalogConfigReload({ section: 'tools' })).toBe(false);
  });
});

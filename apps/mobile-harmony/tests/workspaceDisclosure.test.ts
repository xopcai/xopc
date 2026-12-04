import { describe, expect, it } from 'vitest';

import { CORE_MOBILE_TABS } from '../entry/src/main/ets/common/mobileTabNavigation.ets';
import { resolveMobileTabLayout } from '../entry/src/main/ets/common/spaceScheduleResolver.ets';
import { createEmptySpacesLayout } from '../entry/src/main/ets/common/spacesModels.ets';
import {
  createDefaultWorkspaceDisclosureState,
  createWorkspaceDisclosureForPreset,
  parseWorkspaceDisclosurePayload,
  setDisclosureModuleState,
} from '../entry/src/main/ets/common/workspaceDisclosure.ets';

describe('HarmonyOS workspace progressive disclosure', () => {
  it('defaults to focused mode showing only Ada and Conversations tabs', () => {
    const resolved = resolveMobileTabLayout(
      createEmptySpacesLayout(),
      [],
      [],
      Date.now(),
      createDefaultWorkspaceDisclosureState(),
    );
    expect(resolved.visibleBottomTabs).toEqual(['ada', 'conversations']);
    expect(resolved.relocatedCoreTabs).toEqual([]);
  });

  it('reveals workbench tab when tasks module is unlocked and pinned', () => {
    const unlocked = setDisclosureModuleState(createDefaultWorkspaceDisclosureState(), 'tasks', {
      unlocked: true,
      pinnedInNav: true,
      source: 'trigger',
    });
    const resolved = resolveMobileTabLayout(createEmptySpacesLayout(), [], [], Date.now(), unlocked);
    expect(resolved.visibleBottomTabs).toEqual(['ada', 'conversations', 'workbench']);
  });

  it('maps standard and full presets to 4 and 5 bottom tabs respectively', () => {
    const standard = resolveMobileTabLayout(
      createEmptySpacesLayout(),
      [],
      [],
      Date.now(),
      createWorkspaceDisclosureForPreset('standard'),
    );
    expect(standard.visibleBottomTabs).toEqual(['ada', 'conversations', 'workbench', 'library']);

    const full = resolveMobileTabLayout(
      createEmptySpacesLayout(),
      [],
      [],
      Date.now(),
      createWorkspaceDisclosureForPreset('full'),
    );
    expect(full.visibleBottomTabs).toEqual(CORE_MOBILE_TABS);
  });

  it('parses Gateway /api/workspace/disclosure payloads cleanly', () => {
    const parsed = parseWorkspaceDisclosurePayload({
      ok: true,
      state: {
        version: 1,
        preset: 'standard',
        completedTurns: 3,
        activeDays: 2,
        deepUnderstandingInvite: 'accepted',
        modules: {
          tasks: { unlocked: true, pinnedInNav: true, source: 'preset' },
          space: { unlocked: true, pinnedInNav: false, source: 'manual' },
        },
      },
    });
    expect(parsed.preset).toBe('standard');
    expect(parsed.completedTurns).toBe(3);
    expect(parsed.modules.tasks.pinnedInNav).toBe(true);
    expect(parsed.modules.space.unlocked).toBe(true);
    expect(parsed.modules.space.pinnedInNav).toBe(false);
  });
});

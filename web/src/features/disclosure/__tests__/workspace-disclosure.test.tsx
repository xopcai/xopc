// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { ExploreCenterDialog } from '@/features/disclosure/explore-center-dialog';
import { ModuleUnlockSpotlight } from '@/features/disclosure/module-unlock-spotlight';
import {
  createDefaultDisclosureState,
  isDeepUnderstandingInviteEligible,
  isSidebarDomainVisible,
  isWorkSectionVisible,
  useWorkspaceDisclosureStore,
} from '@/stores/workspace-disclosure-store';

let container: HTMLDivElement | null = null;
let unmount: (() => void) | null = null;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  if (unmount) act(unmount);
  unmount = null;
  container?.remove();
  container = null;
  useWorkspaceDisclosureStore.setState({
    disclosure: createDefaultDisclosureState(),
    exploreOpen: false,
    justUnlocked: null,
    spotlight: null,
  });
});

describe('workspace disclosure logic & UI', () => {
  it('evaluates focused, standard, and full visibility cleanly', () => {
    const focused = createDefaultDisclosureState();
    expect(isSidebarDomainVisible(focused, 'work')).toBe(true);
    expect(isSidebarDomainVisible(focused, 'space')).toBe(false);
    expect(isSidebarDomainVisible(focused, 'apps')).toBe(false);
    expect(isSidebarDomainVisible(focused, 'capabilities')).toBe(false);
    expect(isWorkSectionVisible(focused, 'work-overview')).toBe(true);
    expect(isWorkSectionVisible(focused, 'work-calendar')).toBe(false);
    expect(isWorkSectionVisible(focused, 'work-automations')).toBe(false);

    const standard = { ...focused, preset: 'standard' as const };
    expect(isSidebarDomainVisible(standard, 'space')).toBe(true);
    expect(isSidebarDomainVisible(standard, 'apps')).toBe(false);
    expect(isWorkSectionVisible(standard, 'work-calendar')).toBe(true);
    expect(isWorkSectionVisible(standard, 'work-automations')).toBe(false);

    const full = { ...focused, preset: 'full' as const };
    expect(isSidebarDomainVisible(full, 'capabilities')).toBe(true);
    expect(isWorkSectionVisible(full, 'work-automations')).toBe(true);
  });

  it('defers deep understanding invite until 2+ turns or 2+ active days and honors snooze/dismiss', () => {
    const now = 1_700_000_000_000;
    const fresh = createDefaultDisclosureState(now);
    expect(isDeepUnderstandingInviteEligible(fresh, true, now)).toBe(false);
    expect(isDeepUnderstandingInviteEligible({ ...fresh, completedTurns: 2 }, true, now)).toBe(true);
    expect(isDeepUnderstandingInviteEligible({ ...fresh, activeDays: ['2026-12-03', '2026-12-04'] }, true, now)).toBe(true);
    expect(
      isDeepUnderstandingInviteEligible(
        { ...fresh, completedTurns: 3, deepUnderstandingInvite: { status: 'snoozed', snoozedUntil: now + 10_000 } },
        true,
        now,
      ),
    ).toBe(false);
    expect(
      isDeepUnderstandingInviteEligible(
        { ...fresh, completedTurns: 3, deepUnderstandingInvite: { status: 'dismissed' } },
        true,
        now,
      ),
    ).toBe(false);
  });

  it('renders Explore Center modal and switches presets + module toggles', () => {
    useWorkspaceDisclosureStore.setState({ exploreOpen: true });
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = () => root.unmount();

    act(() => {
      root.render(
        <MemoryRouter>
          <ExploreCenterDialog />
          <ModuleUnlockSpotlight />
        </MemoryRouter>,
      );
    });

    const fullRadio = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((el) => el.textContent?.includes('Full') || el.textContent?.includes('完整'));
    expect(fullRadio).toBeDefined();
    act(() => fullRadio!.click());
    expect(useWorkspaceDisclosureStore.getState().disclosure.preset).toBe('full');
  });
});

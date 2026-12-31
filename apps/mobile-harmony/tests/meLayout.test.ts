import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const aboutYou = readFileSync(new URL('../entry/src/main/ets/view/AboutYouView.ets', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../entry/src/main/ets/view/SettingsView.ets', import.meta.url), 'utf8');
const components = readFileSync(new URL('../entry/src/main/ets/view/MobileComponents.ets', import.meta.url), 'utf8');
const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');

describe('me page card layout', () => {
  it('links the configured assistant and Memory 2.0 understanding view from the profile page', () => {
    expect(home).toContain("page === 'assistant-profile'");
    expect(home).toContain("page === 'about-you'");
    expect(home).toContain("page === 'user-goals'");
    expect(aboutYou).toContain('.bindSheet($$this.entrySheetOpen, this.entryEditorSheet');
  });

  it('groups settings into deduplicated sections without duplicate share or more-tab cards', () => {
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.settings_section_runtime') })");
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.settings_section_privacy_security') })");
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.preferences') })");
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.settings_section_local_storage') })");
    expect(settings).toContain("heading: $r('app.string.notifications')");
    expect(settings).toContain("heading: $r('app.string.settings_bottom_bar')");
    expect(settings).toContain("itemId: 'section:settings'");
    expect(settings).not.toContain('settings-share-history');
    expect(home).toContain("id: 'more-share-center'".replace("id: ", ""));
    expect(home).not.toContain("'more-goals'");
    expect(home).not.toContain("'more-edit-tabs'");
  });

  it('keeps shared row icons comfortably inset from both card edges', () => {
    expect(components).toContain(
      '.padding({ left: this.compact ? 12 : 16, right: this.compact ? 12 : 16,',
    );
  });
});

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

  it('groups low-frequency controls under settings', () => {
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.settings_connection_notifications') })");
    expect(settings).toContain("XopcSectionLabel({ heading: $r('app.string.settings_data_sharing') })");
    expect(settings).toContain("heading: $r('app.string.notifications')");
    expect(settings).toContain("heading: $r('app.string.share_center')");
    expect(settings).toContain("this.onNavigate({ page: 'sharing', itemId: '' })");
  });

  it('keeps shared row icons comfortably inset from both card edges', () => {
    expect(components).toContain(
      '.padding({ left: this.compact ? 12 : 16, right: this.compact ? 12 : 16,',
    );
  });
});

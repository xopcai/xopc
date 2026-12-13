import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const aboutYou = readFileSync(new URL('../entry/src/main/ets/view/AboutYouView.ets', import.meta.url), 'utf8');
const vm = readFileSync(new URL('../entry/src/main/ets/viewmodel/userUnderstandingViewModel.ets', import.meta.url), 'utf8');

describe('about you memory 2.0 layout', () => {
  it('uses a 3-tab pager with floating header and global search across all notebooks', () => {
    const buildStart = aboutYou.indexOf('  build()');
    const build = aboutYou.slice(buildStart);
    const search = build.indexOf("searchId: 'about-you-search'");
    const pager = build.indexOf('Swiper(this.pager)');

    expect(aboutYou).toContain("titleMenuId: 'about-you-menu'");
    expect(aboutYou).toContain("searchId: 'about-you-search-open'");
    expect(build).toContain('Stack({ alignContent: Alignment.Top })');
    expect(build.indexOf('this.mainHeader()')).toBeGreaterThan(-1);
    expect(search).toBeGreaterThan(build.indexOf('this.mainHeader()'));
    expect(pager).toBeGreaterThan(-1);
    expect(build.indexOf('this.mainHeader()')).toBeGreaterThan(pager);
    expect(build).toContain('this.sectionPage(section)');
  });

  it('includes AI portrait quick-correction, notebooks drill-down, diff timeline, and interactive settings', () => {
    expect(aboutYou).toContain('AI 眼中的你');
    expect(aboutYou).toContain('我的记忆本');
    expect(aboutYou).toContain('立即整理');
    expect(aboutYou).toContain('Toggle({ type: ToggleType.Switch');
    expect(aboutYou).toContain('XopcSheetHeader(');
    expect(aboutYou).toContain('XopcListSkeleton(');
    expect(aboutYou).toContain('XopcBrandLoading(');
  });

  it('calls Memory 2.0 endpoints without legacy assertion/work-memory endpoints', () => {
    expect(vm).toContain('/api/memory/tree');
    expect(vm).toContain('/api/memory/docs/');
    expect(vm).toContain('/api/memory/quick-correct');
    expect(vm).toContain('/api/memory/search');
    expect(vm).toContain('/api/memory/revisions');
    expect(vm).toContain('/api/memory/consolidate');
    expect(vm).toContain('/api/user-model/settings');
    expect(vm).not.toContain('/api/user-model/mobile-summary');
    expect(vm).not.toContain('/api/user-model/assertions');
    expect(vm).not.toContain('/api/knowledge-memory');
  });
});

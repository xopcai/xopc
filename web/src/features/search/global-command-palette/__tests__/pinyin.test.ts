import { describe, expect, it } from 'vitest';

import { matchPinyin } from '@/features/search/global-command-palette/pinyin';

describe('matchPinyin', () => {
  it('matches Chinese UI labels by pinyin initials', () => {
    const sz = matchPinyin('设置', 'sz');
    expect(sz).not.toBeNull();
    expect(sz!.indices).toEqual([0, 1]);

    const zdh = matchPinyin('创建自动化', 'zdh');
    expect(zdh).not.toBeNull();
    expect(zdh!.indices).toEqual([2, 3, 4]);

    const llq = matchPinyin('浏览器自动化', 'llq');
    expect(llq).not.toBeNull();
    expect(llq!.indices).toEqual([0, 1, 2]);
  });

  it('matches Chinese UI labels by full pinyin and syllable prefixes', () => {
    const full = matchPinyin('笔记与语音记录', 'biji');
    expect(full).not.toBeNull();
    expect(full!.indices).toEqual([0, 1]);

    const prefix = matchPinyin('设置概览', 'shez');
    expect(prefix).not.toBeNull();
    expect(prefix!.indices).toEqual([0, 1]);
  });

  it('returns null for non-matching queries or non-Han text', () => {
    expect(matchPinyin('Settings', 'sz')).toBeNull();
    expect(matchPinyin('设置', 'xyz')).toBeNull();
    expect(matchPinyin('设置', 's')).toBeNull();
  });
});

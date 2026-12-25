// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildDesktopMenuActionHits } from '@/features/search/global-command-palette/desktop-menu-provider';

const originalElectronAPI = window.electronAPI;

afterEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    value: originalElectronAPI,
    configurable: true,
    writable: true,
  });
});

describe('buildDesktopMenuActionHits', () => {
  it('excludes Edit and Window groups and formats macOS accelerators with symbols', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        platform: 'darwin',
        menu: {
          getModel: vi.fn().mockResolvedValue([
            {
              id: 'file',
              label: '文件',
              items: [
                { type: 'item', id: 'file.newChat', label: '新建对话', accelerator: 'CmdOrCtrl+N' },
                { type: 'item', id: 'file.quickCapture', label: '快速记录' },
              ],
            },
            {
              id: 'edit',
              label: '编辑',
              items: [
                { type: 'item', id: 'edit.copy', label: '复制', role: 'copy' },
              ],
            },
            {
              id: 'window',
              label: '窗口',
              items: [
                { type: 'item', id: 'window.minimize', label: '最小化', role: 'minimize' },
              ],
            },
            {
              id: 'view',
              label: '视图',
              items: [
                { type: 'item', id: 'view.toggleSidebar', label: '切换侧边栏', accelerator: 'CmdOrCtrl+B' },
              ],
            },
          ]),
          invoke,
        },
      },
    });

    const closePalette = vi.fn();
    const hits = await buildDesktopMenuActionHits('zh', closePalette);

    expect(hits.map((h) => h.id)).toEqual([
      'desktop-menu:file.newChat',
      'desktop-menu:file.quickCapture',
      'desktop-menu:view.toggleSidebar',
    ]);
    expect(hits[0]?.subtitle).toBe('文件 · ⌘N');
    expect(hits[2]?.subtitle).toBe('视图 · ⌘B');

    hits[0]?.run();
    expect(closePalette).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('file.newChat');
  });
});

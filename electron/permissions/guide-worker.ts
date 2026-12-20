import { ipcRenderer } from 'electron';

import type { PermissionGuideState } from './guide.js';

const copy = {
  en: {
    title: 'System permission',
    close: 'Close permission guide',
    accessibility: 'Accessibility',
    screen: 'Screen & System Audio Recording',
    fullDisk: 'Full Disk Access',
    why: {
      accessibility: 'Allow xopc to read and interact with controls in the selected app.',
      screen: 'Allow xopc to capture and annotate your screen.',
      fullDisk: 'Allow xopc to access protected files when a feature requires them.',
    },
    waiting: 'Waiting for macOS to confirm access.',
    done: 'Permission confirmed',
    doneDetail: 'Close this guide and return to xopc.',
    settings: 'Open System Settings',
    reopen: 'Reopen System Settings',
    reveal: 'Show app in Finder',
    drop: 'Drag the app into the Settings list or use Add (+), then turn it on.',
    restart: 'If macOS asks you to quit and reopen, follow that prompt.',
    failed: 'Open Privacy & Security in System Settings and select this permission.',
  },
  zh: {
    title: '系统权限',
    close: '关闭权限引导',
    accessibility: '辅助功能',
    screen: '录屏与系统录音',
    fullDisk: '完全磁盘访问权限',
    why: {
      accessibility: '允许 xopc 读取并操作所选应用中的控件。',
      screen: '允许 xopc 进行框选标注截图和屏幕采集。',
      fullDisk: '允许有此需要的功能访问受保护的文件。',
    },
    waiting: '正在等待 macOS 确认授权。',
    done: '权限已确认',
    doneDetail: '关闭此引导即可返回 xopc。',
    settings: '打开系统设置',
    reopen: '重新打开系统设置',
    reveal: '在访达中显示应用',
    drop: '将应用拖入设置列表，或点击「+」添加，再打开开关。',
    restart: '如果 macOS 提示退出并重新打开，请按系统提示操作。',
    failed: '请在系统设置的「隐私与安全性」中找到此权限。',
  },
};

window.addEventListener('DOMContentLoaded', () => {
  const main = document.querySelector('main')!;
  const app = document.querySelector<HTMLButtonElement>('#app')!;
  const icon = document.querySelector<HTMLImageElement>('#icon')!;
  const settings = document.querySelector<HTMLButtonElement>('#settings')!;
  const permissions = document.querySelector<HTMLUListElement>('#permissions')!;
  const close = document.querySelector<HTMLButtonElement>('#close')!;
  let previous = '';
  let pending: PermissionGuideState['permissions'][number] | undefined;
  let running = false;
  let rerun = false;

  const setText = (id: string, value: string) => { document.getElementById(id)!.textContent = value; };
  const refresh = async () => {
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      do {
        rerun = false;
        const state: PermissionGuideState = await ipcRenderer.invoke('permission-guide:status');
        const key = JSON.stringify(state);
        if (key === previous) continue;
        previous = key;
        const t = copy[state.language];
        document.documentElement.lang = state.language === 'zh' ? 'zh-CN' : 'en';
        pending = state.permissions.find(item => item.status !== 'granted');
        const pane = pending?.pane;
        const opened = pane != null && state.openedPane === pane;
        const failed = pane != null && state.failedPane === pane;
        const showApp = opened || failed;
        setText('title', t.title);
        close.setAttribute('aria-label', t.close);
        permissions.replaceChildren(...state.permissions.map(item => {
          const row = document.createElement('li');
          row.className = item.status === 'granted' ? 'granted' : '';
          row.textContent = `${item.status === 'granted' ? '✓' : '○'} ${t[item.pane]}`;
          return row;
        }));
        permissions.hidden = state.permissions.length < 2;
        setText('heading', pane ? t[pane] : t.done);
        setText('description', pane ? t.why[pane] : t.doneDetail);
        setText('app-name', `${state.appName}.app`);
        app.setAttribute('aria-label', `${t.reveal}: ${state.appName}`);
        icon.hidden = !state.icon;
        if (state.icon) icon.src = state.icon;
        app.hidden = !showApp;
        app.draggable = showApp && Boolean(state.icon);
        setText('hint', !showApp ? '' : pane === 'screen' ? `${t.drop} ${t.restart}` : t.drop);
        setText('status', failed ? t.failed : opened ? t.waiting : '');
        settings.textContent = opened ? t.reopen : t.settings;
        settings.hidden = !pane;
        main.hidden = false;
      } while (rerun);
    } catch {
      // The window may close between scheduling a refresh and reading status.
    } finally { running = false; }
  };

  app.addEventListener('dragstart', event => {
    event.preventDefault();
    if (pending && app.draggable) ipcRenderer.send('permission-guide:drag');
  });
  app.addEventListener('click', () => { void ipcRenderer.invoke('permission-guide:reveal'); });
  close.addEventListener('click', () => { void ipcRenderer.invoke('permission-guide:close'); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close.click(); });
  settings.addEventListener('click', async () => {
    if (!pending || settings.disabled) return;
    settings.disabled = true;
    try { await ipcRenderer.invoke('permission-guide:settings', pending.pane); }
    finally { settings.disabled = false; void refresh(); }
  });
  ipcRenderer.on('permission-guide:refresh', () => { void refresh(); });
  window.addEventListener('focus', () => { void refresh(); });
  window.setInterval(() => { void refresh(); }, 1000);
  void refresh();
});

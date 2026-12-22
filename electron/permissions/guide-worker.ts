import { ipcRenderer } from 'electron';

import type { PermissionGuideState } from './guide.js';

const copy = {
  en: {
    title: 'System permission',
    close: 'Close',
    accessibility: 'Accessibility',
    screen: 'Screen & System Audio Recording',
    fullDisk: 'Full Disk Access',
    why: {
      accessibility: 'Control UI elements in other apps.',
      screen: 'Capture and annotate your screen.',
      fullDisk: 'Access protected files when needed.',
    },
    waiting: 'Waiting for access…',
    done: 'Access granted',
    doneDetail: 'Close this window to return to xopc.',
    settings: 'Open System Settings',
    reopen: 'Reopen Settings',
    reveal: 'Show in Finder',
    drop: 'Drag into the list or click +, then enable.',
    restart: 'Restart if prompted.',
    failed: 'Open Privacy & Security to enable.',
  },
  zh: {
    title: '系统权限',
    close: '关闭',
    accessibility: '辅助功能',
    screen: '录屏与系统录音',
    fullDisk: '完全磁盘访问权限',
    why: {
      accessibility: '用于操作其他应用中的界面元素',
      screen: '用于屏幕截图与标注',
      fullDisk: '用于访问受保护的文件',
    },
    waiting: '等待授权…',
    done: '已授权',
    doneDetail: '关闭此窗口即可返回 xopc。',
    settings: '打开系统设置',
    reopen: '重新打开设置',
    reveal: '在访达中显示',
    drop: '拖入设置列表或点「+」添加后开启。',
    restart: '如提示重启，按提示操作即可。',
    failed: '请手动在「隐私与安全性」中开启。',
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
        app.title = t.reveal;
        icon.hidden = !state.icon;
        if (state.icon) icon.src = state.icon;
        app.hidden = !showApp;
        app.draggable = showApp && Boolean(state.icon);
        const hintSeparator = state.language === 'zh' ? '' : ' ';
        setText('hint', !showApp ? '' : pane === 'screen' ? `${t.drop}${hintSeparator}${t.restart}` : t.drop);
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

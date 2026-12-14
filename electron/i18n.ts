export type ElectronUiLanguage = 'en' | 'zh';

export type ElectronMenuMessages = {
  app: {
    about: string;
    checkForUpdates: string;
    settings: string;
    services: string;
    hide: string;
    hideOthers: string;
    unhide: string;
    quit: string;
  };
  quitConfirmation: {
    title: (count: number, taskTitle?: string) => string;
    detail: string;
    cancel: string;
    quit: string;
    closeDetail: string;
    background: string;
  };
  file: {
    label: string;
    newChat: string;
    quickCapture: string;
    screenshot: string;
    search: string;
    settings: string;
  };
  edit: {
    label: string;
    undo: string;
    redo: string;
    cut: string;
    copy: string;
    paste: string;
    pasteAndMatchStyle: string;
    delete: string;
    selectAll: string;
  };
  view: {
    label: string;
    toggleSidebar: string;
    reload: string;
    forceReload: string;
    toggleDevTools: string;
    resetZoom: string;
    zoomIn: string;
    zoomOut: string;
    toggleFullscreen: string;
  };
  navigate: {
    label: string;
    back: string;
    forward: string;
  };
  help: {
    label: string;
    documentation: string;
    releaseNotes: string;
    reportIssue: string;
    checkForUpdates: string;
  };
  window: {
    label: string;
    minimize: string;
    zoom: string;
    close: string;
    closeWindow: string;
    front: string;
    window: string;
  };
  tray: {
    stopComputer: string;
    showWindow: string;
    newChat: string;
    quickCapture: string;
    screenshot: string;
    showDesktopPet: string;
    hideDesktopPet: string;
    settings: string;
    developerTools: string;
    quit: string;
    remoteAccessConnected: string;
    remoteAccessOff: string;
    remoteAccessReconnecting: string;
    remoteAccessError: string;
  };
};

const messages: Record<ElectronUiLanguage, ElectronMenuMessages> = {
  en: {
    app: {
      about: 'About xopc',
      checkForUpdates: 'Check for Updates…',
      settings: 'Settings…',
      services: 'Services',
      hide: 'Hide xopc',
      hideOthers: 'Hide Others',
      unhide: 'Show All',
      quit: 'Quit xopc',
    },
    quitConfirmation: {
      title: (count, taskTitle) => taskTitle
        ? `“${taskTitle}” is still running`
        : count === 1 ? 'A task is still running' : `${count} tasks are still running`,
      detail: 'Quitting now will interrupt the running work. Work already completed will be kept.',
      cancel: 'Keep Waiting',
      quit: 'Quit and Interrupt',
      closeDetail: 'Closing the window lets this work continue in the background. Quitting the app will interrupt it.',
      background: 'Continue in Background',
    },
    file: {
      label: 'File',
      newChat: 'New Chat',
      quickCapture: 'Quick Capture',
      screenshot: 'Screenshot',
      search: 'Search',
      settings: 'Settings…',
    },
    edit: {
      label: 'Edit',
      undo: 'Undo',
      redo: 'Redo',
      cut: 'Cut',
      copy: 'Copy',
      paste: 'Paste',
      pasteAndMatchStyle: 'Paste and Match Style',
      delete: 'Delete',
      selectAll: 'Select All',
    },
    view: {
      label: 'View',
      toggleSidebar: 'Toggle Sidebar',
      reload: 'Reload',
      forceReload: 'Force Reload',
      toggleDevTools: 'Toggle Developer Tools',
      resetZoom: 'Actual Size',
      zoomIn: 'Zoom In',
      zoomOut: 'Zoom Out',
      toggleFullscreen: 'Toggle Full Screen',
    },
    navigate: {
      label: 'Navigate',
      back: 'Back',
      forward: 'Forward',
    },
    help: {
      label: 'Help',
      documentation: 'Documentation',
      releaseNotes: 'Release Notes',
      reportIssue: 'Report Issue',
      checkForUpdates: 'Check for Updates…',
    },
    window: {
      label: 'Window',
      minimize: 'Minimize',
      zoom: 'Zoom',
      close: 'Close',
      closeWindow: 'Close Window',
      front: 'Bring All to Front',
      window: 'Window',
    },
    tray: {
      stopComputer: 'Stop Desktop Control · Ctrl+Alt+Esc',
      showWindow: 'Open xopc',
      newChat: 'New Chat',
      quickCapture: 'Quick Capture',
      screenshot: 'Screenshot',
      showDesktopPet: 'Show Pet',
      hideDesktopPet: 'Hide Pet',
      settings: 'Settings…',
      developerTools: 'Developer Tools',
      quit: 'Quit xopc',
      remoteAccessConnected: 'Remote Access: Connected ✓',
      remoteAccessOff: 'Remote Access: Off',
      remoteAccessReconnecting: 'Remote Access: Reconnecting…',
      remoteAccessError: 'Remote Access: Error',
    },
  },
  zh: {
    app: {
      about: '关于 xopc',
      checkForUpdates: '检查更新…',
      settings: '设置…',
      services: '服务',
      hide: '隐藏 xopc',
      hideOthers: '隐藏其他',
      unhide: '全部显示',
      quit: '退出 xopc',
    },
    quitConfirmation: {
      title: (count, taskTitle) => taskTitle
        ? `「${taskTitle}」仍在运行`
        : count === 1 ? '有 1 个任务仍在运行' : `有 ${count} 个任务仍在运行`,
      detail: '现在退出会中断正在执行的任务，已经完成的内容会保留。',
      cancel: '继续等待',
      quit: '退出并中断',
      closeDetail: '关闭窗口后任务可以在后台继续；退出应用会中断任务。',
      background: '在后台继续',
    },
    file: {
      label: '文件',
      newChat: '新建对话',
      quickCapture: '快速记录',
      screenshot: '截图',
      search: '搜索',
      settings: '设置…',
    },
    edit: {
      label: '编辑',
      undo: '撤销',
      redo: '重做',
      cut: '剪切',
      copy: '复制',
      paste: '粘贴',
      pasteAndMatchStyle: '粘贴并匹配样式',
      delete: '删除',
      selectAll: '全选',
    },
    view: {
      label: '视图',
      toggleSidebar: '切换侧边栏',
      reload: '重新加载',
      forceReload: '强制重新加载',
      toggleDevTools: '切换开发者工具',
      resetZoom: '实际大小',
      zoomIn: '放大',
      zoomOut: '缩小',
      toggleFullscreen: '切换全屏',
    },
    navigate: {
      label: '导航',
      back: '后退',
      forward: '前进',
    },
    help: {
      label: '帮助',
      documentation: '文档',
      releaseNotes: '更新说明',
      reportIssue: '反馈问题',
      checkForUpdates: '检查更新…',
    },
    window: {
      label: '窗口',
      minimize: '最小化',
      zoom: '缩放',
      close: '关闭',
      closeWindow: '关闭窗口',
      front: '全部置于前台',
      window: '窗口',
    },
    tray: {
      stopComputer: '停止桌面操作 · Ctrl+Alt+Esc',
      showWindow: '打开 xopc',
      newChat: '新建对话',
      quickCapture: '快速记录',
      screenshot: '截图',
      showDesktopPet: '显示宠物',
      hideDesktopPet: '隐藏宠物',
      settings: '设置…',
      developerTools: '开发者工具',
      quit: '退出 xopc',
      remoteAccessConnected: '远程访问：已连接 ✓',
      remoteAccessOff: '远程访问：关闭',
      remoteAccessReconnecting: '远程访问：正在重连…',
      remoteAccessError: '远程访问：异常',
    },
  },
};

export function electronUiLanguageFromLocaleTag(locale: string | undefined | null): ElectronUiLanguage {
  const tag = (locale ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return 'en';
  if (tag === 'en' || tag.startsWith('en-')) return 'en';
  return 'zh';
}

export function normalizeElectronUiLanguage(
  language: unknown,
  fallbackLocale?: string | null,
): ElectronUiLanguage {
  if (language === 'en' || language === 'zh') {
    return language;
  }
  return electronUiLanguageFromLocaleTag(fallbackLocale);
}

export function getElectronMenuMessages(language: ElectronUiLanguage): ElectronMenuMessages {
  return messages[language];
}

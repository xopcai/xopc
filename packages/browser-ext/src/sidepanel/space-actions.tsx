import { useCallback, useState } from 'react';

import type { ExtensionLocale } from '../i18n';
import { gatewayFetch, type BrowserGatewayProfile } from './auth';

interface InstalledSpaceSummary {
  id: string;
  extensionId: string;
  name: string;
  enabled: boolean;
  installationState: string;
}

interface TabCandidate {
  id: number;
  title: string;
  url: string;
  selected: boolean;
}

export interface SpaceQuickActionsBarProps {
  locale: ExtensionLocale;
  profile: BrowserGatewayProfile;
  onOpenUrl: (url: string) => void;
}

export function SpaceQuickActionsBar({ locale, profile, onOpenUrl }: SpaceQuickActionsBarProps) {
  const zh = locale === 'zh-CN';
  const [mode, setMode] = useState<'closed' | 'clip' | 'promote'>('closed');
  const [spaces, setSpaces] = useState<InstalledSpaceSummary[]>([]);
  const [selectedAppId, setSelectedAppId] = useState('');
  const [tabs, setTabs] = useState<TabCandidate[]>([]);
  const [promoteTitle, setPromoteTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [openRoute, setOpenRoute] = useState<string | null>(null);

  const identity = {
    gatewayId: profile.gatewayId,
    deviceId: profile.deviceId,
    gatewayPublicKey: profile.gatewayPublicKey,
  };

  const openClip = useCallback(async () => {
    setMode('clip');
    setStatusMessage('');
    setOpenRoute(null);
    setBusy(true);
    try {
      const res = await gatewayFetch('/api/local-apps', {}, identity);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { apps?: InstalledSpaceSummary[] };
      const installed = (data.apps ?? []).filter((a) => a.enabled && a.installationState === 'installed');
      setSpaces(installed);
      if (installed[0] && !selectedAppId) setSelectedAppId(installed[0].id);
    } catch (cause) {
      setStatusMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [identity, selectedAppId]);

  const openPromote = useCallback(async () => {
    setMode('promote');
    setStatusMessage('');
    setOpenRoute(null);
    try {
      const queried = await chrome.tabs.query({ currentWindow: true });
      const candidates: TabCandidate[] = queried
        .filter((tab): tab is chrome.tabs.Tab & { id: number; url: string } =>
          typeof tab.id === 'number' && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url),
        )
        .slice(0, 20)
        .map((tab) => ({
          id: tab.id,
          title: (tab.title ?? tab.url).trim().slice(0, 120),
          url: tab.url,
          selected: true,
        }));
      setTabs(candidates);
      if (!promoteTitle && candidates[0]) {
        setPromoteTitle(candidates[0].title.slice(0, 32));
      }
    } catch (cause) {
      setStatusMessage(cause instanceof Error ? cause.message : String(cause));
    }
  }, [promoteTitle]);

  const handleClipActiveTab = useCallback(async () => {
    setBusy(true);
    setStatusMessage('');
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!active?.url || !/^https?:\/\//i.test(active.url)) {
        throw new Error(zh ? '当前标签页不是可剪藏的网页' : 'Active tab is not an http(s) page');
      }
      const res = await gatewayFetch(
        '/api/local-apps/capture',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(selectedAppId ? { appId: selectedAppId } : {}),
            channel: 'chrome_extension',
            title: (active.title ?? active.url).slice(0, 240),
            url: active.url,
            reviewState: 'pending',
          }),
        },
        identity,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const out = (await res.json()) as { deduplicated: boolean; pendingInboxCount: number };
      setStatusMessage(
        out.deduplicated
          ? (zh ? '该页面已存在于目标 Space 中' : 'This page is already captured in the target Space')
          : (zh ? `已剪藏入待确认收件箱（共 ${out.pendingInboxCount} 条）` : `Clipped to pending inbox (${out.pendingInboxCount} pending)`),
      );
    } catch (cause) {
      setStatusMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [identity, selectedAppId, zh]);

  const handlePromoteTabs = useCallback(async () => {
    const picked = tabs.filter((t) => t.selected);
    if (picked.length === 0) {
      setStatusMessage(zh ? '请至少选择 1 个标签页' : 'Select at least 1 tab');
      return;
    }
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await gatewayFetch(
        '/api/local-apps/promote',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceKind: 'browser_tabs',
            title: promoteTitle.trim() || picked[0]!.title.slice(0, 40),
            autoPinDesktop: true,
            preferStoreMatch: true,
            payload: {
              kind: 'browser_tabs',
              tabs: picked.map((t) => ({ url: t.url, title: t.title })),
            },
          }),
        },
        identity,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const promoted = (await res.json()) as { name: string; seededRecordCount: number; openRoute: string };
      setOpenRoute(promoted.openRoute);
      setStatusMessage(
        zh
          ? `已生成「${promoted.name}」并导入 ${promoted.seededRecordCount} 条真实网页记录`
          : `Created "${promoted.name}" seeded with ${promoted.seededRecordCount} tabs`,
      );
    } catch (cause) {
      setStatusMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [identity, promoteTitle, tabs, zh]);

  return (
    <section className="space-quick-bar" style={{ padding: '6px 10px', borderBottom: '1px solid var(--border-subtle, rgba(148,163,184,0.22))', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="secondary"
          onClick={() => (mode === 'clip' ? setMode('closed') : void openClip())}
        >
          {zh ? '剪藏到 Space' : 'Clip to Space'}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => (mode === 'promote' ? setMode('closed') : void openPromote())}
        >
          {zh ? '多标签升格 Space' : 'Tabs → Space'}
        </button>
      </div>

      {mode === 'clip' ? (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {spaces.length > 0 ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {spaces.map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  className={selectedAppId === sp.id ? 'primary' : 'secondary'}
                  onClick={() => setSelectedAppId(sp.id)}
                >
                  {sp.name}
                </button>
              ))}
            </div>
          ) : !busy ? (
            <div className="muted">{zh ? '暂无已安装 Space，可先使用「多标签升格 Space」创建。' : 'No installed Spaces yet. Try Tabs → Space first.'}</div>
          ) : null}
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="primary" disabled={busy || spaces.length === 0} onClick={() => void handleClipActiveTab()}>
              {busy ? (zh ? '处理中…' : 'Working…') : (zh ? '剪藏当前网页' : 'Clip active page')}
            </button>
            <button type="button" className="secondary" onClick={() => setMode('closed')}>
              {zh ? '收起' : 'Close'}
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'promote' ? (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            type="text"
            value={promoteTitle}
            onChange={(e) => setPromoteTitle(e.target.value)}
            placeholder={zh ? '新 Space 名称（如：东京 5 日行程）' : 'New Space title'}
            style={{ width: '100%', padding: '6px 8px', borderRadius: 8, border: '1px solid var(--border-subtle, rgba(148,163,184,0.35))', boxSizing: 'border-box' }}
          />
          <div style={{ maxHeight: 120, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {tabs.map((tab) => (
              <label key={tab.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={tab.selected}
                  onChange={() => setTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, selected: !t.selected } : t)))}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tab.title}</span>
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="primary" disabled={busy || tabs.length === 0} onClick={() => void handlePromoteTabs()}>
              {busy ? (zh ? '升格中…' : 'Promoting…') : (zh ? `一键升格 (${tabs.filter((t) => t.selected).length})` : `Promote (${tabs.filter((t) => t.selected).length})`)}
            </button>
            <button type="button" className="secondary" onClick={() => setMode('closed')}>
              {zh ? '收起' : 'Close'}
            </button>
          </div>
        </div>
      ) : null}

      {statusMessage ? (
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="muted">{statusMessage}</span>
          {openRoute ? (
            <button
              type="button"
              className="primary"
              onClick={() => onOpenUrl(`${profile.gatewayUrl.replace(/\/$/, '')}/#${openRoute}`)}
            >
              {zh ? '打开 Space' : 'Open Space'}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

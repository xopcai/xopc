import type { SpaceBlueprintExport } from '@xopcai/gateway-contract';
import { ArrowLeft, CheckCircle2, Layers, Loader2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchRemoteSpaceBlueprint, importSpaceBlueprint } from '@/features/local-apps/api';
import { useLocaleStore } from '@/stores/locale-store';

export function SpaceRemixImportPage() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const blueprintUrl = params.get('url')?.trim() ?? '';
  const hintTitle = params.get('title')?.trim() ?? '';

  const [loading, setLoading] = useState(Boolean(blueprintUrl));
  const [blueprint, setBlueprint] = useState<SpaceBlueprintExport | null>(null);
  const [customName, setCustomName] = useState(hintTitle);
  const [seedSampleRecords, setSeedSampleRecords] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!blueprintUrl) {
      setLoading(false);
      setError(zh ? '缺少蓝图地址参数。' : 'Missing blueprint URL parameter.');
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    void fetchRemoteSpaceBlueprint(blueprintUrl)
      .then((bp) => {
        if (!active) return;
        setBlueprint(bp);
        setCustomName(bp.name);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [blueprintUrl, zh]);

  async function handleImport() {
    if (!blueprint) return;
    setImporting(true);
    setError(null);
    try {
      const imported = await importSpaceBlueprint({
        blueprint,
        name: customName.trim() || blueprint.name,
        seedSampleRecords,
        autoPinDesktop: true,
      });
      navigate(`/apps/run/${encodeURIComponent(imported.extensionId)}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-surface-base p-6">
      <div className="w-full max-w-lg space-y-5 rounded-2xl border border-edge bg-surface-panel p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-fg">
            <Sparkles className="size-4 text-accent-fg" />
            <span>{zh ? 'Remix 到我的 XOPC Space' : 'Remix into your XOPC Space'}</span>
          </div>
          <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => navigate('/apps')}>
            <ArrowLeft className="size-3.5" />
            <span>{zh ? '返回' : 'Back'}</span>
          </Button>
        </div>

        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-6 w-2/3 rounded-md" />
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ) : error ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-xs text-danger">
              {error}
            </div>
            <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => navigate('/apps')}>
              {zh ? '前往我的 Spaces' : 'Go to Spaces'}
            </Button>
          </div>
        ) : blueprint ? (
          <div className="space-y-4">
            <div className="space-y-1.5 rounded-xl border border-edge bg-surface-inset p-4">
              <div className="flex items-center gap-2">
                <Layers className="size-4 text-accent-fg" />
                <h1 className="text-base font-semibold text-fg">{blueprint.name}</h1>
              </div>
              {blueprint.description ? (
                <p className="text-xs leading-relaxed text-fg-muted">{blueprint.description}</p>
              ) : null}
              <div className="flex flex-wrap gap-2 pt-1 text-[11px] text-fg-muted">
                <span>{zh ? `UI 文件：${blueprint.uiFiles.length} 个` : `${blueprint.uiFiles.length} UI files`}</span>
                <span>{zh ? `数据集合：${blueprint.collections.length} 个` : `${blueprint.collections.length} collections`}</span>
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="size-3" />
                  {zh ? '已脱敏（无原作者私密数据）' : 'Sanitized (zero private data)'}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-fg" htmlFor="remix-space-name">
                {zh ? '克隆后的 Space 名称' : 'Space name'}
              </label>
              <input
                id="remix-space-name"
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                maxLength={60}
                className="h-9 w-full rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg focus:border-accent focus:outline-none"
              />
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-fg">
              <input
                type="checkbox"
                checked={seedSampleRecords}
                onChange={(e) => setSeedSampleRecords(e.target.checked)}
                className="accent-accent"
              />
              <span>{zh ? '预填充示例数据以便立即体验' : 'Seed sample records for instant preview'}</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="secondary" className="h-8 px-3 text-xs" onClick={() => navigate('/apps')}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button
                variant="primary"
                className="h-8 px-4 text-xs"
                disabled={importing}
                onClick={() => void handleImport()}
              >
                {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                <span>{zh ? '克隆并打开 Space' : 'Clone & open Space'}</span>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

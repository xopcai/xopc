import { Download, Loader2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { exportSpaceBlueprint } from './api';

export function SpaceShareRemixPanel({
  appId,
  zh,
}: {
  appId: string;
  zh: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleExportBlueprint() {
    setBusy(true);
    setFeedback(null);
    try {
      const bp = await exportSpaceBlueprint(appId);
      const blob = new Blob([JSON.stringify(bp, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${bp.slug}.xopc-space.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setFeedback(zh ? '已导出脱敏蓝图（不含任何真实数据与凭据）' : 'Exported sanitized blueprint (zero personal records or secrets)');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 border-t border-edge-subtle pt-4 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-fg">
        <Download className="size-3.5 text-accent-fg" aria-hidden />
        <span>{zh ? '脱敏蓝图导出' : 'Sanitized Blueprint Export'}</span>
      </div>

      {feedback ? (
        <div className="rounded-lg border border-edge bg-surface-inset px-3 py-2 text-[11px] text-fg">
          {feedback}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className="h-7 px-2.5 py-1 text-xs"
          disabled={busy}
          onClick={() => void handleExportBlueprint()}
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
          <span>{zh ? '导出 .xopc-space.json' : 'Export blueprint'}</span>
        </Button>
      </div>
    </section>
  );
}

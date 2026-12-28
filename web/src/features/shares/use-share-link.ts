import { useCallback, useState } from 'react';

import {
  createAutoShare,
  createShare,
  type CreateShareParams,
  type CreateShareResponse,
} from '@/features/shares/shares-api';
import type { ShareLinkResult } from '@/features/shares/share-link-dialog';
import { isCloudModeEnabled } from '@/lib/cloud-mode';

export function useShareLink() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ShareLinkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingParams, setPendingParams] = useState<CreateShareParams | null>(null);

  const createShareLink = useCallback((params: CreateShareParams) => {
    setDialogOpen(true);
    setPendingParams(params);
    setResult(null);
    setError(null);
  }, []);

  const confirmShareLink = useCallback(async (options?: Pick<CreateShareParams, 'ttlMs' | 'maxViews' | 'description' | 'delivery'>) => {
    if (!pendingParams || loading) return null;
    setLoading(true);
    setError(null);
    try {
      const merged: CreateShareParams = { ...pendingParams, ...options };
      const cloudMode = isCloudModeEnabled();
      const requestedDelivery = cloudMode ? 'hosted' : (merged.delivery ?? 'auto');
      const canUseAutoShare =
        !merged.uri
        && merged.kind !== 'directory'
        && (requestedDelivery === 'hosted' || requestedDelivery === 'auto');

      if (canUseAutoShare) {
        const autoRes = await createAutoShare({
          ...(merged.path ? { path: merged.path } : {}),
          ...(merged.fileId ? { fileId: merged.fileId } : {}),
          ...(merged.spaceVersion ? { spaceVersion: merged.spaceVersion } : {}),
          title: merged.fileName,
          description: merged.description,
          ttlMs: merged.ttlMs,
          maxViews: merged.maxViews,
          conversationId: merged.conversationId,
          agentId: merged.agentId,
          delivery: requestedDelivery,
        });
        const share = autoRes.payload.share;
        const normalized: ShareLinkResult = {
          id: share.id,
          token: '',
          kind: share.kind,
          delivery: share.delivery,
          shareUrl: share.shareUrl,
          lanUrl: share.lanUrl,
          reachability: share.reachability,
          reachabilityHint: share.reachabilityHint,
          expiresAt: share.expiresAt,
          maxViews: share.maxViews,
          fileName: share.title,
          fileSize: 0,
          directory: null,
        };
        setResult(normalized);
        return normalized;
      }

      const res: CreateShareResponse = await createShare(merged);
      setResult(res.payload);
      return res.payload;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  }, [loading, pendingParams]);

  const resetShareLink = useCallback(() => {
    setResult(null);
    setError(null);
    setLoading(false);
    setPendingParams(null);
  }, []);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setDialogOpen(open);
      if (!open) resetShareLink();
    },
    [resetShareLink],
  );

  return {
    dialogOpen,
    loading,
    result,
    error,
    pendingParams,
    createShareLink,
    confirmShareLink,
    handleOpenChange,
  };
}

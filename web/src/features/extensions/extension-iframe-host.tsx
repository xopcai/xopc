import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { LocalAppResourceScopes } from '@xopcai/gateway-contract';

import { uiPatchReducer } from '@/lib/settings-form-draft';

import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { useThemeStore } from '@/stores/theme-store';
import { useGatewayStore } from '@/stores/gateway-store';

import { buildExtensionAssetUrl } from './extension-asset-url';
import { ExtensionPermissionDialog } from './extension-permission-dialog';
import { AutomationProposalDialog } from './automation-proposal-dialog';
import { ResourceRequestDialog } from './resource-request-dialog';
import { AttachmentPicker, type AttachmentPrompt } from './attachment-picker';
import { confirmExtensionUiGrant, resolveExtensionUiGrant, type ExtensionUiGrant } from './extension-authoritative-grants';
import { useExtensionRouter } from './extension-provider';
import { buildThemeInfo } from './theme-bridge';

const DEFAULT_MIN = 48;
const DEFAULT_MAX = 2000;

/** Sandboxed extension UI: no `allow-same-origin` so the document is opaque-isolated from the host origin. */
const EXTENSION_IFRAME_SANDBOX = 'allow-scripts allow-forms allow-popups';

type IframeHostUi = {
  allowed: boolean;
  dialogOpen: boolean;
  reloadKey: number;
  loadError: boolean;
  dynamicHeight: number;
  grantResolved: boolean;
  grantError: string | null;
  manifestDigest: string | null;
  grantedPermissions: string[];
  grantRevision?: string;
  localApp?: boolean;
  resourceScopes?: LocalAppResourceScopes;
};

export type ExtensionIframeHostProps = {
  extensionId: string;
  /** Display name for the permission dialog; falls back to `extensionId`. */
  extensionName?: string;
  entrypoint: string;
  permissions?: string[];
  title?: string;
  className?: string;
  fixedHeight?: number;
  fillHeight?: boolean;
  maxHeight?: number;
  minHeight?: number;
  initialData?: unknown;
};

export function ExtensionIframeHost({
  extensionId,
  extensionName,
  entrypoint,
  permissions,
  title,
  className,
  fixedHeight,
  fillHeight = false,
  maxHeight = DEFAULT_MAX,
  minHeight = DEFAULT_MIN,
  initialData,
}: ExtensionIframeHostProps) {
  const language = useLocaleStore((s) => s.language);
  const t = messages(language).extensionUi;
  const router = useExtensionRouter();
  const gatewayUrl = useGatewayStore(state => state.baseUrl);
  const namespace = useGatewayStore(state => state.conversationId);
  const generation = useRef(0);
  const confirming = useRef(false);
  const [reviewGrant, setReviewGrant] = useState<ExtensionUiGrant | null>(null);
  const [proposalReview, setProposalReview] = useState<{ id: string; identity: string } | null>(null);
  const [resourceReview, setResourceReview] = useState<{ id: string; identity: string } | null>(null);
  const [attachment, setAttachment] = useState<{ prompt: AttachmentPrompt; identity: string } | null>(null);
  const proposalIdentity = JSON.stringify([extensionId, gatewayUrl, namespace]);
  useEffect(() => {
    const review = (event: Event) => {
      const detail = (event as CustomEvent<{ extensionId: string; requestId: string }>).detail;
      if (detail?.extensionId === extensionId) setResourceReview({ id: detail.requestId, identity: proposalIdentity });
    };
    const pick = (event: Event) => { const prompt = (event as CustomEvent<AttachmentPrompt>).detail;
      if (prompt?.extensionId === extensionId) setAttachment({ prompt, identity: proposalIdentity }); };
    window.addEventListener('extension-review-resource-request', review); window.addEventListener('extension-pick-attachment', pick);
    return () => { window.removeEventListener('extension-review-resource-request', review); window.removeEventListener('extension-pick-attachment', pick); };
  }, [extensionId, proposalIdentity]);
  useEffect(() => {
    const review = (event: Event) => {
      const detail = (event as CustomEvent<{ extensionId: string; proposalId: string }>).detail;
      if (detail?.extensionId === extensionId) setProposalReview({ id: detail.proposalId, identity: proposalIdentity });
    };
    window.addEventListener('extension-review-automation-proposal', review);
    return () => window.removeEventListener('extension-review-automation-proposal', review);
  }, [extensionId, proposalIdentity]);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const resolved = useThemeStore((s) => s.resolved);
  const displayName = extensionName?.trim() || extensionId;
  const iframeTitle = title?.trim() || `Extension ${extensionId}`;
  const permsKey = useMemo(
    () => JSON.stringify(Array.from(permissions ?? []).toSorted()),
    [permissions],
  );
  /** Stable list so registerIframe effect does not churn every render (permissions ?? [] is a new []). */
  const permList = useMemo(() => JSON.parse(permsKey) as string[], [permsKey]);

  const [ui, dispatch] = useReducer(uiPatchReducer<IframeHostUi>, {
    allowed: false,
    dialogOpen: false,
    reloadKey: 0,
    loadError: false,
    dynamicHeight: fixedHeight ?? Math.min(maxHeight, Math.max(minHeight, 320)),
    grantResolved: false,
    grantError: null,
    manifestDigest: null,
    grantedPermissions: [],
  });
  const { allowed, dialogOpen, reloadKey, loadError, dynamicHeight, grantResolved, grantError } = ui;

  useEffect(() => {
    let active = true;
    confirming.current = false;
    setReviewGrant(null);
    dispatch({ type: 'patch', patch: { allowed: false, dialogOpen: false, grantResolved: false, grantError: null, manifestDigest: null, grantedPermissions: [] } });
    void resolveExtensionUiGrant(extensionId).then((grant) => {
      if (!active) return;
      if (grant.extensionId !== extensionId || !grant.manifestDigest) throw new Error('Could not verify plugin permissions');
      dispatch({
        type: 'patch',
        patch: {
          allowed: grant.granted,
          dialogOpen: !grant.granted,
          grantResolved: true,
          manifestDigest: grant.manifestDigest,
          grantedPermissions: grant.permissions,
          grantRevision: grant.grantRevision,
          localApp: Boolean(grant.appId),
          resourceScopes: grant.resourceScopes,
        },
      });
    }).catch((cause) => {
      if (!active) return;
      dispatch({
        type: 'patch',
        patch: {
          allowed: false,
          dialogOpen: true,
          grantResolved: true,
          grantError: cause instanceof Error ? cause.message : String(cause),
        },
      });
    });
    return () => { active = false; generation.current += 1; };
  }, [extensionId, permList, gatewayUrl, namespace, reloadKey]);

  const setDialogOpen = useCallback(
    (open: boolean) => dispatch({ type: 'patch', patch: { dialogOpen: open } }),
    [],
  );

  useEffect(() => {
    const review = (event: Event) => {
      if ((event as CustomEvent<{ extensionId: string }>).detail?.extensionId !== extensionId) return;
      const current = generation.current;
      void resolveExtensionUiGrant(extensionId).then(grant => {
        if (current !== generation.current || useGatewayStore.getState().baseUrl !== gatewayUrl || useGatewayStore.getState().conversationId !== namespace) return;
        // Keep the running frame's authority unchanged until explicit confirmation replaces the frame.
        setReviewGrant(grant); dispatch({ type: 'patch', patch: { dialogOpen: true, grantError: null } });
      }).catch(() => dispatch({ type: 'patch', patch: { grantError: t.loadFailed } }));
    };
    window.addEventListener('extension-review-permissions', review);
    return () => window.removeEventListener('extension-review-permissions', review);
  }, [extensionId, gatewayUrl, namespace, t.loadFailed]);

  const src = useMemo(
    () => buildExtensionAssetUrl(extensionId, entrypoint),
    [extensionId, entrypoint],
  );

  useLayoutEffect(() => {
    if (!allowed) return;
    const el = iframeRef.current;
    if (!el) return;
    if (ui.localApp) router.registerIframe(extensionId, el, ui.grantedPermissions, ui.manifestDigest ?? undefined, ui.grantRevision, true);
    else router.registerIframe(extensionId, el, ui.grantedPermissions, ui.manifestDigest ?? undefined);
    const unsubscribe = router.subscribeExtensionEvents(extensionId, (msg) => {
      if (msg.event !== 'ui.resize') return;
      if (!msg.data || typeof msg.data !== 'object' || msg.data === null) return;
      const h = Number((msg.data as { height?: unknown }).height);
      if (!Number.isFinite(h)) return;
      const clamped = Math.min(maxHeight, Math.max(minHeight, h));
      if (fixedHeight === undefined) {
        dispatch({ type: 'patch', patch: { dynamicHeight: clamped } });
      }
    });
    return () => {
      unsubscribe();
      router.unregisterIframe(extensionId);
    };
  }, [allowed, extensionId, fixedHeight, maxHeight, minHeight, ui.grantedPermissions, ui.manifestDigest, ui.grantRevision, ui.localApp, router, reloadKey]);

  useEffect(() => {
    if (!allowed) return;
    const th = buildThemeInfo(resolved);
    router.sendEvent(extensionId, 'theme.changed', th);
  }, [allowed, extensionId, resolved, router]);

  const style: CSSProperties =
    fixedHeight !== undefined
      ? { width: '100%', height: fixedHeight, border: 'none' }
      : fillHeight
        ? { width: '100%', height: '100%', border: 'none' }
        : { width: '100%', height: dynamicHeight, border: 'none' };

  const handleConfirmGrant = (resourceScopes?: LocalAppResourceScopes) => {
    const reviewedDigest = reviewGrant?.manifestDigest ?? ui.manifestDigest;
    if (confirming.current || !reviewedDigest) return;
    confirming.current = true;
    const current = generation.current;
    const isCurrent = () => generation.current === current && useGatewayStore.getState().baseUrl === gatewayUrl
      && useGatewayStore.getState().conversationId === namespace;
    const confirmation = ui.localApp ? confirmExtensionUiGrant(extensionId, reviewedDigest, resourceScopes)
      : confirmExtensionUiGrant(extensionId, reviewedDigest);
    void confirmation.then((grant) => {
      if (!isCurrent()) return;
      if (!grant.granted || grant.extensionId !== extensionId || grant.manifestDigest !== reviewedDigest) throw new Error('Permission grant was not persisted');
      setReviewGrant(null);
      dispatch({ type: 'patch', patch: { allowed: true, dialogOpen: false, grantError: null, manifestDigest: grant.manifestDigest,
        grantedPermissions: grant.permissions, grantRevision: grant.grantRevision, resourceScopes: grant.resourceScopes,
        reloadKey: allowed ? reloadKey + 1 : reloadKey } });
    }).catch((cause) => {
      if (!isCurrent()) return;
      dispatch({
        type: 'patch',
        patch: { allowed: false, manifestDigest: null, grantError: cause instanceof Error ? cause.message : String(cause) },
      });
    }).finally(() => { if (isCurrent()) confirming.current = false; });
  };

  const permissionDialog = <ExtensionPermissionDialog open={dialogOpen} onOpenChange={setDialogOpen} extensionId={extensionId}
    extensionName={displayName} permissions={reviewGrant?.permissions ?? ui.grantedPermissions} localApp={ui.localApp}
    resourceScopes={reviewGrant?.resourceScopes ?? ui.resourceScopes}
    error={grantError} confirmDisabled={!(reviewGrant?.manifestDigest ?? ui.manifestDigest)} onConfirm={handleConfirmGrant} />;

  if (!grantResolved) {
    return <div className={`${className ?? ''} min-h-32 animate-pulse rounded-lg bg-surface-inset`} />;
  }

  if (!allowed) {
    return (
      <>
        {permissionDialog}
        {!dialogOpen ? (
          <div
            className={
              className
                ? `${className} rounded-lg border border-edge border-dashed bg-surface-base p-4 text-sm text-fg-muted`
                : 'rounded-lg border border-edge border-dashed bg-surface-base p-4 text-sm text-fg-muted'
            }
          >
            {grantError ? <p className="mb-2 text-danger">{grantError}</p> : null}
            <p>{t.deniedHint}</p>
            <button
              type="button"
              className="mt-2 text-sm font-medium text-accent underline-offset-2 hover:underline"
              onClick={() => dispatch({ type: 'patch', patch: { reloadKey: reloadKey + 1 } })}
            >
              {t.reviewPermissions}
            </button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col">
      {ui.localApp && resourceReview?.identity === proposalIdentity ? <ResourceRequestDialog key={resourceReview.id} extensionId={extensionId}
        requestId={resourceReview.id} zh={language === 'zh'} onClose={() => setResourceReview(null)} /> : null}
      {ui.localApp && attachment?.identity === proposalIdentity ? <AttachmentPicker prompt={attachment.prompt} zh={language === 'zh'} onClose={() => setAttachment(null)} /> : null}
      {ui.localApp && proposalReview?.identity === proposalIdentity ? <AutomationProposalDialog key={proposalReview.id}
        extensionId={extensionId} proposalId={proposalReview.id} zh={language === 'zh'} onClose={() => setProposalReview(null)} /> : null}
      {permissionDialog}
      {grantError ? <p role="alert" className="p-3 text-sm text-danger">{grantError}</p> : null}
      {loadError ? (
        <div className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-fg">
          <p>{t.loadFailed}</p>
          <p className="mt-2 text-xs text-fg-muted">{t.loadFailedConnectionHint}</p>
          <button
            type="button"
            className="mt-2 font-medium text-accent underline-offset-2 hover:underline"
            onClick={() => {
              dispatch({ type: 'patch', patch: { loadError: false, reloadKey: reloadKey + 1 } });
            }}
          >
            {t.retryLoad}
          </button>
        </div>
      ) : null}
      <iframe
        key={`${extensionId}-${entrypoint}-${reloadKey}`}
        ref={iframeRef}
        className={className}
        title={iframeTitle}
        src={src}
        style={style}
        sandbox={ui.localApp ? 'allow-scripts' : EXTENSION_IFRAME_SANDBOX}
        referrerPolicy="no-referrer"
        onError={() => dispatch({ type: 'patch', patch: { loadError: true } })}
        onLoad={() => {
          dispatch({ type: 'patch', patch: { loadError: false } });
          router.sendInit(extensionId, buildThemeInfo(useThemeStore.getState().resolved), language);
          if (initialData !== undefined) {
            router.sendEvent(extensionId, 'widget.data', initialData);
          }
        }}
      />
    </div>
  );
}

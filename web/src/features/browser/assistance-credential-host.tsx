import * as Dialog from '@radix-ui/react-dialog';
import { KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';

import { BrowserAssistanceVaultPanel } from './browser-assistance-vault-panel';

export interface AssistanceCredentialSession {
  conversationId: string;
  assistanceId: string;
  category: 'login' | 'mfa';
  site?: string;
  zh: boolean;
  onResumed?: () => void;
}

interface AssistanceCredentialStoreState {
  session: AssistanceCredentialSession | null;
  hostCount: number;
  openSession: (session: AssistanceCredentialSession) => void;
  closeSession: (assistanceId?: string) => void;
  registerHost: () => () => void;
}

export const useAssistanceCredentialStore = create<AssistanceCredentialStoreState>((set) => ({
  session: null,
  hostCount: 0,
  openSession: (session) => set({ session }),
  closeSession: (assistanceId) =>
    set((state) => {
      if (!state.session) return state;
      if (assistanceId && state.session.assistanceId !== assistanceId) return state;
      return { session: null };
    }),
  registerHost: () => {
    set((state) => ({ hostCount: state.hostCount + 1 }));
    return () => {
      set((state) => ({
        hostCount: Math.max(0, state.hostCount - 1),
        session: state.hostCount <= 1 ? null : state.session,
      }));
    };
  },
}));

/**
 * Compact card-level trigger rendered inside virtualized chat rows so opening the
 * credential/OTP dialog never binds form state to the virtualized message row lifecycle.
 */
export function AssistanceCredentialTrigger({
  conversationId,
  assistanceId,
  category,
  site,
  zh,
  onResumed,
}: AssistanceCredentialSession) {
  const activeSession = useAssistanceCredentialStore((state) => state.session);
  const openSession = useAssistanceCredentialStore((state) => state.openSession);
  const isOpenHere =
    activeSession?.conversationId === conversationId
    && activeSession?.assistanceId === assistanceId
    && activeSession?.category === category;

  const title = category === 'mfa'
    ? (zh ? '安全填入验证码' : 'Secure verification code')
    : (zh ? '密码本安全登录' : 'Vault sign-in');
  const subtitle = site
    ? (category === 'mfa'
      ? (zh ? `将在独立安全窗口中为 ${site} 填入验证码` : `Enter code for ${site} in a secure dialog`)
      : (zh ? `使用密码本或临时凭据安全登录 ${site}` : `Sign in to ${site} using Vault or one-time credentials`))
    : (category === 'mfa'
      ? (zh ? '在独立安全窗口中输入验证码并继续' : 'Enter your verification code in a secure dialog')
      : (zh ? '在独立安全窗口中输入账号密码并继续' : 'Enter credentials in a secure dialog'));

  return (
    <div
      data-assistance-credential-trigger={category}
      data-assistance-credential-open={isOpenHere ? 'true' : undefined}
      className="mx-2.5 mb-2.5 flex items-center justify-between gap-2.5 rounded-xl border border-edge-subtle bg-surface-grouped/75 px-3 py-2.5 text-xs"
    >
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          {category === 'mfa' ? <ShieldCheck className="size-3.5" aria-hidden /> : <KeyRound className="size-3.5" aria-hidden />}
        </span>
        <div className="min-w-0">
          <p className="truncate font-medium text-fg">{title}</p>
          <p className="mt-0.5 truncate text-[11px] text-fg-muted">{subtitle}</p>
        </div>
      </div>
      <Button
        type="button"
        variant="primary"
        onClick={() => openSession({ conversationId, assistanceId, category, site, zh, onResumed })}
        className="h-7 shrink-0 rounded-lg px-2.5 text-xs font-medium"
      >
        {isOpenHere
          ? (zh ? '正在输入' : 'Open')
          : category === 'mfa'
            ? (zh ? '填入验证码' : 'Enter code')
            : (zh ? '安全登录' : 'Sign in')}
      </Button>
    </div>
  );
}

/**
 * Surface-level modal host mounted outside the virtualized message list so scrolling
 * or recycling chat rows never unmounts an in-progress password or OTP form.
 */
export function AssistanceCredentialHost({ conversationId }: { conversationId: string | null | undefined }) {
  const session = useAssistanceCredentialStore((state) => state.session);
  const closeSession = useAssistanceCredentialStore((state) => state.closeSession);
  const registerHost = useAssistanceCredentialStore((state) => state.registerHost);

  const normalizedConversationId = conversationId ?? null;
  const prevConversationIdRef = useRef<string | null>(normalizedConversationId);

  useEffect(() => registerHost(), [registerHost]);

  // Discard any in-progress credential form only when this host's own conversation switches away.
  useEffect(() => {
    const prevConversationId = prevConversationIdRef.current;
    prevConversationIdRef.current = normalizedConversationId;
    if (
      prevConversationId !== normalizedConversationId
      && prevConversationId !== null
      && session?.conversationId === prevConversationId
    ) {
      closeSession();
    }
  }, [closeSession, normalizedConversationId, session]);

  const open = Boolean(session && normalizedConversationId && session.conversationId === normalizedConversationId);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeSession();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          data-assistance-credential-host=""
          className="fixed left-1/2 top-1/2 z-[71] flex h-[min(78vh,30rem)] w-[min(92vw,27rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-panel shadow-elevated focus:outline-none"
        >
          {session ? (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    {session.category === 'mfa'
                      ? <ShieldCheck className="size-4" aria-hidden />
                      : <Lock className="size-4" aria-hidden />}
                  </span>
                  <div className="min-w-0">
                    <Dialog.Title className="truncate text-sm font-semibold text-fg">
                      {session.category === 'mfa'
                        ? (session.zh ? '安全填入验证码' : 'Secure verification')
                        : (session.zh ? '密码本安全登录' : 'Secure Vault sign-in')}
                    </Dialog.Title>
                    <Dialog.Description className="truncate text-xs text-fg-muted">
                      {session.site
                        ? (session.zh
                          ? `凭据直接注入 ${session.site}，不经过模型上下文`
                          : `Filled directly into ${session.site}; never sent to the model`)
                        : (session.zh
                          ? '凭据直接注入当前网页，不经过模型上下文'
                          : 'Filled directly into the page; never sent to the model')}
                    </Dialog.Description>
                  </div>
                </div>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label={session.zh ? '关闭' : 'Close'}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </Dialog.Close>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <BrowserAssistanceVaultPanel
                  conversationId={session.conversationId}
                  assistanceId={session.assistanceId}
                  category={session.category}
                  site={session.site}
                  zh={session.zh}
                  embeddedInDialog
                  onResumed={() => {
                    session.onResumed?.();
                    closeSession(session.assistanceId);
                  }}
                />
              </div>
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { hasPendingWorkDiscovery } from '@/features/onboarding/onboarding-experience-state';
import {
  dismissWorkDiscoveryOnboarding,
  fetchWorkDiscoveryOnboarding,
  type WorkDiscoveryOnboardingSnapshot,
} from '@/features/work-discovery/api';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import {
  isDeepUnderstandingInviteEligible,
  useWorkspaceDisclosureStore,
} from '@/stores/workspace-disclosure-store';

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

/** Non-modal workbench card inviting users to run Deep Understanding after initial trust is built. */
export function DeepUnderstandingInviteCard() {
  const navigate = useNavigate();
  const token = useGatewayStore((s) => s.conversationId);
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const disclosure = useWorkspaceDisclosureStore((s) => s.disclosure);
  const updateInvite = useWorkspaceDisclosureStore((s) => s.updateDeepUnderstandingInvite);
  const [snapshot, setSnapshot] = useState<WorkDiscoveryOnboardingSnapshot | null>(null);

  useEffect(() => {
    if (!token) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    void fetchWorkDiscoveryOnboarding()
      .then((next) => {
        if (!cancelled) setSnapshot(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  const eligible = isDeepUnderstandingInviteEligible(disclosure, hasPendingWorkDiscovery(snapshot));
  if (!eligible) return null;

  return (
    <section
      data-deep-understanding-invite=""
      aria-labelledby="deep-understanding-invite-title"
      className="rounded-xl border border-accent/25 bg-surface-panel p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg" aria-hidden>
          <Sparkles className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="deep-understanding-invite-title" className="text-sm font-semibold text-fg">
            {zh ? '想让 xopc 更懂你的工作和生活习惯吗？' : 'Want xopc to understand your workflow better?'}
          </h2>
          <p className="mt-1 text-xs leading-5 text-fg-muted">
            {zh
              ? '你可以按需选择本地笔记、常用文件夹或外部连接器，让助理总结你的偏好与常用项目脉络（全过程透明可控，随时可取消）。'
              : 'Optionally share notes, folders, or connectors so your assistant adapts to your style and active projects. Everything stays transparent and editable.'}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              className="h-8 rounded-lg px-3 text-xs"
              onClick={() => {
                void updateInvite('completed');
                navigate('/onboarding/workspace');
              }}
            >
              {zh ? '开始深度理解（约 2 分钟）' : 'Start deep understanding (~2 min)'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="h-8 rounded-lg px-3 text-xs"
              onClick={() => void updateInvite('snoozed', Date.now() + THREE_DAYS_MS)}
            >
              {zh ? '3 天后再说' : 'Remind me in 3 days'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-8 rounded-lg px-2.5 text-xs"
              onClick={() => {
                void updateInvite('dismissed');
                void dismissWorkDiscoveryOnboarding().catch(() => {});
              }}
            >
              {zh ? '暂不需要' : 'Not now'}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

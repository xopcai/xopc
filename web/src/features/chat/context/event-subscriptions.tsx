import type { EventSubscriptionView } from '@xopcai/gateway-contract';
import { useEffect, useState } from 'react';
import useSWR from 'swr';

import { GitHubReplyCard } from './github-reply';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

const labels: Record<string, string> = {
  draft: '待确认',
  on_demand: '按需核对',
  active: '生效中',
  paused: '已暂停',
  cancelled: '已取消',
  failed: '处理失败',
  silent: '静默完成',
  waiting_user: '等待回应',
  waiting_task: '正在只读复审',
  answered: '已回应',
  published: '已送达',
  inbox: '待查看',
  recorded: '已记录',
  shadow: '试跑',
  ready: '待发布',
  running: '处理中',
  retry: '等待重试',
  open: '等待处理',
  stale: '已失效',
  already_handled: '此前已处理',
  observed: '仅记录',
  no_update: '无新增要求',
  on_change: '有变化时提醒',
  always: '每次提醒',
  history_only: '仅记录',
  digest: '每日汇总',
  latest: '最新快照',
  superseded: '已有更新',
  collect: '汇聚',
  immediate: '即时',
  pending: '正在核对起点',
  live: '监听中',
  unsupported: '缺少所需读取能力',
  degraded: '核对失败，将重试',
  needs_auth: '需要重新授权',
  activate: '确认订阅',
  pause: '暂停',
  resume: '恢复',
  cancel: '取消订阅',
};

const batchErrorLabels: Record<string, { zh: string; en: string }> = {
  budget_exhausted: { zh: '超出评估预算', en: 'Evaluation budget exceeded' },
  timeout: { zh: '评估超时', en: 'Evaluation timed out' },
  stale_evaluation: { zh: '上下文已变更，待重评', en: 'Context changed during evaluation' },
  invalid_decision: { zh: '评估结果校验未通过', en: 'Invalid evaluation output' },
  batch_too_large: { zh: '批次内容超出上限', en: 'Batch exceeded size limit' },
  incomplete_batch: { zh: '事件内容不完整', en: 'Incomplete event content' },
  snapshot_unavailable: { zh: '远端状态暂不可用', en: 'Remote snapshot unavailable' },
  evaluation_failed: { zh: '评估未完成', en: 'Evaluation incomplete' },
};

function formatBatchError(code: string, zh: boolean) {
  const entry = batchErrorLabels[code];
  if (entry) return zh ? entry.zh : entry.en;
  return zh ? '评估未完成' : 'Evaluation incomplete';
}

export function EventSubscriptions({ conversationId, zh }: { conversationId: string; zh: boolean }) {
  const url = apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/event-subscriptions`);
  const principal = useGatewayStore((state) => state.conversationId);
  const { data, error, isLoading, mutate } = useSWR([url, principal], () => fetchJson<EventSubscriptionView>(url), {
    // Changes can arrive while the panel is unmounted, even within SWR's default two seconds.
    dedupingInterval: 0,
    revalidateOnMount: true,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
  const nextExpiry = Math.min(...(data?.subscriptions ?? []).map((item) => item.draftExpiresAt ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(
      () => {
        void mutate();
      },
      Math.max(0, nextExpiry + 1 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextExpiry, mutate]);
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      void mutate();
    };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string; key?: string }>).detail;
      if ((detail?.conversationId ?? detail?.key) !== conversationId) return;
      timer ??= window.setTimeout(() => {
        timer = undefined;
        refresh();
      }, 150);
    };
    window.addEventListener('session-event-subscriptions-changed', changed);
    window.addEventListener('session-updated', changed);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('session-event-subscriptions-changed', changed);
      window.removeEventListener('session-updated', changed);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [conversationId, mutate]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = (value: string) => (zh ? (labels[value] ?? value) : value.replaceAll('_', ' '));
  const button = 'text-xs text-fg-muted hover:text-fg disabled:opacity-50 underline underline-offset-2';
  async function send(body: object) {
    setPending(true);
    setFailed(false);
    try {
      await mutate(
        await fetchJson<EventSubscriptionView>(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { revalidate: false },
      );
    } catch {
      setFailed(true);
      await mutate().catch(() => undefined);
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="space-y-2 border-t border-edge-subtle px-2 pt-3 text-xs text-fg-muted">
      <h3 className="font-medium text-fg-subtle">
        {zh ? '事件订阅' : 'Event subscriptions'} {data?.subscriptions.length}
      </h3>
      {data?.shadow && <p>{zh ? '试跑中，仅记录匹配，不运行助手。' : 'Preview only. No agent runs.'}</p>}
      {isLoading && <Skeleton className="h-10 w-full" />}
      {(failed || error) && (
        <button
          type="button"
          className={button}
          onClick={() => {
            setFailed(false);
            void mutate();
          }}
        >
          {zh ? '订阅状态不可用，点击刷新' : 'Subscription unavailable. Refresh'}
        </button>
      )}
      {!error &&
        data?.replies?.map((reply) => (
          <GitHubReplyCard
            key={reply.approval?.key ?? reply.batch}
            reply={reply}
            zh={zh}
            pending={pending}
            send={send}
          />
        ))}
      {!error && data?.subscriptions.length === 0 && (
        <>
          <p>{zh ? '暂无订阅。可在聊天中让助手关注任务变化。' : 'Ask in chat to follow a task.'}</p>
          {data.sources?.some((source) => source.accounts?.length) && (
            <p>
              {zh
                ? '也可在聊天中订阅已连接账号的事件。'
                : 'You can also follow events from connected accounts in chat.'}
            </p>
          )}
        </>
      )}
      {!error && data && data.subscriptions.length > 1 && (
        <button
          className={button}
          disabled={pending}
          type="button"
          onClick={() => {
            if (window.confirm(zh ? '取消下列所有订阅？' : 'Cancel all listed subscriptions?')) {
              void send({
                action: 'cancelMany',
                targets: data.subscriptions.map(({ id, revision }) => ({ id, revision })),
              });
            }
          }}
        >
          {zh ? '全部取消' : 'Cancel all'}
        </button>
      )}
      {!error &&
        data?.subscriptions.map((sub) => {
          const ref = { id: sub.id, revision: sub.revision };
          const next = sub.state === 'draft' ? 'activate' : sub.state === 'paused' ? 'resume' : 'pause';
          const recent = data.recent.filter((item) => item.subscriptionId === sub.id);
          return (
            <div key={sub.id} className="space-y-1.5 break-words rounded-lg border border-edge p-2">
              <p className="flex justify-between gap-2">
                <strong className="break-all text-fg">{sub.resource}</strong>
                <span className="shrink-0">{label(sub.state)}</span>
              </p>
              <p>{sub.purpose}</p>
              {(sub.watches ?? (sub.watch ? [sub.watch] : [])).map((watch, index) => (
                <div key={index} className="space-y-1 break-all">
                  <p>
                    {watch.label} · {watch.definition}
                  </p>
                  <p>{Object.values(watch.scope).flat().join(' · ')}</p>
                  {watch.verificationOnly ? (
                    <p>{zh ? '仅在有请求时核对 PR，不监听更新。' : 'Checks the PR on request only. No PR updates.'}</p>
                  ) : (
                    <p>
                      {zh
                        ? '约每分钟只读核对，可能遗漏两次核对间的变化。'
                        : 'Read-only checks about every minute. Intermediate changes may be missed.'}
                    </p>
                  )}
                  {watch.transport && watch.transport !== 'poll' && (
                    <p>
                      {zh ? '托管频道触发器 + 定时核对' : 'Managed channel trigger + polling'} ·{' '}
                      {label(watch.transport)}
                    </p>
                  )}
                  {watch.gap && (
                    <p>{zh ? '信号有缺口，已安排重新核对。' : 'Signal gap. A fresh check was scheduled.'}</p>
                  )}
                  {watch.selfMention && (
                    <p>
                      {zh
                        ? '读取频道消息，仅处理提及本人并带匹配链接的请求。'
                        : 'Reads channel messages. Only mentions with matching links qualify.'}
                    </p>
                  )}
                  {watch.requiresLink && !watch.selfMention && (
                    <p>{zh ? '仅处理包含目标链接的消息。' : 'Requires the target link.'}</p>
                  )}
                  {watch.follow && (
                    <div>
                      <p>
                        {watch.follow.label} · {watch.follow.repository} · {watch.follow.changes.join(' / ')}
                      </p>
                      <p>
                        {zh ? '最多跟进' : 'PR limit'} {watch.follow.maxTargets} · {zh ? '截止' : 'Until'}{' '}
                        {new Date(watch.follow.expires).toLocaleString()}
                      </p>
                      {watch.follow.limited && (
                        <p>{zh ? '已达上限，未添加新目标。' : 'Limit reached. New targets were skipped.'}</p>
                      )}
                      {watch.follow.blocked && (
                        <p>{zh ? '部分目标无法核实。' : 'Some targets could not be verified.'}</p>
                      )}
                    </div>
                  )}
                  {watch.status === 'needs_auth' ? (
                    <p role="status">{zh ? '请核对该账号的授权' : 'Check access for this account'}</p>
                  ) : (
                    sub.state === 'active' && !sub.unavailable && <p role="status">{label(watch.status)}</p>
                  )}
                  {watch.startedAt && (
                    <p>
                      {zh ? '开始监听' : 'Listening since'} {new Date(watch.startedAt).toLocaleString()}
                    </p>
                  )}
                  {watch.removable && watch.selector && !sub.parentId && !sub.singleEvent && sub.state !== 'draft' && (
                    <button
                      type="button"
                      className={button}
                      disabled={pending}
                      onClick={() => {
                        if (
                          window.confirm(
                            zh
                              ? '移除此来源并暂停订阅？请核对保留的范围后再恢复。'
                              : 'Remove this source and pause the subscription? Review the remaining scopes before resuming.',
                          )
                        )
                          void send({ ...ref, action: 'remove', selector: watch.selector });
                      }}
                    >
                      {zh ? '移除此来源' : 'Remove this source'}
                    </button>
                  )}
                  {watch.lastSuccess && (
                    <p>
                      {zh ? '最近核对' : 'Last checked'} {new Date(watch.lastSuccess).toLocaleString()}
                    </p>
                  )}
                  {watch.lastEvent && (
                    <p>
                      {zh ? '最近收件' : 'Last received'} {new Date(watch.lastEvent).toLocaleString()}
                    </p>
                  )}
                </div>
              ))}
              {sub.migration && (
                <p>
                  {zh
                    ? '切换会暂停旧规则并重建基线，期间可能漏收。历史会话需重新关联。只读取新增消息摘要、PR 版本和评论，不含完整差异、消息编辑或发送授权。'
                    : 'Switching pauses the old rule and starts a new baseline. Updates may be missed. Link historical chats again after switching. Reads new excerpts, PR versions and comments only. No full diffs, message edits or send access.'}
                </p>
              )}
              {sub.replaced && (
                <p>{zh ? '已切换到连接账号，请从新规则回退。' : 'Use the replacement subscription to switch back.'}</p>
              )}
              {sub.canMigrate && (
                <MigrationOptions key={sub.id} sources={data.sources} sub={sub} zh={zh} pending={pending} send={send} />
              )}
              {sub.migration === 'switched' && (
                <button
                  type="button"
                  disabled={pending}
                  className={button}
                  onClick={() => {
                    if (
                      window.confirm(
                        zh
                          ? '停止新订阅并使用旧凭据恢复？旧规则从首次成功拉取后开始接收，期间的变化不会补发。'
                          : 'Restore the previous rule with its original credentials? Delivery resumes after the first successful read. Earlier changes will not be replayed.',
                      )
                    )
                      void send({ ...ref, action: 'rollbackMigration' });
                  }}
                >
                  {zh ? '回退到旧订阅' : 'Restore previous subscription'}
                </button>
              )}
              {sub.selectors.some((x) => x.type === 'slack.review.request') &&
                !sub.selectors.some((x) => x.type === 'github.pull.changed') && (
                  <p>{zh ? '未监听 GitHub 更新' : 'GitHub updates are not monitored'}</p>
                )}
              {sub.discovery && (
                <p>
                  {zh ? '查找历史对话' : 'Find previous chats'} ·{' '}
                  {sub.discovery.autoResume
                    ? zh
                      ? '自动续接唯一处理记录'
                      : 'Resume unique verified match'
                    : zh
                      ? '先让我选择'
                      : 'Ask first'}{' '}
                  ·{' '}
                  {sub.discovery.allowCreate
                    ? zh
                      ? '无候选时可新建'
                      : 'May create chat'
                    : zh
                      ? '不新建对话'
                      : 'No new chat'}
                </p>
              )}
              {sub.parentId && (
                <p>
                  {sub.singleEvent ? (zh ? '仅本次' : 'Once') : zh ? '由历史发现规则授权' : 'Linked to discovery rule'}
                </p>
              )}
              {data.choices
                ?.filter((q) => q.parent === sub.id)
                .map((q) => {
                  const select = (mode: string, destination?: string, transcript?: string) =>
                    void send({ action: 'choose', choice: q.id, stamp: q.stamp, mode, destination, transcript });
                  return (
                    <div key={q.id} className="space-y-2 border-t border-edge py-2">
                      <strong>
                        {!q.complete
                          ? zh
                            ? '正在核对历史记录'
                            : 'Checking history'
                          : zh
                            ? '选择接续对话'
                            : 'Choose a conversation'}
                      </strong>
                      {q.candidates.map((c) => (
                        <div key={c.id}>
                          <a className="underline" href={`#/chat/${c.id}`}>
                            {c.id.slice(0, 8)}
                          </a>{' '}
                          ·{' '}
                          {zh
                            ? (
                                {
                                  processed: '已处理',
                                  read: '读取过',
                                  mentioned: '提及过',
                                  pinned: '用户链接',
                                } as Record<string, string>
                              )[c.relation]
                            : c.relation}{' '}
                          {c.revision?.slice(0, 10)}
                          <div className="flex flex-wrap gap-2">
                            {(['once', 'bind', 'independent'] as const)
                              .filter((m) => !sub.derived || m !== 'independent')
                              .map((mode, i) => (
                                <button
                                  type="button"
                                  className={button}
                                  disabled={pending || !q.complete}
                                  key={mode}
                                  onClick={() => select(mode, c.id, c.transcript)}
                                >
                                  {
                                    (zh
                                      ? ['仅本次', '后续跟进', '独立订阅']
                                      : ['Once', 'Follow here', 'Independent subscription'])[i]
                                  }
                                </button>
                              ))}
                          </div>
                        </div>
                      ))}
                      <button
                        className={button}
                        type="button"
                        disabled={pending || !q.complete}
                        onClick={() => select('redirect', conversationId, q.originTranscript)}
                      >
                        {zh ? '改在当前对话跟进' : 'Follow in this chat'}
                      </button>
                      <button className={button} type="button" disabled={pending} onClick={() => select('exclude')}>
                        {zh ? '不再关联此资源' : 'Exclude this resource'}
                      </button>
                    </div>
                  );
                })}

              {sub.pendingAction && (
                <p>
                  {zh ? '待确认操作' : 'Pending confirmation'} · {label(sub.pendingAction)}
                </p>
              )}
              {sub.unavailable && (
                <p role="status">
                  {zh
                    ? '授权失效。可移除失效来源或重新订阅'
                    : 'Authorization expired. Remove the affected source or subscribe again.'}
                </p>
              )}
              {!sub.watch &&
                !sub.watches?.length &&
                sub.selectors.map((selector) => (
                  <div key={JSON.stringify(selector)} className="flex items-center justify-between gap-1">
                    <span className="break-all">
                      {selector.source} · {selector.type}
                    </span>
                    {sub.state === 'active' && sub.selectors.length > 1 && (
                      <button
                        type="button"
                        disabled={pending}
                        className={button}
                        onClick={() => void send({ ...ref, action: 'remove', selector })}
                      >
                        {zh ? '移除' : 'Remove'}
                      </button>
                    )}
                  </div>
                ))}
              <p>
                {label(sub.mode)} {sub.digestAt} {sub.timezone} · {label(sub.notification)}
              </p>
              {recent.length > 0 && (
                <details>
                  <summary className="cursor-pointer">
                    {zh ? '最近处理' : 'Recent'} · {label(recent[0].state)}
                  </summary>
                  {recent.map((item) => (
                    <div key={item.id} className="py-1">
                      {label(item.state)} {item.reason && label(item.reason)} {item.text}
                      {item.error && <span>{formatBatchError(item.error, zh)}</span>}
                      {item.state === 'failed' && (
                        <button
                          type="button"
                          disabled={pending}
                          className={button}
                          onClick={() => void send({ ...ref, action: 'retry', batchId: item.id })}
                        >
                          {zh ? '重试' : 'Retry'}
                        </button>
                      )}
                    </div>
                  ))}
                </details>
              )}
              <div className="flex gap-4">
                <button
                  type="button"
                  disabled={pending || sub.unavailable || sub.replaced}
                  className={button}
                  onClick={() => {
                    if (
                      next === 'activate' &&
                      sub.discovery &&
                      !window.confirm(
                        zh ? '允许此规则按以上设置查找和接续历史会话？' : 'Allow history lookup with these settings?',
                      )
                    )
                      return;
                    void send({ ...ref, action: next, planDigest: sub.planDigest });
                  }}
                >
                  {label(next)}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  className={button}
                  onClick={() => {
                    if (
                      window.confirm(
                        zh ? `取消对 ${sub.resource} 的订阅？` : `Cancel subscription for ${sub.resource}?`,
                      )
                    )
                      void send({ ...ref, action: 'cancel' });
                  }}
                >
                  {label('cancel')}
                </button>
              </div>
            </div>
          );
        })}
    </section>
  );
}

function MigrationOptions({
  sub,
  sources,
  zh,
  pending,
  send,
}: {
  sub: EventSubscriptionView['subscriptions'][number];
  sources: EventSubscriptionView['sources'];
  zh: boolean;
  pending: boolean;
  send: (body: object) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const choices = (sub.migrationAccounts ?? []).map(({ toolkit, definition }) => ({
    toolkit,
    accounts: sources.find((s) => s.source === definition)?.accounts ?? [],
  }));
  if (choices.some((c) => !c.accounts.length))
    return <p>{zh ? '请先连接原账号，再迁移订阅。' : 'Connect the original account to migrate.'}</p>;
  return (
    <div className="space-y-1">
      {choices
        .filter((c) => c.accounts.length > 1)
        .map(({ toolkit, accounts }) => (
          <Select
            key={toolkit}
            aria-label={toolkit}
            value={selected[toolkit] ?? ''}
            onChange={(e) => setSelected({ ...selected, [toolkit]: e.target.value })}
          >
            <SelectOption value="">
              {zh ? '选择账号' : 'Choose account'} · {toolkit}
            </SelectOption>
            {accounts.map((a) => (
              <SelectOption key={a.accountRef} value={a.accountRef}>
                {a.label}
              </SelectOption>
            ))}
          </Select>
        ))}
      <button
        type="button"
        className="text-xs text-accent hover:underline"
        disabled={
          pending ||
          choices.some((c) => c.accounts.length > 1 && !c.accounts.some((a) => a.accountRef === selected[c.toolkit]))
        }
        onClick={() => void send({ action: 'migrate', id: sub.id, revision: sub.revision, accounts: selected })}
      >
        {zh ? '改用已连接账号 · 预览' : 'Preview switch to connected accounts'}
      </button>
    </div>
  );
}

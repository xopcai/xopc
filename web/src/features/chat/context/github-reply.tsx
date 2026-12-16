import type { GitHubReply } from '@xopcai/gateway-contract';
import { useState } from 'react';

const button = 'text-xs text-fg-muted hover:text-fg disabled:opacity-50 underline underline-offset-2';

export function GitHubReplyCard({
  reply,
  zh,
  pending,
  send,
}: {
  reply: GitHubReply;
  zh: boolean;
  pending: boolean;
  send: (body: object) => Promise<void>;
}) {
  const [body, setBody] = useState(reply.body);
  const a = reply.approval;
  const command = (action: string, extra?: object) =>
    void send({ action, key: a?.key, digest: reply.digest, ...extra });
  const target = a ? `${a.account} → ${a.repository} #${a.number} · ${a.thread}` : '';
  const expires = a ? new Date(a.expiresAt).toLocaleString() : '';
  const confirmation = a ? [target, `${a.root} · ${a.version}`, a.head, expires, a.body].join('\n\n') : '';
  return (
    <section className="space-y-2 break-words rounded-lg border border-edge bg-surface p-2 text-xs text-fg">
      <strong>{zh ? 'GitHub 评审回复' : 'GitHub review reply'}</strong>
      {!a && (
        <>
          <textarea
            aria-label={zh ? '回复正文' : 'Reply body'}
            className="w-full rounded-md border border-edge bg-transparent p-2"
            value={body}
            rows={4}
            maxLength={4000}
            disabled={pending}
            onChange={(e) => setBody(e.target.value)}
          />
          <button
            type="button"
            className={button}
            disabled={pending || !body.trim()}
            onClick={() => void send({ action: 'prepareReply', batch: reply.batch, body })}
          >
            {zh ? '预览发送内容' : 'Preview reply'}
          </button>
        </>
      )}
      {a && (
        <>
          <p>{target}</p>
          <a
            className="text-accent underline"
            target="_blank"
            rel="noreferrer"
            href={`https://github.com/${a.repository}/pull/${a.number}#discussion_r${a.root}`}
          >
            {zh ? '查看原讨论' : 'Open discussion'} · {a.root}
          </a>
          <p className="break-all text-fg-muted">
            {a.version}
            <br />
            {a.head}
          </p>
          {reply.state === 'prepared' && (
            <blockquote className="max-h-24 overflow-y-auto whitespace-pre-wrap border-l-2 border-edge pl-2 text-fg-muted">
              {a.question}
            </blockquote>
          )}
          {reply.state === 'prepared' ? (
            <>
              <p className="whitespace-pre-wrap break-all">{a.body}</p>
              <p className="text-fg-muted">
                {zh ? '末尾标记用于核对回执。确认有效至 ' : 'The final marker verifies delivery. Confirm by '}
                {expires}
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  className="rounded-md bg-accent px-2 py-1 text-white disabled:opacity-50"
                  type="button"
                  disabled={pending || a.expiresAt <= Date.now()}
                  onClick={() => {
                    if (
                      window.confirm(
                        (zh ? '确认用以下账号回复这条 GitHub 讨论？' : 'Post this reply to GitHub?') +
                          '\n\n' +
                          confirmation,
                      )
                    )
                      command('sendReply');
                  }}
                >
                  {zh ? '确认发送到 GitHub' : 'Send to GitHub'}
                </button>
                <button type="button" className={button} disabled={pending} onClick={() => command('cancelReply')}>
                  {zh ? '取消确认' : 'Cancel approval'}
                </button>
              </div>
            </>
          ) : (
            <details>
              <summary>{zh ? '发送内容与凭据编号' : 'Reply and reference'}</summary>
              <p className="whitespace-pre-wrap break-all">{a.body}</p>
              <p className="break-all">{reply.digest}</p>
            </details>
          )}
          {reply.state === 'sending' && <p role="status">{zh ? '正在等待 GitHub 回执' : 'Awaiting GitHub receipt'}</p>}
          {reply.receipt && (
            <a className="block text-accent underline" target="_blank" rel="noreferrer" href={reply.receipt.url}>
              {reply.receipt.via === 'response' ? (zh ? '已发送' : 'Sent') : zh ? '已核对送达' : 'Verified delivery'} ·{' '}
              {reply.receipt.id}
            </a>
          )}
          {reply.state === 'unknown' && (
            <>
              <p role="status">
                {zh ? '待核对。可能已发送，系统不会自动重发。' : 'Delivery unknown. No automatic resend.'}
              </p>
              {reply.manualNote && <p>{reply.manualNote}</p>}
              <div className="flex flex-wrap gap-3">
                {reply.canCheck && (
                  <button className={button} type="button" disabled={pending} onClick={() => command('checkReply')}>
                    {zh ? '查找回执' : 'Check receipt'}
                  </button>
                )}
                <button
                  className={button}
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    const note = window.prompt(
                      zh
                        ? '记录人工核对结果。仅作备注，不会再次发送。'
                        : 'Record a manual check. This will not resend.',
                      reply.manualNote,
                    );
                    if (note?.trim()) command('noteReply', { note });
                  }}
                >
                  {zh ? '记录核对结果' : 'Record manual check'}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

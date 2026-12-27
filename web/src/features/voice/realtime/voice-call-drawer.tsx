import {
  Check,
  CheckSquare,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  LayoutList,
  Link2,
  Mic,
  ShieldAlert,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

import type {
  VoiceApprovalCard,
  VoiceArtifactItem,
  VoiceArtifactKind,
  VoiceSentAttachment,
  VoiceTranscriptEntry,
} from './use-realtime-voice';

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
}

function isSafeOpenUri(uri: string): boolean {
  try {
    const parsed = new URL(uri, window.location.origin);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'xopc:';
  } catch {
    return false;
  }
}

function artifactKindMeta(kind: VoiceArtifactKind, m: ChatMessages) {
  switch (kind) {
    case 'code':
      return { label: m.callArtifactKindCode, Icon: Code2 };
    case 'markdown':
      return { label: m.callArtifactKindMarkdown, Icon: FileText };
    case 'file':
      return { label: m.callArtifactKindFile, Icon: FileText };
    case 'table':
      return { label: m.callArtifactKindTable, Icon: Table2 };
    case 'task':
      return { label: m.callArtifactKindTask, Icon: CheckSquare };
    case 'link':
      return { label: m.callArtifactKindLink, Icon: Link2 };
    case 'summary':
      return { label: m.callArtifactKindSummary, Icon: FileText };
    case 'card':
    default:
      return { label: m.callArtifactKindCard, Icon: LayoutList };
  }
}

function riskBadgeStyle(riskLevel: VoiceApprovalCard['riskLevel']): string {
  if (riskLevel === 'high') return 'border-danger/30 bg-danger-soft text-danger-fg';
  if (riskLevel === 'medium') return 'border-warning/30 bg-warning-soft text-warning-fg';
  return 'border-success/30 bg-success-soft text-success-fg';
}

function riskLabel(riskLevel: VoiceApprovalCard['riskLevel'], m: ChatMessages): string {
  if (riskLevel === 'high') return m.callApprovalRiskHigh;
  if (riskLevel === 'medium') return m.callApprovalRiskMedium;
  return m.callApprovalRiskLow;
}

export interface VoiceApprovalCardViewProps {
  approval: VoiceApprovalCard;
  onDecision: (requestId: string, decision: 'approve' | 'reject', source?: 'tap' | 'voice') => void;
  m: ChatMessages;
}

export function VoiceApprovalCardView({ approval, onDecision, m }: VoiceApprovalCardViewProps) {
  const requiresButtonOnly = approval.riskLevel === 'high' || !approval.allowVoiceConfirm;

  return (
    <div
      data-voice-approval-card=""
      data-risk-level={approval.riskLevel}
      className="space-y-2.5 rounded-lg border border-edge bg-surface-panel p-3 text-left"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-fg">{approval.title}</p>
          <p className="mt-0.5 text-xs text-fg-muted">{approval.summary}</p>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium',
            riskBadgeStyle(approval.riskLevel),
          )}
        >
          {riskLabel(approval.riskLevel, m)}
        </span>
      </div>

      {approval.target || approval.impact ? (
        <dl className="space-y-1 rounded-md border border-edge-subtle bg-surface-grouped px-2.5 py-2 text-xs">
          {approval.target ? (
            <div className="flex gap-2">
              <dt className="shrink-0 text-fg-subtle">{m.clarifyTarget}</dt>
              <dd className="min-w-0 break-all font-mono text-fg">{approval.target}</dd>
            </div>
          ) : null}
          {approval.impact ? (
            <div className="flex gap-2">
              <dt className="shrink-0 text-fg-subtle">{m.clarifyImpact}</dt>
              <dd className="min-w-0 break-words text-fg-muted">{approval.impact}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      <div
        data-voice-approval-safety={requiresButtonOnly ? 'button-only' : 'voice-allowed'}
        className={cn(
          'flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs',
          requiresButtonOnly
            ? 'border-danger/25 bg-danger-soft text-danger-fg'
            : 'border-edge-subtle bg-surface-grouped text-fg-muted',
        )}
      >
        {requiresButtonOnly ? (
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Mic className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{requiresButtonOnly ? m.callApprovalHighRiskGuard : m.callApprovalVoiceConfirmHint}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          variant="primary"
          onClick={() => onDecision(approval.requestId, 'approve', 'tap')}
        >
          {m.callApprove}
        </Button>
        <Button
          variant="secondary"
          onClick={() => onDecision(approval.requestId, 'reject', 'tap')}
        >
          {m.callDeny}
        </Button>
      </div>
    </div>
  );
}

function VoiceArtifactCard({ artifact, m }: { artifact: VoiceArtifactItem; m: ChatMessages }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const { label, Icon } = artifactKindMeta(artifact.kind, m);

  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = () => {
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') return;
    void clipboard.writeText(artifact.preview).then(() => {
      setCopied(true);
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1_600);
    }).catch(() => {});
  };

  const canOpen = Boolean(artifact.openUri && isSafeOpenUri(artifact.openUri));

  return (
    <article
      data-voice-artifact-card=""
      data-artifact-kind={artifact.kind}
      className="space-y-2 rounded-lg border border-edge bg-surface-panel p-3 text-left"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-edge-subtle bg-surface-grouped text-fg-muted">
            <Icon className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-fg">{artifact.title}</p>
            <span className="text-[11px] text-fg-subtle">{label}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {artifact.preview ? (
            <Button
              variant="ghost"
              className="h-7 px-2 py-1 text-xs"
              onClick={handleCopy}
              aria-label={copied ? m.callDrawerCopied : m.callDrawerCopy}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            </Button>
          ) : null}
          {canOpen ? (
            <a
              href={artifact.openUri}
              target={artifact.openUri?.startsWith('xopc:') ? undefined : '_blank'}
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-accent-fg hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={m.callDrawerOpen}
            >
              <ExternalLink className="size-3.5" />
            </a>
          ) : null}
        </div>
      </div>

      {artifact.preview ? (
        artifact.kind === 'code' || artifact.kind === 'table' ? (
          <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-edge-subtle bg-surface-grouped p-2 font-mono text-[11px] leading-relaxed text-fg">
            <code>{artifact.preview}</code>
          </pre>
        ) : (
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-muted">
            {artifact.preview}
          </p>
        )
      ) : null}
    </article>
  );
}

export interface VoiceCallDrawerProps {
  open: boolean;
  onClose: () => void;
  pendingApproval: VoiceApprovalCard | null;
  onApproveAction: (requestId: string, decision: 'approve' | 'reject', source?: 'tap' | 'voice') => void;
  artifacts: VoiceArtifactItem[];
  transcriptHistory: VoiceTranscriptEntry[];
  sentAttachments: VoiceSentAttachment[];
  assistantName: string;
  m: ChatMessages;
  className?: string;
}

export function VoiceCallDrawer({
  open,
  onClose,
  pendingApproval,
  onApproveAction,
  artifacts,
  transcriptHistory,
  sentAttachments,
  assistantName,
  m,
  className,
}: VoiceCallDrawerProps) {
  if (!open) return null;

  const isEmpty =
    !pendingApproval &&
    artifacts.length === 0 &&
    sentAttachments.length === 0 &&
    transcriptHistory.length === 0;

  return (
    <section
      data-voice-call-drawer=""
      aria-label={m.callDrawerTitle}
      className={cn(
        'flex min-h-0 flex-col bg-surface-grouped text-fg',
        className,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge px-3.5 py-2.5">
        <h3 className="truncate text-xs font-semibold tracking-tight text-fg">
          {m.callDrawerTitle}
        </h3>
        <Button
          variant="ghost"
          className="h-7 w-7 p-0"
          onClick={onClose}
          aria-label={m.callDrawerClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3.5">
        {isEmpty ? (
          <p className="py-6 text-center text-xs leading-relaxed text-fg-subtle">
            {m.callDrawerEmpty}
          </p>
        ) : null}

        {pendingApproval ? (
          <div className="space-y-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
              {m.callDrawerApprovals}
            </p>
            <VoiceApprovalCardView
              approval={pendingApproval}
              onDecision={onApproveAction}
              m={m}
            />
          </div>
        ) : null}

        {artifacts.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                {m.callDrawerArtifacts}
              </p>
              <span className="text-[11px] tabular-nums text-fg-subtle">{artifacts.length}</span>
            </div>
            <div className="space-y-2">
              {artifacts.map((artifact) => (
                <VoiceArtifactCard key={artifact.artifactId} artifact={artifact} m={m} />
              ))}
            </div>
          </div>
        ) : null}

        {sentAttachments.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                {m.callDrawerAttachments}
              </p>
              <span className="text-[11px] tabular-nums text-fg-subtle">{sentAttachments.length}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {sentAttachments.map((item) => (
                <figure
                  key={item.attachmentId}
                  data-voice-sent-attachment=""
                  className="overflow-hidden rounded-lg border border-edge bg-surface-panel"
                >
                  {item.previewUrl.startsWith('data:image/') ? (
                    <img
                      src={item.previewUrl}
                      alt={item.caption ?? m.callSendImage}
                      className="h-20 w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-20 items-center justify-center bg-surface-inset text-fg-subtle">
                      <ImageIcon className="size-5" aria-hidden="true" />
                    </div>
                  )}
                  <figcaption className="truncate px-2 py-1 text-[11px] text-fg-muted">
                    {item.caption || item.mimeType}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        ) : null}

        {transcriptHistory.length > 0 ? (
          <div className="space-y-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
              {m.callDrawerTranscript}
            </p>
            <ol className="space-y-2" data-voice-transcript-list="">
              {transcriptHistory.map((entry) => (
                <li
                  key={entry.id}
                  data-transcript-role={entry.role}
                  className={cn(
                    'rounded-lg border px-2.5 py-2 text-xs leading-relaxed',
                    entry.role === 'user'
                      ? 'border-edge-subtle bg-surface-panel text-fg'
                      : 'border-edge bg-surface-overlay text-fg',
                  )}
                >
                  <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
                    <span className="font-medium">
                      {entry.role === 'user' ? m.callYou : assistantName}
                    </span>
                    <time className="tabular-nums">{formatClock(entry.timestamp)}</time>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-fg">{entry.text}</p>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>
    </section>
  );
}

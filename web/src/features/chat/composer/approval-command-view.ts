import type { ApprovalCommand, ApprovalCommandActionKind, ClarificationPresentation } from '@xopcai/gateway-contract';

import type { ChatMessages } from '@/i18n/messages';

export type ApprovalTagTone = 'read' | 'warning' | 'danger' | 'neutral';

export type ApprovalTag = {
  label: string;
  tone: ApprovalTagTone;
};

export type ApprovalCommandViewModel = {
  title: string;
  subtitle: string;
  intent: string;
  tags: ApprovalTag[];
  locationsSummary?: string;
  actionKind: ApprovalCommandActionKind;
  isDelete: boolean;
  isHighRisk: boolean;
  auditRationale?: string;
};

const BOILERPLATE_RATIONALES = new Set([
  'Unclassified shell command.',
  'Command working directory is outside the workspace.',
  'Command may access the internet or external services.',
  'Approval required before running this action.',
  'Tool policy requires confirmation.',
]);

const WELL_KNOWN_DIR_LABELS: Record<string, { zh: string; en: string }> = {
  desktop: { zh: '桌面', en: 'Desktop' },
  downloads: { zh: '下载', en: 'Downloads' },
  documents: { zh: '文档', en: 'Documents' },
  pictures: { zh: '图片', en: 'Pictures' },
  movies: { zh: '影片', en: 'Movies' },
  videos: { zh: '视频', en: 'Videos' },
  music: { zh: '音乐', en: 'Music' },
};

function shortenPathLabel(raw: string, zh: boolean): { label: string; isPublic: boolean } {
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  const isPublic = /\/users\/public(?:\/|$)/i.test(normalized);
  const parts = normalized.split('/').filter(Boolean);
  const leaf = parts.at(-1) ?? raw;
  const known = WELL_KNOWN_DIR_LABELS[leaf.toLowerCase()];
  if (known) {
    return { label: zh ? known.zh : known.en, isPublic };
  }
  if (parts.length >= 2) {
    const parent = parts.at(-2)!;
    const parentKnown = WELL_KNOWN_DIR_LABELS[parent.toLowerCase()];
    if (parentKnown) {
      return { label: `${zh ? parentKnown.zh : parentKnown.en} / ${leaf}`, isPublic };
    }
    return { label: `${parent}/${leaf}`, isPublic };
  }
  return { label: leaf, isPublic };
}

export function formatFriendlyLocations(paths: readonly string[] | undefined, zh: boolean): string | undefined {
  if (!paths?.length) return undefined;
  const labels: string[] = [];
  let hasPublic = false;
  for (const raw of paths) {
    const { label, isPublic } = shortenPathLabel(raw, zh);
    if (isPublic) hasPublic = true;
    if (!labels.includes(label)) labels.push(label);
  }
  if (!labels.length) return undefined;
  const sep = zh ? '、' : ', ';
  const shown = labels.slice(0, 4).join(sep);
  const extra = labels.length > 4
    ? (zh ? ` 等 ${labels.length} 处` : ` (+${labels.length - 4} more)`)
    : '';
  const publicNote = hasPublic
    ? (zh ? '（含公共目录）' : ' (incl. Public)')
    : '';
  return `${shown}${extra}${publicNote}`;
}

export function inferActionKind(command: ApprovalCommand): ApprovalCommandActionKind {
  if (command.actionKind) return command.actionKind;
  if (command.removalTargets !== undefined) return 'delete';
  if (command.mayAccessNetwork) return 'network';
  return 'exec';
}

export function buildApprovalCommandViewModel(params: {
  command: ApprovalCommand;
  approval: NonNullable<ClarificationPresentation['approval']>;
  labels: Pick<
    ChatMessages,
    | 'clarifyApprovalTitle'
    | 'clarifyRunCommand'
    | 'clarifyReadFiles'
    | 'clarifyReadOutsideFiles'
    | 'clarifyWriteFiles'
    | 'clarifyWriteOutsideFiles'
    | 'clarifyNetworkCommand'
    | 'clarifyRemoveFiles'
    | 'clarifyRemoveImpact'
    | 'clarifyTagReadOnly'
    | 'clarifyTagWrites'
    | 'clarifyTagDeletes'
    | 'clarifyTagOutsideWorkspace'
    | 'clarifyTagNetwork'
    | 'clarifyTagOffline'
  >;
  zh: boolean;
}): ApprovalCommandViewModel {
  const { command, approval, labels, zh } = params;
  const actionKind = inferActionKind(command);
  const isDelete = actionKind === 'delete' || command.removalTargets !== undefined;
  const isHighRisk = isDelete || approval.riskTier === 'tier3';
  const outside = Boolean(command.outsideWorkspace);
  const network = Boolean(command.mayAccessNetwork);

  const title = isDelete
    ? labels.clarifyRemoveFiles
    : actionKind === 'read'
      ? (outside ? labels.clarifyReadOutsideFiles : labels.clarifyReadFiles)
      : actionKind === 'write'
        ? (outside ? labels.clarifyWriteOutsideFiles : labels.clarifyWriteFiles)
        : actionKind === 'network'
          ? labels.clarifyNetworkCommand
          : labels.clarifyRunCommand;

  const subtitle = isHighRisk
    ? (zh ? '高危不可逆操作 · 请核对下方目标与原始命令' : 'High-risk action · Verify targets and raw command')
    : outside
      ? (zh ? '确认操作 · 需要访问工作区以外的目录' : 'Confirm action · Accesses locations outside workspace')
      : labels.clarifyApprovalTitle;

  const rawLocations = command.accessedPaths?.length
    ? command.accessedPaths
    : (outside && command.workingDirectory ? [command.workingDirectory] : undefined);
  const locationsSummary = formatFriendlyLocations(rawLocations, zh);

  const customRationale = approval.rationale?.trim() && !BOILERPLATE_RATIONALES.has(approval.rationale.trim())
    ? approval.rationale.trim()
    : undefined;

  const intent = command.summary?.trim()
    || customRationale
    || synthesizeIntent({ actionKind, isDelete, outside, network, locationsSummary, zh });

  const tags: ApprovalTag[] = [];
  if (isDelete) {
    tags.push({ label: labels.clarifyTagDeletes, tone: 'danger' });
  } else if (actionKind === 'read') {
    tags.push({ label: labels.clarifyTagReadOnly, tone: 'read' });
  } else if (actionKind === 'write') {
    tags.push({ label: labels.clarifyTagWrites, tone: 'warning' });
  }

  if (outside) {
    tags.push({ label: labels.clarifyTagOutsideWorkspace, tone: 'warning' });
  }
  if (network) {
    tags.push({ label: labels.clarifyTagNetwork, tone: 'warning' });
  } else if (actionKind === 'read') {
    tags.push({ label: labels.clarifyTagOffline, tone: 'neutral' });
  }

  return {
    title,
    subtitle,
    intent,
    tags,
    locationsSummary,
    actionKind,
    isDelete,
    isHighRisk,
    auditRationale: approval.rationale?.trim() || undefined,
  };
}

function synthesizeIntent(params: {
  actionKind: ApprovalCommandActionKind;
  isDelete: boolean;
  outside: boolean;
  network: boolean;
  locationsSummary?: string;
  zh: boolean;
}): string {
  const { actionKind, isDelete, outside, network, locationsSummary, zh } = params;
  if (isDelete) {
    if (locationsSummary) {
      return zh
        ? `将直接删除「${locationsSummary}」中的目标文件，删除后可能无法恢复。`
        : `Deletes files in ${locationsSummary} directly. Recovery may be impossible.`;
    }
    return zh
      ? '将直接删除目标文件或目录，删除后可能无法恢复。'
      : 'Deletes target files or directories directly. Recovery may be impossible.';
  }
  if (actionKind === 'read') {
    if (locationsSummary) {
      return zh
        ? `将在「${locationsSummary}」中仅读取文件信息，不会修改或删除原文件。`
        : `Reads file information from ${locationsSummary} without modifying or deleting files.`;
    }
    return zh
      ? '仅读取本地文件或目录信息，不会修改原文件。'
      : 'Reads local file or directory information without modifying files.';
  }
  if (actionKind === 'write') {
    if (locationsSummary) {
      return zh
        ? `将修改或写入「${locationsSummary}」中的本地文件。`
        : `Creates or modifies local files in ${locationsSummary}.`;
    }
    return zh
      ? '将创建或修改本地文件，请确认目标范围无误。'
      : 'Creates or modifies local files. Confirm the scope before continuing.';
  }
  if (actionKind === 'network' || network) {
    return zh
      ? '将执行可能连接网络或外部服务的本地命令，请确认后继续。'
      : 'Runs a local command that may connect to the internet or external services.';
  }
  if (outside && locationsSummary) {
    return zh
      ? `将在工作区以外的「${locationsSummary}」执行本地命令，请确认后继续。`
      : `Runs a local command touching ${locationsSummary} outside the workspace.`;
  }
  return zh
    ? '将在本机执行一条终端命令，可展开下方技术详情查看完整内容。'
    : 'Runs a local terminal command. Expand technical details below to inspect it.';
}

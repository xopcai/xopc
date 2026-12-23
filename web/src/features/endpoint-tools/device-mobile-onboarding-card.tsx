import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, Download, ExternalLink, Folder, Image, MessageSquare, QrCode, Smartphone, type LucideIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { encodeMobilePairQr } from '@/features/remote-access/mobile-pair-qr';
import { openExternalHttpLink } from '@/lib/app-link';
import { cn } from '@/lib/cn';
import { useAsyncResource } from '@/lib/use-async-resource';

type LocalizedText = readonly [zh: string, en: string];

const MOBILE_SCENARIOS: ReadonlyArray<readonly [LucideIcon, LocalizedText, LocalizedText]> = [
  [
    MessageSquare,
    ['随时继续对话', 'Continue chats anywhere'],
    ['离开电脑也能查看进度并无缝续聊', 'Track progress and pick up chats away from your desk'],
  ],
  [
    Image,
    ['解读相册照片', 'Analyze photos'],
    ['选图或现场拍照，直接带入对话分析', 'Bring photos from your library or camera straight into chat'],
  ],
  [
    Folder,
    ['读取手机文件', 'Read phone files'],
    ['选择手机文档，快速阅读与总结', 'Select documents on your phone to read and summarize'],
  ],
  [
    CalendarDays,
    ['查看与管理日程', 'Check & manage calendar'],
    ['查看今日行程，或把计划写入日历', 'Check today’s schedule or save plans to your calendar'],
  ],
];

const ONBOARDING_STEPS: ReadonlyArray<LocalizedText> = [
  ['打开 xopc 手机端', 'Open xopc mobile'],
  ['扫码安全配对', 'Scan to pair'],
  ['开始跨端协作', 'Collaborate anywhere'],
];

function DownloadMobileAppPopover({ zh, compact = false }: { zh: boolean; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const downloadUrl = zh ? 'https://xopc.ai/zh#download' : 'https://xopc.ai/en#download';
  const qr = useAsyncResource(() => encodeMobilePairQr(downloadUrl), [downloadUrl], {
    enabled: open,
    initial: null as string | null,
    errorData: null,
  });

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant={compact ? 'ghost' : 'secondary'}
          className={cn(compact && 'h-9 px-2.5 text-xs text-fg-muted hover:text-fg')}
        >
          <Download className="size-3.5" aria-hidden />
          {zh ? '获取手机端' : 'Get mobile app'}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          aria-label={zh ? '下载 xopc 手机端' : 'Download xopc mobile app'}
          className="z-50 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-edge bg-surface-overlay p-5 shadow-popover"
        >
          <p className="text-sm font-semibold text-fg">
            {zh ? '扫码下载 xopc 手机端' : 'Scan to get xopc mobile'}
          </p>
          <p className="mt-1 text-xs leading-5 text-fg-muted">
            {zh
              ? '支持 iOS、Android 与 HarmonyOS。安装后点击「扫码连接手机」即可配对。'
              : 'Available for iOS, Android, and HarmonyOS. Once installed, scan the pairing QR code to connect.'}
          </p>
          <div className="my-4 flex justify-center">
            <div className="rounded-2xl border border-edge-subtle bg-white p-2.5 shadow-surface">
              {qr.data ? (
                <img
                  src={qr.data}
                  alt={zh ? 'xopc 手机端下载二维码' : 'xopc mobile app download QR code'}
                  width={168}
                  height={168}
                  className="size-[168px] rounded-lg bg-white"
                />
              ) : qr.error ? (
                <div className="grid size-[168px] place-items-center p-3 text-center text-xs text-warning-fg">
                  {zh ? '二维码生成失败，请点击下方链接打开下载页。' : 'Could not render QR code. Use the download link below.'}
                </div>
              ) : (
                <Skeleton className="size-[168px] rounded-lg" />
              )}
            </div>
          </div>
          <Button
            variant="secondary"
            className="w-full text-xs"
            onClick={() => void openExternalHttpLink(downloadUrl)}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            {zh ? '在浏览器中打开下载页' : 'Open download page'}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DeviceMobileOnboardingCard({
  zh,
  standalone = false,
  onConnectPhone,
  onConnectOther,
}: {
  zh: boolean;
  standalone?: boolean;
  onConnectPhone: () => void;
  onConnectOther?: () => void;
}) {
  const locale = zh ? 0 : 1;

  if (standalone) {
    return (
      <section
        aria-label={zh ? '连接你的第一台设备' : 'Connect your first device'}
        className="mx-auto mt-4 max-w-4xl space-y-5 lg:mt-6"
      >
        <div className="rounded-2xl bg-surface-panel p-6 sm:p-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-4">
              <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent-fg">
                <Smartphone className="size-6" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold tracking-tight text-fg">
                  {zh ? '连接手机，把 xopc 带在身边' : 'Connect your phone to take xopc anywhere'}
                </h2>
                <p className="mt-1.5 max-w-xl text-sm leading-6 text-fg-muted">
                  {zh
                    ? '通过安全扫码将手机与工作站配对。外出时也能继续对话、查看任务进度，并在对话中安全调用相册、文件与日程。'
                    : 'Pair your phone securely with a QR code to continue chats on the go and use your photos, files, and calendar safely in conversations.'}
                </p>
              </div>
            </div>
          </div>

          <ol className="mt-6 grid gap-2.5 sm:grid-cols-3">
            {ONBOARDING_STEPS.map((step, index) => (
              <li
                key={step[1]}
                className="flex items-center gap-2.5 rounded-xl bg-surface-grouped px-3.5 py-2.5 text-xs font-medium text-fg"
              >
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-panel text-[11px] font-semibold text-fg-muted ring-1 ring-edge">
                  {index + 1}
                </span>
                <span className="truncate">{step[locale]}</span>
              </li>
            ))}
          </ol>

          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Button variant="primary" onClick={onConnectPhone}>
              <QrCode className="size-4" aria-hidden />
              {zh ? '扫码连接手机' : 'Scan to connect phone'}
            </Button>
            <DownloadMobileAppPopover zh={zh} />
            {onConnectOther ? (
              <Button variant="ghost" onClick={onConnectOther}>
                {zh ? '连接浏览器或其他设备' : 'Connect browser or other device'}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {MOBILE_SCENARIOS.map(([Icon, title, description]) => (
            <div key={title[1]} className="flex items-start gap-3 rounded-2xl bg-surface-panel p-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-grouped text-fg-muted">
                <Icon className="size-[1.125rem]" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-fg">{title[locale]}</h3>
                <p className="mt-1 text-xs leading-5 text-fg-muted">{description[locale]}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label={zh ? '连接手机引导' : 'Connect your phone'}
      className="overflow-hidden rounded-2xl bg-surface-panel"
    >
      <div className="p-5">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-fg">
            <Smartphone className="size-5" strokeWidth={1.75} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-fg">
                {zh ? '连接手机，随身协作' : 'Connect your phone'}
              </h3>
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
                {zh ? '推荐' : 'Recommended'}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 text-fg-muted">
              {zh
                ? '扫码绑定 xopc 手机端，离开电脑也能无缝续聊，并在对话中调用手机内容。'
                : 'Scan a QR code with xopc mobile to keep chatting away from your desk and use phone capabilities.'}
            </p>
          </div>
        </div>

        <ol className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface-grouped px-3 py-2.5 text-xs text-fg-muted">
          {ONBOARDING_STEPS.map((step, index) => (
            <li key={step[1]} className="flex items-center gap-1.5">
              <span className="grid size-4 shrink-0 place-items-center rounded-full bg-surface-panel text-[10px] font-semibold text-fg-subtle ring-1 ring-edge">
                {index + 1}
              </span>
              <span className="text-fg">{step[locale]}</span>
            </li>
          ))}
        </ol>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {MOBILE_SCENARIOS.map(([Icon, title, description]) => (
            <div
              key={title[1]}
              className="flex items-start gap-2.5 rounded-xl bg-surface-grouped/70 px-3 py-2.5"
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
              <div className="min-w-0">
                <p className="text-xs font-medium text-fg">{title[locale]}</p>
                <p className="mt-0.5 text-[11px] leading-4 text-fg-muted">{description[locale]}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            variant="tonal"
            className="h-9 bg-accent-soft px-3.5 text-xs font-medium text-accent-fg hover:bg-accent/15"
            onClick={onConnectPhone}
          >
            <QrCode className="size-3.5" aria-hidden />
            {zh ? '扫码连接手机' : 'Scan to connect phone'}
          </Button>
          <DownloadMobileAppPopover zh={zh} compact />
        </div>
      </div>
    </section>
  );
}

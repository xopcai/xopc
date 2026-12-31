import { cn } from '@/lib/cn';

const connectorSkeletonBar =
  'animate-pulse motion-reduce:animate-none rounded-md bg-surface-hover dark:bg-surface-active/50';

export function ConnectorCardSkeleton() {
  return (
    <div
      className="flex min-h-[8.25rem] flex-col rounded-xl bg-surface-panel p-4"
      aria-hidden
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div
            className={cn('size-10 shrink-0 rounded-xl', connectorSkeletonBar)}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className={cn('h-4 w-28', connectorSkeletonBar)} />
            <div className={cn('h-3 w-16', connectorSkeletonBar)} />
          </div>
        </div>
        <div
          className={cn('h-7 w-14 shrink-0 rounded-full', connectorSkeletonBar)}
        />
      </div>
      <div className="mt-3 flex flex-col gap-1.5">
        <div className={cn('h-3.5 w-full', connectorSkeletonBar)} />
        <div className={cn('h-3.5 w-[78%]', connectorSkeletonBar)} />
      </div>
    </div>
  );
}

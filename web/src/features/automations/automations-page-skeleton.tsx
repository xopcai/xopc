import { Skeleton } from '@/components/ui/skeleton';

export function AutomationsPageSkeleton() {
  return (
    <div className="@container/automations-skeleton flex min-h-0 flex-1 flex-col gap-4" aria-hidden="true">
      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-edge-subtle bg-edge-subtle @[52rem]/automations-skeleton:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="flex min-h-12 items-center gap-2.5 bg-surface-panel px-3 py-2.5">
            <Skeleton className="size-4 rounded-full" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="ml-auto h-4 w-10" />
          </div>
        ))}
      </section>
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 @[42rem]/automations-skeleton:grid-cols-[15rem_minmax(0,1fr)] @[42rem]/automations-skeleton:grid-rows-1 @[56rem]/automations-skeleton:grid-cols-[17rem_minmax(0,1fr)]">
        <section className="rounded-xl bg-surface-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3 w-56 max-w-full" />
            </div>
            <Skeleton className="h-7 w-20 rounded-full" />
          </div>
          <div className="mt-4 grid gap-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="rounded-lg p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Skeleton className="size-4 rounded-full" />
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-5 w-20 rounded-full" />
                    </div>
                    <Skeleton className="mt-3 h-4 w-full" />
                    <Skeleton className="mt-2 h-4 w-3/5" />
                  </div>
                  <Skeleton className="h-8 w-24 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        </section>
        <section className="hidden rounded-xl border border-edge-subtle p-4 xl:block">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-4 h-24 rounded-lg" />
          <div className="mt-4 grid gap-2">
            <Skeleton className="h-12 rounded-lg" />
            <Skeleton className="h-12 rounded-lg" />
            <Skeleton className="h-12 rounded-lg" />
          </div>
        </section>
      </div>
    </div>
  );
}

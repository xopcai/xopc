import { Skeleton } from '@/components/ui/skeleton';

export function SecondaryRouteFallback({ className = '' }: { className?: string }) {
  return (
    <div className={`flex min-h-0 flex-1 flex-col ${className}`} aria-busy>
      <div className="flex w-full flex-col gap-5 px-3 py-6 sm:px-5 xl:px-6">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton className="h-9 w-24 shrink-0 rounded-lg" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-lg" />
          ))}
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-36 rounded-lg" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function SettingsRouteFallback() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy>
      <div className="w-full flex-1 px-3 py-8 sm:px-5 xl:px-6">
        <Skeleton className="h-8 w-48 max-w-full" />
        <Skeleton className="mt-6 h-36 rounded-xl" />
        <Skeleton className="mt-4 h-24 rounded-xl" />
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-20 rounded-xl" />
        </div>
      </div>
    </div>
  );
}

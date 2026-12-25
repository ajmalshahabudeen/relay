import { Skeleton } from "@workspace/ui/components/skeleton";

export function AuthPageSkeleton() {
  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-6">
      <div className="mx-auto flex min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] flex-col justify-between rounded-[2rem] bg-[#070709] px-5 py-5 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-8 sm:py-6 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-12 lg:py-8">
        <div className="flex items-center justify-between">
          <Skeleton className="h-10 w-36 rounded-full bg-white/6" />
          <Skeleton className="h-8 w-24 rounded-full bg-white/6" />
        </div>
        <div className="my-8 flex flex-1 items-center justify-center">
          <div className="relay-glass flex w-full max-w-[440px] flex-col gap-5 rounded-[2rem] p-6 ring-1 ring-white/12 sm:p-8">
            <Skeleton className="h-6 w-28 rounded-full bg-white/8" />
            <Skeleton className="h-8 w-56 rounded-xl bg-white/8" />
            <Skeleton className="h-4 w-full rounded-lg bg-white/6" />
            <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
            <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
            <Skeleton className="h-11 w-full rounded-full bg-primary/25" />
          </div>
        </div>
        <div className="border-t border-white/10 pt-4">
          <Skeleton className="h-3 w-48 rounded bg-white/6" />
        </div>
      </div>
    </div>
  );
}

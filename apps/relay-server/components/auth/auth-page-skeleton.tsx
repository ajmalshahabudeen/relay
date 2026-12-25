import { Skeleton } from "@workspace/ui/components/skeleton";
import { cn } from "@workspace/ui/lib/utils";

export function AuthPageSkeleton({ wide = false }: { wide?: boolean }) {
  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-6">
      <div className="mx-auto flex min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] flex-col justify-between rounded-[2rem] bg-[#070709] px-5 py-5 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-8 sm:py-6 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-12 lg:py-8">
        <div className="flex items-center justify-between">
          <Skeleton className="h-10 w-28 rounded-full bg-white/6" />
          <Skeleton className="h-8 w-16 rounded-full bg-white/6" />
        </div>
        <div className="my-8 flex flex-1 items-center justify-center">
          <div
            className={cn(
              "relay-glass w-full rounded-[2rem] ring-1 ring-white/12",
              wide
                ? "flex max-w-[440px] flex-col gap-5 p-6 sm:p-8 lg:grid lg:max-w-[880px] lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] lg:gap-0 lg:p-0"
                : "flex max-w-[420px] flex-col gap-5 p-6 sm:p-8"
            )}
          >
            {wide ? (
              <>
                <div className="flex flex-col gap-4 lg:border-e lg:border-white/10 lg:p-9">
                  <Skeleton className="h-8 w-52 rounded-xl bg-white/8" />
                  <Skeleton className="h-4 w-full rounded-lg bg-white/6" />
                  <Skeleton className="mt-4 hidden h-28 w-full rounded-2xl bg-white/4 lg:block" />
                </div>
                <div className="flex flex-col gap-4 lg:p-9">
                  <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                  <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                  <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                  <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                  <Skeleton className="h-11 w-full rounded-full bg-primary/20" />
                </div>
              </>
            ) : (
              <>
                <Skeleton className="h-8 w-44 rounded-xl bg-white/8" />
                <Skeleton className="h-4 w-full rounded-lg bg-white/6" />
                <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                <Skeleton className="h-11 w-full rounded-2xl bg-white/6" />
                <Skeleton className="h-11 w-full rounded-full bg-primary/20" />
              </>
            )}
          </div>
        </div>
        <div aria-hidden="true" className="h-4 shrink-0" />
      </div>
    </div>
  );
}

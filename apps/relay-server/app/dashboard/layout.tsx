import { Suspense, type ReactNode } from "react";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireAdminSession } from "@/lib/auth-session";

function DashboardLayoutSkeleton() {
  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-5">
      <div className="mx-auto grid min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] gap-3 sm:min-h-[calc(100svh-2rem)] sm:gap-4 md:min-h-[calc(100svh-2.5rem)] lg:grid-cols-[248px_minmax(0,1fr)]">
        <div className="hidden rounded-[2rem] bg-[#070709] p-4 ring-1 ring-white/10 lg:flex lg:flex-col lg:gap-6">
          <Skeleton className="h-10 w-40 rounded-2xl bg-white/8" />
          <Skeleton className="h-10 w-full rounded-2xl bg-primary/20" />
          <Skeleton className="h-10 w-full rounded-2xl bg-white/6" />
          <Skeleton className="h-10 w-full rounded-2xl bg-white/6" />
        </div>
        <div className="flex flex-col gap-6 rounded-[2rem] bg-[#070709] p-6 ring-1 ring-white/10 sm:rounded-[2.5rem]">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <Skeleton className="h-6 w-48 rounded-full bg-white/8" />
            <Skeleton className="h-9 w-28 rounded-full bg-white/8" />
          </div>
          <Skeleton className="h-12 w-72 rounded-2xl bg-white/8" />
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-32 rounded-[2rem] bg-white/6" />
            <Skeleton className="h-32 rounded-[2rem] bg-white/6" />
            <Skeleton className="h-32 rounded-[2rem] bg-white/6" />
          </div>
        </div>
      </div>
    </div>
  );
}

async function DashboardAuthGate({ children }: { children: ReactNode }) {
  const session = await requireAdminSession();
  return <DashboardShell user={session.user}>{children}</DashboardShell>;
}

export default function DashboardLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <Suspense fallback={<DashboardLayoutSkeleton />}>
      <DashboardAuthGate>{children}</DashboardAuthGate>
    </Suspense>
  );
}

import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ArrowUpRightIcon,
  HeartbeatIcon,
  PulseIcon,
} from "@phosphor-icons/react/dist/ssr";
import { Separator } from "@workspace/ui/components/separator";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { requireAdminSession } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Relay Server overview.",
};

async function DashboardOverview() {
  const session = await requireAdminSession();

  const expiryLabel = new Date(session.expiresAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <div className="flex flex-col gap-2">
        <h1 className="text-balance text-3xl font-extrabold tracking-[-0.04em] text-foreground sm:text-4xl">
          Welcome, {session.user.name}
        </h1>
        <p className="text-sm text-muted-foreground sm:text-base">
          Your account details and server status checks.
        </p>
      </div>

      <section aria-label="Account" className="flex flex-col gap-4">
        <h2 className="text-sm font-semibold text-foreground">Account</h2>
        <Separator className="bg-white/10" />
        <dl className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Email</dt>
            <dd className="truncate text-sm font-medium text-foreground">
              {session.user.email}
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Role</dt>
            <dd className="text-sm font-medium capitalize text-foreground">
              {session.user.role}
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Two-factor</dt>
            <dd className="text-sm font-medium text-foreground">
              {session.user.twoFactorEnabled ? "Enabled" : "Off"}
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">Session expires</dt>
            <dd className="text-sm font-medium text-foreground">
              {expiryLabel}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-label="Server status" className="flex flex-col gap-4">
        <h2 className="text-sm font-semibold text-foreground">Status checks</h2>
        <Separator className="bg-white/10" />
        <div className="grid gap-4 sm:grid-cols-2">
          <a
            href="/api/health"
            target="_blank"
            rel="noreferrer"
            className="group flex items-center justify-between gap-4 rounded-3xl border border-white/10 bg-white/[0.02] p-5 transition-colors outline-none hover:border-primary/40 hover:bg-white/[0.05] focus-visible:ring-2 focus-visible:ring-primary"
          >
            <div className="flex items-center gap-3.5">
              <HeartbeatIcon weight="bold" className="size-5 text-primary" />
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-foreground">
                  Health
                </span>
                <span className="text-xs text-muted-foreground">
                  Check if the server is responding
                </span>
              </div>
            </div>
            <ArrowUpRightIcon
              weight="bold"
              className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary"
            />
          </a>

          <a
            href="/api/ready"
            target="_blank"
            rel="noreferrer"
            className="group flex items-center justify-between gap-4 rounded-3xl border border-white/10 bg-white/[0.02] p-5 transition-colors outline-none hover:border-primary/40 hover:bg-white/[0.05] focus-visible:ring-2 focus-visible:ring-primary"
          >
            <div className="flex items-center gap-3.5">
              <PulseIcon weight="bold" className="size-5 text-primary" />
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-foreground">
                  Readiness
                </span>
                <span className="text-xs text-muted-foreground">
                  Verify database and backend services
                </span>
              </div>
            </div>
            <ArrowUpRightIcon
              weight="bold"
              className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary"
            />
          </a>
        </div>
      </section>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex max-w-4xl flex-col gap-8">
          <Skeleton className="h-10 w-64 rounded-2xl bg-white/8" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-16 rounded-2xl bg-white/6" />
            <Skeleton className="h-16 rounded-2xl bg-white/6" />
            <Skeleton className="h-16 rounded-2xl bg-white/6" />
            <Skeleton className="h-16 rounded-2xl bg-white/6" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-24 rounded-3xl bg-white/6" />
            <Skeleton className="h-24 rounded-3xl bg-white/6" />
          </div>
        </div>
      }
    >
      <DashboardOverview />
    </Suspense>
  );
}

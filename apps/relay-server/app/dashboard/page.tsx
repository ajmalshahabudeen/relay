import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ArrowUpRightIcon,
  CheckCircleIcon,
  HeartbeatIcon,
  LockKeyIcon,
  PulseIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react/dist/ssr";
import { Badge } from "@workspace/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { requireAdminSession } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Relay Server administrator overview.",
};

async function DashboardOverview() {
  const session = await requireAdminSession();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className="border-primary/35 bg-primary/10 text-primary"
          >
            <ShieldCheckIcon weight="fill" className="size-3.5" />
            Authenticated Admin
          </Badge>
          <Badge
            variant="outline"
            className="border-white/12 bg-white/4 text-muted-foreground"
          >
            <LockKeyIcon weight="bold" className="size-3" />
            Protected by proxy + session DAL
          </Badge>
        </div>

        <h1 className="text-balance text-3xl font-extrabold tracking-[-0.04em] text-foreground sm:text-4xl">
          Welcome, {session.user.name}.
        </h1>
        <p className="max-w-2xl text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
          This route is verified on every request against PostgreSQL. Non-admin
          accounts, pending registrations, and banned users are blocked from
          entering.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="relay-glass-subtle rounded-4xl border border-white/10 bg-transparent shadow-none ring-0">
          <CardHeader>
            <CardDescription className="font-mono text-[11px] uppercase tracking-[0.14em]">
              Operator
            </CardDescription>
            <CardTitle className="text-lg font-bold text-foreground">
              {session.user.name}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs text-muted-foreground">
            <span className="truncate font-mono text-foreground">
              {session.user.email}
            </span>
            <span className="inline-flex items-center gap-1.5 text-primary">
              <CheckCircleIcon weight="fill" className="size-3.5" />
              Role: {session.user.role}
            </span>
          </CardContent>
        </Card>

        <Card className="relay-glass-subtle rounded-4xl border border-white/10 bg-transparent shadow-none ring-0">
          <CardHeader>
            <CardDescription className="font-mono text-[11px] uppercase tracking-[0.14em]">
              Account security
            </CardDescription>
            <CardTitle className="text-lg font-bold text-foreground">
              {session.user.twoFactorEnabled ? "2FA enabled" : "Password active"}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs text-muted-foreground">
            <span>
              Email verification:{" "}
              <strong className="text-foreground">
                {session.user.emailVerified ? "Verified" : "Unverified"}
              </strong>
            </span>
            <span>
              Session expires:{" "}
              <strong className="font-mono text-foreground">
                {new Date(session.expiresAt).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </strong>
            </span>
          </CardContent>
        </Card>

        <Card className="relay-glass-subtle rounded-4xl border border-white/10 bg-transparent shadow-none ring-0">
          <CardHeader>
            <CardDescription className="font-mono text-[11px] uppercase tracking-[0.14em]">
              Access policy
            </CardDescription>
            <CardTitle className="text-lg font-bold text-foreground">
              Admin-only gate
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground">
            <span>
              First-time email registration claims the single admin account via
              PostgreSQL advisory lock.
            </span>
            <span>Web OAuth and subsequent sign-ups remain locked pending approval.</span>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <a
          href="/api/health"
          target="_blank"
          rel="noreferrer"
          className="group relay-glass-subtle flex items-center justify-between gap-4 rounded-4xl border border-white/10 p-6 transition-colors outline-none hover:border-primary/40 hover:bg-white/6 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <div className="flex items-center gap-4">
            <span className="flex size-11 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <HeartbeatIcon weight="fill" className="size-5" />
            </span>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-bold text-foreground">
                Liveness endpoint
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                GET /api/health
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
          className="group relay-glass-subtle flex items-center justify-between gap-4 rounded-4xl border border-white/10 p-6 transition-colors outline-none hover:border-primary/40 hover:bg-white/6 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <div className="flex items-center gap-4">
            <span className="flex size-11 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <PulseIcon weight="fill" className="size-5" />
            </span>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-bold text-foreground">
                Readiness endpoint
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                GET /api/ready
              </span>
            </div>
          </div>
          <ArrowUpRightIcon
            weight="bold"
            className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary"
          />
        </a>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-6">
          <Skeleton className="h-10 w-64 rounded-2xl bg-white/8" />
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-32 rounded-4xl bg-white/6" />
            <Skeleton className="h-32 rounded-4xl bg-white/6" />
            <Skeleton className="h-32 rounded-4xl bg-white/6" />
          </div>
        </div>
      }
    >
      <DashboardOverview />
    </Suspense>
  );
}

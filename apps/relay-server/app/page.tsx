import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRightIcon,
  LockKeyIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react/dist/ssr";
import { Badge } from "@workspace/ui/components/badge";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { getAdminSession, getRegistrationStatus } from "@/lib/auth-session";

const primaryLinkClass =
  "inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-4xl bg-primary px-6 text-sm font-bold whitespace-nowrap text-primary-foreground transition-all outline-none select-none hover:bg-primary/85 focus-visible:ring-3 focus-visible:ring-ring/40 [&_svg]:size-4";

const outlineLinkClass =
  "inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-4xl border border-white/14 bg-white/4 px-6 text-sm font-semibold whitespace-nowrap text-foreground transition-all outline-none select-none hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-ring/40 [&_svg]:size-4";

async function HomeActions() {
  const [session, status] = await Promise.all([
    getAdminSession(),
    getRegistrationStatus(),
  ]);

  if (session) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/dashboard" className={primaryLinkClass}>
          Open dashboard
          <ArrowRightIcon weight="bold" />
        </Link>
        <Badge
          variant="outline"
          className="h-8 border-primary/30 bg-primary/10 px-3 text-xs text-primary"
        >
          Signed in as {session.user.name}
        </Badge>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {status.isFirstRun ? (
        <Link href="/register" className={primaryLinkClass}>
          Set up first admin
          <ArrowRightIcon weight="bold" />
        </Link>
      ) : (
        <Link href="/login" className={primaryLinkClass}>
          Admin sign in
          <ArrowRightIcon weight="bold" />
        </Link>
      )}
      <Link
        href={status.isFirstRun ? "/login" : "/register"}
        className={outlineLinkClass}
      >
        {status.isFirstRun ? "Sign in" : "Request access"}
      </Link>
    </div>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-6">
      <div className="relative mx-auto flex min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] flex-col justify-between overflow-hidden rounded-[2rem] bg-[#070709] px-6 py-6 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-10 sm:py-8 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-14 lg:py-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-10 -right-8 select-none font-extrabold leading-[0.8] tracking-[-0.06em] text-white/[0.028] text-[clamp(6rem,18vw,18rem)]"
        >
          NODE
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-[0.12em] -left-[0.03em] select-none font-extrabold leading-[0.76] tracking-[-0.065em] text-white/[0.05] text-[clamp(6.8rem,26vw,26rem)]"
        >
          RELAY
        </div>

        <header className="relative z-10 flex items-center justify-between gap-4">
          <div className="relay-glass-subtle inline-flex items-center gap-2.5 rounded-full py-1.5 ps-1.5 pe-4 ring-1 ring-white/12">
            <Image
              src="/logo.png"
              alt="Relay logo"
              width={32}
              height={32}
              priority
              className="size-8 rounded-xl object-cover"
            />
            <span className="text-sm font-bold tracking-tight text-foreground sm:text-base">
              Relay Server
            </span>
          </div>

          <Badge
            variant="outline"
            className="h-7 border-white/14 bg-white/4 px-3 text-xs font-medium text-muted-foreground"
          >
            <LockKeyIcon weight="bold" className="size-3.5 text-primary" />
            Admin Console
          </Badge>
        </header>

        <main className="relative z-10 flex flex-1 flex-col items-start justify-center gap-6 py-12">
          <Badge
            variant="outline"
            className="h-7 border-white/14 bg-white/4 px-3 text-xs font-medium text-muted-foreground"
          >
            <ShieldCheckIcon weight="bold" className="size-3.5 text-primary" />
            Self-hosted · Admin gated
          </Badge>

          <h1 className="max-w-[14ch] text-balance font-extrabold leading-[0.94] tracking-[-0.048em] text-foreground text-[clamp(2.7rem,6.5vw,5.6rem)]">
            Control your Relay node.
          </h1>

          <p className="max-w-lg text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
            Authenticate as an administrator to access the Relay Server console.
            New web registrations and OAuth logins stay locked until approved.
          </p>

          <Suspense
            fallback={
              <div className="flex items-center gap-3">
                <Skeleton className="h-12 w-44 rounded-full bg-primary/20" />
                <Skeleton className="h-12 w-36 rounded-full bg-white/6" />
              </div>
            }
          >
            <HomeActions />
          </Suspense>
        </main>

        <footer className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5 text-xs text-muted-foreground">
          <span className="font-mono uppercase tracking-[0.12em]">
            Port 38490 · Next.js + Better Auth
          </span>
          <div className="flex items-center gap-4 font-mono uppercase tracking-[0.12em]">
            <Link
              href="/api/health"
              className="transition-colors hover:text-primary"
            >
              Health
            </Link>
            <Link
              href="/api/ready"
              className="transition-colors hover:text-primary"
            >
              Ready
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}

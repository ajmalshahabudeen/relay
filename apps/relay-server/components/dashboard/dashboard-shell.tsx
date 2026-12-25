"use client";

import { useEffect, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { motion } from "motion/react";
import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  HardDrivesIcon,
  HeartbeatIcon,
  HouseIcon,
  ListIcon,
  PulseIcon,
  SignOutIcon,
  SquaresFourIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { authClient } from "@workspace/auth/client";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/ui/components/avatar";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Separator } from "@workspace/ui/components/separator";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { Spinner } from "@workspace/ui/components/spinner";
import { cn } from "@workspace/ui/lib/utils";
import type { AdminSessionUser } from "@/lib/auth-session";
import { RealtimeProvider } from "./realtime-provider";
import { SignalIndicator } from "./signal-indicator";

function getInitials(name: string, email: string): string {
  const source = (name || email || "A").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

const PRIMARY_NAV = [
  {
    href: "/dashboard",
    label: "Overview",
    icon: SquaresFourIcon,
    exact: true,
  },
  {
    href: "/dashboard/users",
    label: "Users",
    icon: UsersIcon,
    exact: false,
  },
  {
    href: "/dashboard/storage",
    label: "Storage",
    icon: HardDrivesIcon,
    exact: false,
  },
] as const;

function getPageTitle(pathname: string): string {
  if (pathname.startsWith("/dashboard/users")) return "Users";
  if (pathname.startsWith("/dashboard/storage")) return "Storage";
  return "Overview";
}

const STATUS_LINKS = [
  {
    href: "/api/health",
    label: "Health",
    icon: HeartbeatIcon,
  },
  {
    href: "/api/ready",
    label: "Readiness",
    icon: PulseIcon,
  },
] as const;

export function DashboardShell({
  user,
  children,
}: {
  user: AdminSessionUser;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const initials = getInitials(user.name, user.email);

  // Ensure sign-out spinner resets on route/account transitions or bfcache restore.
  useEffect(() => {
    setSigningOut(false);
  }, [pathname, user.id]);

  useEffect(() => {
    const handlePageShow = () => setSigningOut(false);
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        toast.error(result.error.message || "Unable to sign out.");
        setSigningOut(false);
        return;
      }
      // Full navigation clears Next.js client router cache and auth component state.
      window.location.replace("/login");
    } catch {
      toast.error("Unable to sign out. Please try again.");
      setSigningOut(false);
    }
  };

  const renderNavContent = (onNavigate?: () => void) => (
    <div className="flex h-full flex-col justify-between gap-6 p-4">
      <div className="flex flex-col gap-7">
        <Link
          href="/dashboard"
          onClick={onNavigate}
          className="flex items-center gap-2.5 rounded-2xl px-2 py-1.5 outline-none transition-colors hover:bg-white/6 focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Image
            src="/logo.png"
            alt="Relay"
            width={32}
            height={32}
            priority
            className="size-8 rounded-xl object-cover"
          />
          <span className="text-sm font-bold tracking-tight text-foreground">
            Relay
          </span>
        </Link>

        <nav aria-label="Dashboard navigation" className="flex flex-col gap-6">
          <div className="flex flex-col gap-1">
            {PRIMARY_NAV.map((item) => {
              const Icon = item.icon;
              const active = item.exact
                ? pathname === item.href
                : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  className={cn(
                    "flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-sm font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-zinc-300 hover:bg-white/8 hover:text-foreground"
                  )}
                >
                  <Icon
                    weight={active ? "fill" : "bold"}
                    className="size-4 shrink-0"
                  />
                  {item.label}
                </Link>
              );
            })}
          </div>

          <div className="flex flex-col gap-1">
            {STATUS_LINKS.map((item) => {
              const Icon = item.icon;
              return (
                <a
                  key={item.href}
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={onNavigate}
                  className="flex items-center justify-between gap-2 rounded-2xl px-3 py-2.5 text-sm font-medium text-zinc-300 transition-colors outline-none hover:bg-white/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon weight="bold" className="size-4 text-muted-foreground" />
                    {item.label}
                  </span>
                  <ArrowSquareOutIcon
                    weight="bold"
                    className="size-3.5 text-muted-foreground"
                  />
                </a>
              );
            })}
            <Link
              href="/"
              onClick={onNavigate}
              className="flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-sm font-medium text-zinc-300 transition-colors outline-none hover:bg-white/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
            >
              <HouseIcon weight="bold" className="size-4 text-muted-foreground" />
              Home
            </Link>
          </div>
        </nav>
      </div>

      <div className="flex flex-col gap-3">
        <Separator className="bg-white/10" />
        <div className="flex items-center gap-2.5 px-2 py-1">
          <Avatar size="default">
            {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
            <AvatarFallback className="bg-primary/15 text-xs font-bold text-primary">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-xs font-semibold text-foreground">
              {user.name}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              {user.email}
            </span>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          isDisabled={signingOut}
          onPress={() => {
            void handleSignOut();
          }}
          className="h-9 w-full justify-center rounded-full border-white/12 bg-white/4 text-xs font-semibold text-foreground hover:bg-white/10"
        >
          {signingOut ? (
            <Spinner className="size-3.5" />
          ) : (
            <SignOutIcon weight="bold" className="size-3.5" />
          )}
          {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </div>
  );

  return (
    <RealtimeProvider>
      <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-5">
        <div className="mx-auto grid min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] gap-3 sm:min-h-[calc(100svh-2rem)] sm:gap-4 md:min-h-[calc(100svh-2.5rem)] lg:grid-cols-[248px_minmax(0,1fr)]">
          {/* Detached desktop sidebar */}
          <aside className="hidden rounded-[2rem] bg-[#070709] ring-1 ring-white/10 lg:block">
            {renderNavContent()}
          </aside>

          {/* Mobile navigation drawer */}
          <Sheet
            isOpen={mobileOpen}
            onOpenChange={setMobileOpen}
            side="left"
            showCloseButton={false}
            className="w-[272px] border-e border-white/10 bg-[#070709] p-0"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Navigation</SheetTitle>
              <SheetDescription>Routes and status links.</SheetDescription>
            </SheetHeader>
            {renderNavContent(() => setMobileOpen(false))}
          </Sheet>

          {/* Main detached content island */}
          <div className="relative flex min-w-0 flex-col overflow-hidden rounded-[2rem] bg-[#070709] ring-1 ring-white/10 sm:rounded-[2.5rem]">
            <header className="relay-glass-deep sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-6 sm:py-3.5">
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open navigation menu"
                  onPress={() => setMobileOpen(true)}
                  className="border border-white/10 bg-white/5 text-foreground hover:bg-white/10 lg:hidden"
                >
                  <ListIcon weight="bold" />
                </Button>
                <span className="text-sm font-semibold text-foreground">
                  {getPageTitle(pathname)}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <SignalIndicator />

                <DropdownMenuTrigger>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-9 gap-2 rounded-full border border-white/10 bg-white/4 ps-1.5 pe-3 text-foreground hover:bg-white/10"
                  >
                    <Avatar size="sm">
                      {user.image ? (
                        <AvatarImage src={user.image} alt={user.name} />
                      ) : null}
                      <AvatarFallback className="bg-primary/20 text-[10px] font-bold text-primary">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                    <span className="hidden max-w-[140px] truncate text-xs font-semibold sm:inline">
                      {user.name}
                    </span>
                    <CaretDownIcon
                      weight="bold"
                      className="size-3.5 text-muted-foreground"
                    />
                  </Button>
                  <DropdownMenu
                    placement="bottom end"
                    className="relay-glass-deep w-56 border border-white/14"
                  >
                    <DropdownMenuLabel className="flex flex-col gap-0.5 py-2.5">
                      <span className="text-sm font-semibold text-foreground">
                        {user.name}
                      </span>
                      <span className="truncate text-[11px] font-normal text-muted-foreground">
                        {user.email}
                      </span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onAction={() => {
                        router.push("/dashboard");
                      }}
                    >
                      <SquaresFourIcon weight="bold" />
                      Overview
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onAction={() => {
                        router.push("/dashboard/users");
                      }}
                    >
                      <UsersIcon weight="bold" />
                      Users
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onAction={() => {
                        router.push("/dashboard/storage");
                      }}
                    >
                      <HardDrivesIcon weight="bold" />
                      Storage
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onAction={() => {
                        router.push("/");
                      }}
                    >
                      <HouseIcon weight="bold" />
                      Home
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      isDisabled={signingOut}
                      onAction={() => {
                        void handleSignOut();
                      }}
                    >
                      <SignOutIcon weight="bold" />
                      {signingOut ? "Signing out…" : "Sign out"}
                    </DropdownMenuItem>
                  </DropdownMenu>
                </DropdownMenuTrigger>
              </div>
            </header>

            <motion.main
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex flex-1 flex-col gap-8 p-6 sm:p-8 lg:p-10"
            >
              {children}
            </motion.main>
          </div>
        </div>
      </div>
    </RealtimeProvider>
  );
}

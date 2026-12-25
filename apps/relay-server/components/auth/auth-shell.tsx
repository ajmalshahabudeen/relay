"use client";

import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowLeftIcon, LockKeyIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { Badge } from "@workspace/ui/components/badge";

export function AuthShell({
  backdropWord = "AUTH",
  badgeLabel = "Admin Console",
  title,
  description,
  children,
  footer,
}: {
  backdropWord?: string;
  badgeLabel?: string;
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-6">
      <div className="relative mx-auto flex min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] flex-col justify-between overflow-hidden rounded-[2rem] bg-[#070709] px-5 py-5 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-8 sm:py-6 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-12 lg:py-8">
        {/* Monumental subtle background wordmarks matching apps/web */}
        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0, y: -18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute -top-8 -right-6 select-none font-extrabold leading-[0.8] tracking-[-0.06em] text-white/[0.028] text-[clamp(5.5rem,18vw,18rem)]"
        >
          {backdropWord}
        </motion.div>

        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute -bottom-[0.12em] -left-[0.03em] select-none font-extrabold leading-[0.76] tracking-[-0.065em] text-white/[0.045] text-[clamp(6.5rem,25vw,24rem)]"
        >
          RELAY
        </motion.div>

        {/* Top floating detached pill bar */}
        <header className="relative z-10 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="relay-glass-subtle inline-flex items-center gap-2.5 rounded-full py-1.5 ps-1.5 pe-3.5 ring-1 ring-white/12 transition-colors outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Image
              src="/logo.png"
              alt="Relay logo"
              width={28}
              height={28}
              priority
              className="size-7 rounded-lg object-cover"
            />
            <span className="text-sm font-bold tracking-tight text-foreground">
              Relay Server
            </span>
          </Link>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/4 px-3.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-white/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowLeftIcon weight="bold" className="size-3.5" />
            Overview
          </Link>
        </header>

        {/* Center frosted auth card */}
        <main className="relative z-10 my-8 flex flex-1 items-center justify-center sm:my-10">
          <motion.div
            initial={{ opacity: 0, y: 18, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            className="relay-glass w-full max-w-[440px] rounded-[2rem] p-6 shadow-2xl shadow-black/80 ring-1 ring-white/14 sm:p-8"
          >
            <div className="mb-6 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <Badge
                  variant="outline"
                  className="h-6 border-white/14 bg-white/4 px-2.5 text-[11px] font-medium text-muted-foreground"
                >
                  <ShieldCheckIcon
                    weight="bold"
                    className="size-3.5 text-primary"
                  />
                  {badgeLabel}
                </Badge>
                <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  <LockKeyIcon weight="bold" className="size-3 text-primary" />
                  Admin only
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <h1 className="text-balance text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-[1.75rem] sm:leading-tight">
                  {title}
                </h1>
                <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
                  {description}
                </p>
              </div>
            </div>

            {children}

            {footer ? (
              <div className="mt-6 border-t border-white/10 pt-5 text-center text-sm text-muted-foreground">
                {footer}
              </div>
            ) : null}
          </motion.div>
        </main>

        {/* Bottom subtle metadata line */}
        <footer className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4 text-[11px] text-muted-foreground">
          <span className="font-mono uppercase tracking-[0.12em]">
            Self-hosted Relay Server
          </span>
          <span className="font-mono uppercase tracking-[0.12em]">
            Zero analytics · Admin access enforced
          </span>
        </footer>
      </div>
    </div>
  );
}

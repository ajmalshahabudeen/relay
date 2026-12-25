"use client";

import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { cn } from "@workspace/ui/lib/utils";

export function AuthShell({
  title,
  description,
  children,
  footer,
  layout = "default",
  aside,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  layout?: "default" | "split";
  aside?: ReactNode;
}) {
  const isSplit = layout === "split";

  return (
    <div className="min-h-svh w-full bg-black p-3 sm:p-4 md:p-6">
      <div className="relative mx-auto flex min-h-[calc(100svh-1.5rem)] w-full max-w-[1440px] flex-col justify-between overflow-hidden rounded-[2rem] bg-[#070709] px-5 py-5 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-8 sm:py-6 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-12 lg:py-8">
        {/* Single subtle ambient RELAY backdrop matching apps/web */}
        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute -bottom-[0.12em] -left-[0.03em] select-none font-extrabold leading-[0.76] tracking-[-0.065em] text-white/[0.045] text-[clamp(6.5rem,25vw,24rem)]"
        >
          RELAY
        </motion.div>

        <header className="relative z-10 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="relay-glass-subtle inline-flex items-center gap-2.5 rounded-full py-1.5 ps-1.5 pe-3.5 ring-1 ring-white/12 transition-colors outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Image
              src="/logo.png"
              alt="Relay"
              width={28}
              height={28}
              priority
              className="size-7 rounded-lg object-cover"
            />
            <span className="text-sm font-bold tracking-tight text-foreground">
              Relay
            </span>
          </Link>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-white/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowLeftIcon weight="bold" className="size-3.5" />
            Back
          </Link>
        </header>

        <main className="relative z-10 my-8 flex flex-1 items-center justify-center sm:my-10">
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              "relay-glass w-full rounded-[2rem] shadow-2xl shadow-black/80 ring-1 ring-white/12",
              isSplit
                ? "max-w-[440px] p-6 sm:p-8 lg:grid lg:max-w-[880px] lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] lg:gap-0 lg:p-0"
                : "max-w-[420px] p-6 sm:p-8"
            )}
          >
            {isSplit ? (
              <>
                <div className="mb-6 flex flex-col justify-between gap-6 lg:mb-0 lg:border-e lg:border-white/10 lg:p-9">
                  <div className="flex flex-col gap-5">
                    <div className="flex flex-col gap-2">
                      <h1 className="text-balance text-2xl font-extrabold tracking-[-0.035em] text-foreground sm:text-[1.75rem] sm:leading-tight lg:text-[2rem]">
                        {title}
                      </h1>
                      {description ? (
                        <p className="max-w-[32ch] text-pretty text-sm leading-relaxed text-muted-foreground">
                          {description}
                        </p>
                      ) : null}
                    </div>
                    {aside}
                  </div>

                  {footer ? (
                    <div className="hidden text-sm text-muted-foreground lg:block lg:border-t lg:border-white/10 lg:pt-5">
                      {footer}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-col justify-center lg:p-9">
                  {children}
                  {footer ? (
                    <div className="mt-6 border-t border-white/10 pt-5 text-center text-sm text-muted-foreground lg:hidden">
                      {footer}
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="mb-6 flex flex-col gap-1.5">
                  <h1 className="text-balance text-2xl font-extrabold tracking-[-0.035em] text-foreground sm:text-[1.75rem] sm:leading-tight">
                    {title}
                  </h1>
                  {description ? (
                    <p className="text-pretty text-sm leading-relaxed text-muted-foreground">
                      {description}
                    </p>
                  ) : null}
                </div>

                {children}

                {footer ? (
                  <div className="mt-6 border-t border-white/10 pt-5 text-center text-sm text-muted-foreground">
                    {footer}
                  </div>
                ) : null}
              </>
            )}
          </motion.div>
        </main>

        {/* Bottom spacer matching header balance without footer boilerplate */}
        <div aria-hidden="true" className="h-4 shrink-0" />
      </div>
    </div>
  );
}

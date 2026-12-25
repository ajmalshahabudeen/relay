"use client"

import * as React from "react"
import { motion, useScroll, useTransform } from "motion/react"
import {
  ArrowUpRightIcon,
  CodeIcon,
  EyeSlashIcon,
  KeyIcon,
} from "@phosphor-icons/react"
import { LinkButton } from "@workspace/ui/components/button"
import { Card } from "@workspace/ui/components/card"
import { SITE } from "@/lib/site"

export function PrivacySection() {
  const sectionRef = React.useRef<HTMLElement>(null)

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start end", "end start"],
  })

  const freeY = useTransform(scrollYProgress, [0, 1], [60, -80])
  const rightStackY = useTransform(scrollYProgress, [0, 1], [34, -24])

  return (
    <section
      id="privacy"
      ref={sectionRef}
      aria-labelledby="privacy-heading"
      className="relative overflow-hidden rounded-[2rem] bg-[#08080b] p-5 ring-1 ring-white/10 sm:rounded-[2.5rem] sm:p-10 lg:rounded-[3rem] lg:p-14"
    >
      {/* Monumental half-height background typography */}
      <motion.div
        aria-hidden="true"
        style={{ y: freeY }}
        className="pointer-events-none absolute -top-6 left-4 font-extrabold tracking-[-0.065em] text-white/4 select-none will-change-transform text-[clamp(7.5rem,28vw,27rem)] leading-[0.76]"
      >
        FREE
      </motion.div>

      <div className="relative z-10 grid gap-5 lg:grid-cols-12 lg:items-stretch">
        {/* Dominant lime anchor statement echoing the Relay mark */}
        <Card className="flex flex-col justify-between gap-12 rounded-[2rem] bg-primary p-7 text-primary-foreground shadow-none ring-0 sm:rounded-[2.5rem] sm:p-10 lg:col-span-6 lg:p-12">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-[#0e0f13]/70">
              Open source · {SITE.license}
            </span>
          </div>

          <div className="flex flex-col gap-5">
            <h2
              id="privacy-heading"
              className="text-balance font-extrabold tracking-tighter text-[#0e0f13] text-[clamp(2.6rem,5.4vw,4.75rem)] leading-[0.92]"
            >
              Free forever. No catch.
            </h2>
            <p className="max-w-sm text-pretty text-base font-medium leading-relaxed text-[#0e0f13]/80">
              No subscriptions. No ads. No locked features. Host it yourself and
              keep it yours.
            </p>
            <div className="pt-2">
              <LinkButton
                href={SITE.repoLinks.license}
                target="_blank"
                rel="noreferrer"
                size="lg"
                className="h-11 bg-[#0e0f13] px-5 text-sm font-semibold text-primary hover:bg-[#0e0f13]/88"
              >
                Read MIT License
                <ArrowUpRightIcon weight="bold" />
              </LinkButton>
            </div>
          </div>
        </Card>

        {/* Offset parallax stack — asymmetric typographic rows, not uniform icon cards */}
        <motion.div
          style={{ y: rightStackY }}
          className="flex flex-col gap-4 will-change-transform lg:col-span-6"
        >
          <div className="relay-glass flex flex-1 flex-col justify-between gap-6 rounded-[2rem] p-7 ring-1 ring-white/10 sm:p-8">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
                Encryption
              </span>
              <KeyIcon weight="bold" className="size-5 text-primary" />
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-3xl">
                Keys stay on your devices.
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                End-to-end encrypted before leaving the client. The relay only
                moves ciphertext.
              </p>
            </div>
          </div>

          <div className="grid flex-1 gap-4 sm:grid-cols-2">
            <div className="relay-glass-subtle flex flex-col justify-between gap-6 rounded-[2rem] p-7 ring-1 ring-white/10">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
                  Apps & server
                </span>
                <EyeSlashIcon weight="bold" className="size-5 text-primary" />
              </div>
              <div className="flex flex-col gap-1.5">
                <h3 className="text-xl font-extrabold tracking-[-0.03em] text-foreground">
                  Zero analytics.
                </h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  No trackers, no telemetry, no profiling inside Relay.
                </p>
              </div>
            </div>

            <div className="relay-glass-subtle flex flex-col justify-between gap-6 rounded-[2rem] p-7 ring-1 ring-white/10">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
                  Codebase
                </span>
                <CodeIcon weight="bold" className="size-5 text-primary" />
              </div>
              <div className="flex flex-col gap-1.5">
                <h3 className="text-xl font-extrabold tracking-[-0.03em] text-foreground">
                  Read every line.
                </h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Public source on GitHub. Audit, fork, or self-host freely.
                </p>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </section>
  )
}

"use client"

import * as React from "react"
import Image from "next/image"
import { motion, useScroll, useTransform } from "motion/react"
import {
  ArrowUpRightIcon,
  EnvelopeSimpleIcon,
  GithubLogoIcon,
} from "@phosphor-icons/react"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui/components/accordion"
import { LinkButton } from "@workspace/ui/components/button"
import { Separator } from "@workspace/ui/components/separator"
import { useSmoothScroll } from "@/components/smooth-scroll-provider"
import { FAQ_ENTRIES, NAV_LINKS, SITE } from "@/lib/site"

export function FaqSection() {
  const sectionRef = React.useRef<HTMLElement>(null)

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start end", "end start"],
  })

  const askY = useTransform(scrollYProgress, [0, 1], [-50, 70])

  return (
    <section
      id="faq"
      ref={sectionRef}
      aria-labelledby="faq-heading"
      className="relative overflow-hidden rounded-[2rem] bg-[#09090b] px-5 py-12 ring-1 ring-white/10 sm:rounded-[2.5rem] sm:px-10 sm:py-16 lg:rounded-[3rem] lg:px-14 lg:py-20"
    >
      <motion.div
        aria-hidden="true"
        style={{ y: askY }}
        className="pointer-events-none absolute -bottom-12 -left-4 font-extrabold tracking-[-0.065em] text-white/[0.038] select-none will-change-transform text-[clamp(8rem,26vw,23rem)] leading-[0.76]"
      >
        ASK
      </motion.div>

      <div className="relative z-10 grid gap-10 lg:grid-cols-12">
        <div className="flex flex-col items-start gap-4 lg:col-span-5">
          <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
            FAQ
          </span>
          <h2
            id="faq-heading"
            className="text-balance font-extrabold tracking-[-0.045em] text-foreground text-[clamp(2.2rem,4.8vw,3.9rem)] leading-[0.95]"
          >
            Short answers.
          </h2>
          <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
            Something missing? Reach out directly.
          </p>
          <LinkButton
            href={`mailto:${SITE.email}`}
            variant="outline"
            className="mt-1 h-10 border-white/14 bg-white/[0.03] px-4 text-xs font-mono text-foreground hover:bg-white/[0.08]"
          >
            <EnvelopeSimpleIcon weight="bold" />
            {SITE.email}
          </LinkButton>
        </div>

        <div className="lg:col-span-7">
          <Accordion className="rounded-[2rem] border border-white/10 bg-black/50 backdrop-blur-md">
            {FAQ_ENTRIES.map((item) => (
              <AccordionItem
                key={item.id}
                id={item.id}
                className="border-white/10 data-open:bg-white/[0.03]"
              >
                <AccordionTrigger className="px-6 py-5 text-base font-semibold text-foreground no-underline hover:no-underline hover:text-primary">
                  {item.question}
                </AccordionTrigger>
                <AccordionContent className="px-6 text-sm leading-relaxed text-muted-foreground">
                  {item.answer}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </div>
    </section>
  )
}

export function FooterIsland() {
  const { scrollTo } = useSmoothScroll()
  const footerRef = React.useRef<HTMLElement>(null)

  const { scrollYProgress } = useScroll({
    target: footerRef,
    offset: ["start end", "end end"],
  })

  const wordY = useTransform(scrollYProgress, [0, 1], [48, 0])

  return (
    <footer
      ref={footerRef}
      className="relative overflow-hidden rounded-[2rem] bg-[#070709] px-5 pt-12 pb-6 ring-1 ring-white/10 sm:rounded-[2.5rem] sm:px-10 sm:pt-16 sm:pb-8 lg:rounded-[3rem] lg:px-14 lg:pt-20"
    >
      <div className="relative z-10 grid gap-12 lg:grid-cols-12">
        <div className="flex flex-col items-start gap-5 lg:col-span-5">
          <div className="flex items-center gap-3">
            <Image
              src="/logo.png"
              alt="Relay logo"
              width={40}
              height={40}
              className="size-10 rounded-xl"
            />
            <span className="text-xl font-extrabold tracking-tight text-foreground">
              {SITE.name}
            </span>
          </div>
          <p className="max-w-xs text-pretty text-base font-medium leading-relaxed text-muted-foreground">
            {SITE.tagline}. Self-hosted, encrypted, and free forever.
          </p>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <LinkButton
              href={SITE.github}
              target="_blank"
              rel="noreferrer"
              size="lg"
              className="h-11 px-5 font-bold"
            >
              <GithubLogoIcon weight="fill" />
              GitHub
              <ArrowUpRightIcon weight="bold" />
            </LinkButton>
            <LinkButton
              href={`mailto:${SITE.email}`}
              variant="outline"
              size="lg"
              className="h-11 border-white/14 bg-white/[0.03] px-5 font-semibold text-foreground hover:bg-white/[0.08]"
            >
              <EnvelopeSimpleIcon weight="bold" />
              Email
            </LinkButton>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-7">
          <div className="flex flex-col gap-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
              Platform
            </span>
            <ul className="flex flex-col gap-2.5 text-sm">
              {NAV_LINKS.map((link) => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    onClick={(e) => {
                      e.preventDefault()
                      scrollTo(link.href, link.href === "#apps" ? -16 : -96)
                    }}
                    className="text-zinc-300 transition-colors hover:text-primary"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
              Open source
            </span>
            <ul className="flex flex-col gap-2.5 text-sm">
              <li>
                <a
                  href={SITE.repoLinks.license}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-300 transition-colors hover:text-primary"
                >
                  MIT License
                </a>
              </li>
              <li>
                <a
                  href={SITE.repoLinks.contributing}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-300 transition-colors hover:text-primary"
                >
                  Contributing
                </a>
              </li>
              <li>
                <a
                  href={SITE.repoLinks.codeOfConduct}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-300 transition-colors hover:text-primary"
                >
                  Code of Conduct
                </a>
              </li>
              <li>
                <a
                  href={SITE.repoLinks.security}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-300 transition-colors hover:text-primary"
                >
                  Security
                </a>
              </li>
            </ul>
          </div>

          <div className="col-span-2 flex flex-col gap-3 sm:col-span-1">
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
              Contact
            </span>
            <ul className="flex flex-col gap-2.5 text-sm">
              <li>
                <a
                  href={`mailto:${SITE.email}`}
                  className="break-all font-mono text-xs text-zinc-300 transition-colors hover:text-primary"
                >
                  {SITE.email}
                </a>
              </li>
              <li>
                <a
                  href={SITE.github}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-300 transition-colors hover:text-primary"
                >
                  ajmalshahabudeen/relay
                </a>
              </li>
              <li>
                <a
                  href="/llms.txt"
                  className="font-mono text-xs text-zinc-300 transition-colors hover:text-primary"
                >
                  llms.txt
                </a>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <Separator className="relative z-10 mt-14 bg-white/10" />

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 pt-5 text-xs text-muted-foreground">
        <span>© 2026 {SITE.name} · MIT License</span>
        <span className="font-mono">relay-messaging.vercel.app</span>
      </div>

      {/* Monumental cropped wordmark anchored inside the detached rounded footer card */}
      <motion.div
        aria-hidden="true"
        style={{ y: wordY }}
        className="pointer-events-none mt-4 -mb-[0.18em] text-center font-extrabold tracking-[-0.068em] text-white/[0.06] select-none will-change-transform text-[clamp(5.2rem,24vw,22rem)] leading-[0.76]"
      >
        RELAY
      </motion.div>
    </footer>
  )
}

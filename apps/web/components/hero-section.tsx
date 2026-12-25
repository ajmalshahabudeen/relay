"use client"

import * as React from "react"
import { motion, useScroll, useTransform } from "motion/react"
import {
  ArrowDownIcon,
  ArrowUpRightIcon,
  GithubLogoIcon,
  LockKeyIcon,
} from "@phosphor-icons/react"
import { Badge } from "@workspace/ui/components/badge"
import {
  Bubble,
  BubbleContent,
  BubbleGroup,
} from "@workspace/ui/components/bubble"
import { buttonVariants, LinkButton } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { Kbd } from "@workspace/ui/components/kbd"
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@workspace/ui/components/message"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs"
import { useSmoothScroll } from "@/components/smooth-scroll-provider"
import { NETWORK_MODES, SITE, type NetworkModeId } from "@/lib/site"

export function HeroSection() {
  const { scrollTo } = useSmoothScroll()
  const sectionRef = React.useRef<HTMLElement>(null)
  const [routeId, setRouteId] = React.useState<NetworkModeId>("lan")

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start start", "end start"],
  })

  const megaTextY = useTransform(scrollYProgress, [0, 1], [0, 140])
  const megaTextX = useTransform(scrollYProgress, [0, 1], [0, -70])
  const ghostTopY = useTransform(scrollYProgress, [0, 1], [0, -80])
  const previewY = useTransform(scrollYProgress, [0, 1], [0, -56])
  const headlineY = useTransform(scrollYProgress, [0, 1], [0, 42])

  return (
    <section
      id="top"
      ref={sectionRef}
      aria-labelledby="hero-heading"
      className="relative flex min-h-[calc(100svh-1.5rem)] flex-col justify-between overflow-hidden rounded-[2rem] bg-[#070709] px-5 pt-28 pb-6 ring-1 ring-white/10 sm:min-h-[calc(100svh-2rem)] sm:rounded-[2.5rem] sm:px-8 sm:pt-32 sm:pb-8 md:min-h-[calc(100svh-3rem)] lg:rounded-[3rem] lg:px-14 lg:pt-36 lg:pb-10"
    >
      {/* Monumental secondary background type */}
      <motion.div
        aria-hidden="true"
        style={{ y: ghostTopY }}
        className="pointer-events-none absolute -top-10 -right-8 font-extrabold tracking-[-0.06em] text-white/[0.028] select-none will-change-transform text-[clamp(6rem,20vw,20rem)] leading-[0.8]"
      >
        E2EE
      </motion.div>

      {/* Primary half-screen bold backdrop wordmark */}
      <motion.div
        aria-hidden="true"
        style={{ y: megaTextY, x: megaTextX }}
        className="pointer-events-none absolute bottom-[-0.12em] left-[-0.03em] font-extrabold tracking-[-0.065em] text-white/6 select-none will-change-transform text-[clamp(6.8rem,27vw,27rem)] leading-[0.76]"
      >
        RELAY
      </motion.div>

      {/* Foreground asymmetric hero layout */}
      <div className="relative z-10 grid flex-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
        <motion.div
          style={{ y: headlineY }}
          className="flex flex-col items-start gap-6 will-change-transform lg:col-span-7"
        >
          <Badge
            variant="outline"
            className="h-7 border-white/14 bg-white/4 px-3 text-xs font-medium text-muted-foreground"
          >
            Open source · {SITE.license}
          </Badge>

          <h1
            id="hero-heading"
            className="max-w-[14ch] text-balance font-extrabold tracking-[-0.048em] text-foreground text-[clamp(2.85rem,7vw,6.2rem)] leading-[0.92]"
          >
            {SITE.tagline}
          </h1>

          <p className="max-w-md text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
            Self-hosted private messaging for LAN, Tailscale, and cloud.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a
              href="#apps"
              onClick={(e) => {
                e.preventDefault()
                scrollTo("#apps", -16)
              }}
              className={cn(
                buttonVariants({ size: "lg" }),
                "h-12 px-6 text-sm font-bold"
              )}
            >
              Apps coming soon
              <ArrowDownIcon weight="bold" />
            </a>

            <LinkButton
              href={SITE.github}
              target="_blank"
              rel="noreferrer"
              variant="outline"
              size="lg"
              className="h-12 border-white/14 bg-white/3 px-6 text-sm font-semibold text-foreground hover:bg-white/8"
            >
              <GithubLogoIcon weight="fill" />
              GitHub
              <ArrowUpRightIcon weight="bold" />
            </LinkButton>
          </div>
        </motion.div>

        {/* Translucent blurred floating device-to-device message frame */}
        <motion.div
          style={{ y: previewY }}
          className="relative will-change-transform lg:col-span-5"
        >
          <div className="relay-glass rounded-[2rem] p-5 shadow-2xl shadow-black/75 ring-1 ring-white/14 sm:p-6">
            <Tabs
              selectedKey={routeId}
              onSelectionChange={(key) => setRouteId(key as NetworkModeId)}
              className="gap-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
                  <LockKeyIcon weight="bold" className="size-3.5 text-primary" />
                  Illustrative flow
                </span>

                <TabsList
                  aria-label="Preview network route"
                  className="h-9 bg-black/55 p-1 ring-1 ring-white/10 backdrop-blur-md"
                >
                  {NETWORK_MODES.map((mode) => (
                    <TabsTrigger
                      key={mode.id}
                      id={mode.id}
                      className="px-3 text-xs font-medium text-muted-foreground data-selected:bg-primary data-selected:text-primary-foreground data-selected:border-transparent"
                    >
                      {mode.id === "lan"
                        ? "LAN"
                        : mode.id === "tailscale"
                          ? "Tailscale"
                          : "Cloud"}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>

              {NETWORK_MODES.map((mode) => (
                <TabsContent key={mode.id} id={mode.id} className="outline-none">
                  <div className="flex flex-col gap-4">
                    <div className="flex items-center justify-between rounded-2xl bg-black/45 px-4 py-2.5 ring-1 ring-white/8 backdrop-blur-md">
                      <span className="font-mono text-xs text-foreground">
                        {mode.endpoint}
                      </span>
                      <Kbd className="bg-white/8 text-[10px] text-muted-foreground">
                        {mode.scope}
                      </Kbd>
                    </div>

                    <div className="flex flex-col gap-4 py-1">
                      <Message align="start">
                        <MessageContent>
                          <MessageHeader>{mode.previewMessageFrom}</MessageHeader>
                          <BubbleGroup>
                            <Bubble variant="secondary" align="start">
                              <BubbleContent className="bg-white/8 text-foreground ring-1 ring-white/8">
                                {mode.previewBubble}
                              </BubbleContent>
                            </Bubble>
                          </BubbleGroup>
                        </MessageContent>
                      </Message>

                      <Message align="end">
                        <MessageContent>
                          <MessageHeader>{mode.previewMessageTo}</MessageHeader>
                          <BubbleGroup>
                            <Bubble variant="default" align="end">
                              <BubbleContent className="bg-primary font-medium text-primary-foreground">
                                {mode.previewReply}
                              </BubbleContent>
                            </Bubble>
                          </BubbleGroup>
                        </MessageContent>
                      </Message>
                    </div>
                  </div>
                </TabsContent>
              ))}
            </Tabs>
          </div>
        </motion.div>
      </div>

      {/* Bottom detached-island footer line */}
      <div className="relative z-10 mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5 text-xs text-muted-foreground">
        <span className="font-mono uppercase tracking-[0.12em]">
          Android · iOS · Desktop · Server — Coming soon
        </span>
        <button
          type="button"
          onClick={() => scrollTo("#network", -88)}
          className="inline-flex items-center gap-2 rounded-full px-3 py-1 font-mono uppercase tracking-[0.12em] text-muted-foreground transition-colors outline-none hover:bg-white/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
        >
          Scroll
          <ArrowDownIcon weight="bold" className="size-3.5" />
        </button>
      </div>
    </section>
  )
}

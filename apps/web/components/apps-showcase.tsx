"use client"

import * as React from "react"
import { motion, useScroll, useTransform } from "motion/react"
import {
  ArrowUpRightIcon,
  DesktopIcon,
  DeviceMobileIcon,
  GithubLogoIcon,
  HardDrivesIcon,
  WrenchIcon,
} from "@phosphor-icons/react"
import { Badge } from "@workspace/ui/components/badge"
import { LinkButton } from "@workspace/ui/components/button"
import { PLATFORM_ITEMS, SITE, type PlatformItem } from "@/lib/site"

function PlatformGlyph({
  icon,
  accent,
}: {
  icon: PlatformItem["icon"]
  accent?: boolean
}) {
  const cls = accent
    ? "size-6 text-primary"
    : "size-6 text-foreground"
  switch (icon) {
    case "android":
    case "ios":
      return <DeviceMobileIcon weight="bold" className={cls} />
    case "desktop":
      return <DesktopIcon weight="bold" className={cls} />
    case "server":
      return <HardDrivesIcon weight="bold" className={cls} />
  }
}

function PlatformCard({ item }: { item: PlatformItem }) {
  const isAccent = Boolean(item.accent)
  return (
    <article
      className={[
        "relative flex h-full w-[82vw] shrink-0 snap-center flex-col justify-between overflow-hidden rounded-[2rem] p-7 sm:w-[400px] sm:rounded-[2.5rem] sm:p-8 lg:w-[430px]",
        isAccent
          ? "bg-primary text-primary-foreground"
          : "bg-[#111114] text-foreground ring-1 ring-white/10",
      ].join(" ")}
    >
      <div
        aria-hidden="true"
        className={[
          "pointer-events-none absolute -right-4 -bottom-6 font-extrabold tracking-[-0.06em] select-none text-[clamp(5.5rem,11vw,9.5rem)] leading-[0.78]",
          isAccent ? "text-black/10" : "text-white/[0.04]",
        ].join(" ")}
      >
        {item.index}
      </div>

      <div className="relative z-10 flex items-center justify-between gap-3">
        <div
          className={[
            "flex size-12 items-center justify-center rounded-2xl",
            isAccent ? "bg-[#0e0f13]" : "bg-white/[0.07] ring-1 ring-white/10",
          ].join(" ")}
        >
          <PlatformGlyph icon={item.icon} accent={isAccent} />
        </div>

        <Badge
          variant="outline"
          className={[
            "h-7 gap-1.5 px-3 text-xs font-semibold",
            isAccent
              ? "border-[#0e0f13]/25 bg-[#0e0f13]/10 text-[#0e0f13]"
              : "border-white/14 bg-white/[0.04] text-muted-foreground",
          ].join(" ")}
        >
          <WrenchIcon weight="bold" className="size-3" />
          {item.status}
        </Badge>
      </div>

      <div className="relative z-10 mt-14 flex flex-col gap-3">
        <span
          className={[
            "font-mono text-xs uppercase tracking-[0.16em]",
            isAccent ? "text-[#0e0f13]/70" : "text-muted-foreground",
          ].join(" ")}
        >
          {item.subtitle}
        </span>
        <h3 className="text-4xl font-extrabold tracking-[-0.04em] sm:text-5xl">
          {item.name}
        </h3>
        <p
          className={[
            "max-w-xs text-pretty text-sm leading-relaxed",
            isAccent ? "text-[#0e0f13]/80" : "text-muted-foreground",
          ].join(" ")}
        >
          {item.note}
        </p>
      </div>
    </article>
  )
}

function RepoEndCard() {
  return (
    <article className="relative flex h-full w-[82vw] shrink-0 snap-center flex-col justify-between overflow-hidden rounded-[2rem] bg-[#0c0c0e] p-7 text-foreground ring-1 ring-dashed ring-white/20 sm:w-[380px] sm:rounded-[2.5rem] sm:p-8 lg:w-[400px]">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
          Open source · {SITE.license}
        </span>
        <GithubLogoIcon weight="fill" className="size-6 text-foreground" />
      </div>

      <div className="mt-14 flex flex-col gap-4">
        <h3 className="text-3xl font-extrabold tracking-[-0.04em] sm:text-4xl">
          Releases land here first.
        </h3>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Follow development on GitHub while every client and server builds out.
        </p>
        <LinkButton
          href={SITE.github}
          target="_blank"
          rel="noreferrer"
          size="lg"
          className="mt-2 h-11 w-fit px-5 font-bold"
        >
          View repository
          <ArrowUpRightIcon weight="bold" />
        </LinkButton>
      </div>
    </article>
  )
}

export function AppsShowcase() {
  const wrapperRef = React.useRef<HTMLElement>(null)
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const trackRef = React.useRef<HTMLDivElement>(null)
  const [maxShift, setMaxShift] = React.useState(900)

  React.useEffect(() => {
    const measure = () => {
      const vp = viewportRef.current
      const track = trackRef.current
      if (!vp || !track) {
        return
      }
      const next = Math.max(0, track.scrollWidth - vp.clientWidth)
      setMaxShift(next)
    }

    measure()
    const observer = new ResizeObserver(measure)
    if (viewportRef.current) {
      observer.observe(viewportRef.current)
    }
    if (trackRef.current) {
      observer.observe(trackRef.current)
    }
    window.addEventListener("resize", measure)

    return () => {
      observer.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])

  const { scrollYProgress } = useScroll({
    target: wrapperRef,
    offset: ["start start", "end end"],
  })

  const x = useTransform(scrollYProgress, [0, 1], [0, -maxShift])
  const soonX = useTransform(scrollYProgress, [0, 1], [0, -240])
  const progressScale = useTransform(scrollYProgress, [0, 1], [0.06, 1])

  return (
    <section
      id="apps"
      ref={wrapperRef}
      aria-label="Client apps and self-hosted server"
      className="relative lg:h-[245vh]"
    >
      {/* Desktop sticky detached horizontal showcase island */}
      <div className="hidden lg:sticky lg:top-6 lg:flex lg:h-[calc(100svh-3rem)] lg:flex-col lg:justify-between lg:overflow-hidden lg:rounded-[3rem] lg:bg-[#070709] lg:py-12 lg:ring-1 lg:ring-white/10">
        {/* Giant scrolling background word */}
        <motion.div
          aria-hidden="true"
          style={{ x: soonX }}
          className="pointer-events-none absolute -bottom-[0.14em] left-8 font-extrabold tracking-[-0.065em] text-white/[0.045] select-none will-change-transform text-[clamp(11rem,26vw,25rem)] leading-[0.76]"
        >
          SOON
        </motion.div>

        <div className="relative z-10 flex items-end justify-between gap-6 px-14 pt-14">
          <div className="flex flex-col gap-2">
            <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
              Clients & server
            </span>
            <h2
              id="apps-heading"
              className="font-extrabold tracking-[-0.045em] text-foreground text-[clamp(2.4rem,4.5vw,3.9rem)] leading-[0.95]"
            >
              Every device. Under construction.
            </h2>
          </div>

          <span className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
            Scroll to explore →
          </span>
        </div>

        <div ref={viewportRef} className="relative z-10 w-full overflow-hidden py-4">
          <motion.div
            ref={trackRef}
            style={{ x }}
            className="flex h-[390px] w-max gap-5 px-14 will-change-transform"
          >
            {PLATFORM_ITEMS.map((item) => (
              <PlatformCard key={item.id} item={item} />
            ))}
            <RepoEndCard />
          </motion.div>
        </div>

        <div className="relative z-10 flex items-center gap-4 px-14">
          <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/10">
            <motion.div
              style={{ scaleX: progressScale, transformOrigin: "0% 50%" }}
              className="h-full w-full rounded-full bg-primary will-change-transform"
            />
          </div>
          <span className="font-mono text-xs text-muted-foreground">
            04 platforms
          </span>
        </div>
      </div>

      {/* Mobile & tablet native horizontal snap rail */}
      <div className="relative overflow-hidden rounded-[2rem] bg-[#070709] py-12 ring-1 ring-white/10 sm:rounded-[2.5rem] lg:hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-8 left-4 font-extrabold tracking-[-0.065em] text-white/[0.045] select-none text-[clamp(6.5rem,28vw,13rem)] leading-[0.76]"
        >
          SOON
        </div>

        <div className="relative z-10 flex flex-col gap-3 px-5 pb-8 sm:px-8">
          <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
            Clients & server
          </span>
          <h2 className="text-balance font-extrabold tracking-[-0.045em] text-foreground text-[clamp(2rem,7vw,3rem)] leading-[0.98]">
            Every device. Under construction.
          </h2>
          <p className="font-mono text-xs text-muted-foreground">
            Swipe sideways →
          </p>
        </div>

        <div className="no-scrollbar relative z-10 flex snap-x snap-mandatory gap-4 overflow-x-auto px-5 pb-2 sm:px-8">
          {PLATFORM_ITEMS.map((item) => (
            <div key={item.id} className="h-[340px]">
              <PlatformCard item={item} />
            </div>
          ))}
          <div className="h-[340px]">
            <RepoEndCard />
          </div>
        </div>
      </div>
    </section>
  )
}

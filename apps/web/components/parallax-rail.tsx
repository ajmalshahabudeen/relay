"use client"

import * as React from "react"
import gsap from "gsap"
import { ScrollTrigger } from "gsap/ScrollTrigger"

gsap.registerPlugin(ScrollTrigger)

const TOP_WORDS = [
  "ENCRYPTED",
  "SELF-HOSTED",
  "ZERO TELEMETRY",
  "OPEN SOURCE",
  "ENCRYPTED",
  "SELF-HOSTED",
]

const BOTTOM_WORDS = [
  "PRIVATE LAN",
  "TAILSCALE",
  "CLOUD",
  "FREE FOREVER",
  "PRIVATE LAN",
  "TAILSCALE",
]

/**
 * Detached horizontal typography band scrubbed smoothly by vertical scroll.
 */
export function ParallaxRail() {
  const containerRef = React.useRef<HTMLElement>(null)
  const topTrackRef = React.useRef<HTMLDivElement>(null)
  const bottomTrackRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const container = containerRef.current
    const topTrack = topTrackRef.current
    const bottomTrack = bottomTrackRef.current
    if (!container || !topTrack || !bottomTrack) {
      return
    }

    const mm = gsap.matchMedia()

    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const ctx = gsap.context(() => {
        gsap.fromTo(
          topTrack,
          { xPercent: 0 },
          {
            xPercent: -24,
            ease: "none",
            scrollTrigger: {
              trigger: container,
              start: "top bottom",
              end: "bottom top",
              scrub: 0.6,
            },
          }
        )

        gsap.fromTo(
          bottomTrack,
          { xPercent: -24 },
          {
            xPercent: 0,
            ease: "none",
            scrollTrigger: {
              trigger: container,
              start: "top bottom",
              end: "bottom top",
              scrub: 0.6,
            },
          }
        )
      }, container)

      return () => ctx.revert()
    })

    return () => mm.revert()
  }, [])

  return (
    <section
      ref={containerRef}
      aria-label="Core principles ticker"
      className="relative overflow-hidden rounded-[2rem] bg-[#050507] py-10 ring-1 ring-white/8 sm:rounded-[2.5rem] sm:py-14 lg:rounded-[3rem] lg:py-16"
    >
      <div className="flex flex-col gap-3 sm:gap-5">
        <div
          ref={topTrackRef}
          className="flex w-max items-center gap-8 whitespace-nowrap will-change-transform sm:gap-12"
        >
          {TOP_WORDS.map((word, index) => (
            <React.Fragment key={`${word}-${index}`}>
              <span className="font-extrabold tracking-[-0.05em] text-white/90 text-[clamp(3.2rem,9.5vw,8.5rem)] leading-[0.88]">
                {word}
              </span>
              <span
                aria-hidden="true"
                className="size-3 shrink-0 rounded-full bg-primary sm:size-4"
              />
            </React.Fragment>
          ))}
        </div>

        <div
          ref={bottomTrackRef}
          className="flex w-max items-center gap-8 whitespace-nowrap will-change-transform sm:gap-12"
        >
          {BOTTOM_WORDS.map((word, index) => (
            <React.Fragment key={`${word}-${index}`}>
              <span className="relay-outline-text font-extrabold tracking-[-0.05em] text-[clamp(3.2rem,9.5vw,8.5rem)] leading-[0.88]">
                {word}
              </span>
              <span
                aria-hidden="true"
                className="size-3 shrink-0 rounded-full border border-primary/50 sm:size-4"
              />
            </React.Fragment>
          ))}
        </div>
      </div>
    </section>
  )
}

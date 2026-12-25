"use client"

import * as React from "react"
import gsap from "gsap"
import { ScrollTrigger } from "gsap/ScrollTrigger"
import Lenis from "lenis"

gsap.registerPlugin(ScrollTrigger)

interface SmoothScrollContextValue {
  lenis: Lenis | null
  scrollTo: (target: string | number | HTMLElement, offset?: number) => void
}

const SmoothScrollContext = React.createContext<SmoothScrollContextValue>({
  lenis: null,
  scrollTo: () => {},
})

export function useSmoothScroll() {
  return React.useContext(SmoothScrollContext)
}

export function SmoothScrollProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [lenis, setLenis] = React.useState<Lenis | null>(null)
  const lenisRef = React.useRef<Lenis | null>(null)

  React.useEffect(() => {
    const prefersReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches

    if (prefersReduced) {
      return
    }

    const instance = new Lenis({
      lerp: 0.085,
      smoothWheel: true,
      syncTouch: false,
      wheelMultiplier: 0.95,
      prevent: (node) =>
        Boolean(
          node.closest("[data-lenis-prevent]") ||
            node.closest('[data-slot="dialog-content"]') ||
            node.closest('[data-slot="dialog-overlay"]')
        ),
    })

    lenisRef.current = instance
    setLenis(instance)

    const onScroll = () => {
      ScrollTrigger.update()
    }
    instance.on("scroll", onScroll)

    const raf = (time: number) => {
      instance.raf(time * 1000)
    }
    gsap.ticker.add(raf)
    gsap.ticker.lagSmoothing(0)

    const handleResize = () => {
      instance.resize()
      ScrollTrigger.refresh()
    }
    window.addEventListener("resize", handleResize)

    return () => {
      window.removeEventListener("resize", handleResize)
      instance.off("scroll", onScroll)
      gsap.ticker.remove(raf)
      instance.destroy()
      lenisRef.current = null
      setLenis(null)
    }
  }, [])

  const scrollTo = React.useCallback(
    (target: string | number | HTMLElement, offset = -96) => {
      const instance = lenisRef.current
      if (instance) {
        instance.scrollTo(target, { offset, duration: 1.05 })
        return
      }

      if (typeof target === "number") {
        window.scrollTo({ top: target, behavior: "smooth" })
        return
      }

      const el =
        typeof target === "string" ? document.querySelector(target) : target
      if (el instanceof HTMLElement) {
        const top = el.getBoundingClientRect().top + window.scrollY + offset
        window.scrollTo({ top, behavior: "smooth" })
      }
    },
    []
  )

  const value = React.useMemo(() => ({ lenis, scrollTo }), [lenis, scrollTo])

  return (
    <SmoothScrollContext.Provider value={value}>
      {children}
    </SmoothScrollContext.Provider>
  )
}

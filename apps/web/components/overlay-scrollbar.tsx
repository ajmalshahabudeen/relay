"use client"

import * as React from "react"
import { useSmoothScroll } from "@/components/smooth-scroll-provider"

const TRACK_PADDING_PX = 16
const MIN_THUMB_PX = 44
const MAX_THUMB_PX = 168
const IDLE_HIDE_MS = 1200

/**
 * Detached, zero-background overlay scrollbar synced with Lenis smooth scroll.
 * Renders only a floating rounded pill thumb with no track chrome.
 */
export function OverlayScrollbar() {
  const { lenis } = useSmoothScroll()
  const trackRef = React.useRef<HTMLDivElement>(null)
  const thumbRef = React.useRef<HTMLDivElement>(null)
  const hideTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragStateRef = React.useRef<{
    startY: number
    startScroll: number
  } | null>(null)

  const [visible, setVisible] = React.useState(false)
  const [hovered, setHovered] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const [scrollable, setScrollable] = React.useState(false)

  const getScrollMetrics = React.useCallback(() => {
    const viewport = window.innerHeight
    const total = document.documentElement.scrollHeight
    const maxScroll = Math.max(0, total - viewport)
    const current = lenis ? lenis.scroll : window.scrollY
    const trackHeight = Math.max(0, viewport - TRACK_PADDING_PX * 2)
    const rawThumb = maxScroll > 0 ? (viewport / total) * trackHeight : 0
    const thumbHeight = Math.min(
      Math.max(rawThumb, MIN_THUMB_PX),
      Math.min(MAX_THUMB_PX, trackHeight)
    )
    const maxTravel = Math.max(0, trackHeight - thumbHeight)
    const progress = maxScroll > 0 ? Math.min(1, Math.max(0, current / maxScroll)) : 0
    const offset = progress * maxTravel

    return {
      maxScroll,
      trackHeight,
      thumbHeight,
      maxTravel,
      offset,
    }
  }, [lenis])

  const paintThumb = React.useCallback(() => {
    const thumb = thumbRef.current
    const metrics = getScrollMetrics()
    setScrollable(metrics.maxScroll > 2)

    if (!thumb || metrics.maxScroll <= 2) {
      return
    }

    thumb.style.height = `${metrics.thumbHeight}px`
    thumb.style.transform = `translate3d(0, ${metrics.offset}px, 0)`
  }, [getScrollMetrics])

  const revealBriefly = React.useCallback(() => {
    setVisible(true)
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
    }
    hideTimerRef.current = setTimeout(() => {
      setVisible(false)
    }, IDLE_HIDE_MS)
  }, [])

  React.useEffect(() => {
    paintThumb()

    const handleScroll = () => {
      paintThumb()
      revealBriefly()
    }

    const handleResize = () => {
      paintThumb()
    }

    if (lenis) {
      lenis.on("scroll", handleScroll)
    } else {
      window.addEventListener("scroll", handleScroll, { passive: true })
    }

    window.addEventListener("resize", handleResize)
    const resizeObserver = new ResizeObserver(handleResize)
    resizeObserver.observe(document.documentElement)

    return () => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current)
      }
      if (lenis) {
        lenis.off("scroll", handleScroll)
      } else {
        window.removeEventListener("scroll", handleScroll)
      }
      window.removeEventListener("resize", handleResize)
      resizeObserver.disconnect()
    }
  }, [lenis, paintThumb, revealBriefly])

  const scrollToOffset = React.useCallback(
    (targetScroll: number, immediate: boolean) => {
      if (lenis) {
        lenis.scrollTo(targetScroll, { immediate, duration: immediate ? 0 : 0.7 })
        return
      }
      window.scrollTo({
        top: targetScroll,
        behavior: immediate ? "auto" : "smooth",
      })
    },
    [lenis]
  )

  const handleThumbPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const current = lenis ? lenis.scroll : window.scrollY
    dragStateRef.current = { startY: event.clientY, startScroll: current }
    setDragging(true)
    setVisible(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handleThumbPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) {
      return
    }
    const { maxScroll, maxTravel } = getScrollMetrics()
    if (maxTravel <= 0) {
      return
    }
    const deltaY = event.clientY - dragStateRef.current.startY
    const target =
      dragStateRef.current.startScroll + (deltaY / maxTravel) * maxScroll
    scrollToOffset(Math.max(0, Math.min(maxScroll, target)), true)
  }

  const handleThumbPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) {
      return
    }
    dragStateRef.current = null
    setDragging(false)
    revealBriefly()
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleTrackPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.target === thumbRef.current) {
      return
    }
    const track = trackRef.current
    if (!track) {
      return
    }
    const rect = track.getBoundingClientRect()
    const { maxScroll, thumbHeight, maxTravel } = getScrollMetrics()
    if (maxTravel <= 0) {
      return
    }
    const clickY = event.clientY - rect.top - thumbHeight / 2
    const ratio = Math.min(1, Math.max(0, clickY / maxTravel))
    scrollToOffset(ratio * maxScroll, false)
    revealBriefly()
  }

  const isShown = scrollable && (visible || hovered || dragging)

  return (
    <div
      ref={trackRef}
      aria-hidden="true"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={handleTrackPointerDown}
      style={{ top: TRACK_PADDING_PX, bottom: TRACK_PADDING_PX }}
      className="fixed right-2 z-50 hidden w-4 cursor-pointer justify-end bg-transparent select-none sm:right-2.5 md:flex"
    >
      <div
        ref={thumbRef}
        onPointerDown={handleThumbPointerDown}
        onPointerMove={handleThumbPointerMove}
        onPointerUp={handleThumbPointerUp}
        onPointerCancel={handleThumbPointerUp}
        className={[
          "rounded-full will-change-transform transition-[opacity,width,background-color] duration-200",
          "cursor-grab active:cursor-grabbing",
          dragging
            ? "w-2 bg-primary opacity-100"
            : hovered
              ? "w-1.5 bg-primary/90 opacity-100"
              : "w-[5px] bg-white/35",
          isShown ? "opacity-100" : "opacity-0",
        ].join(" ")}
      />
    </div>
  )
}

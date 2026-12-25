"use client"

import * as React from "react"
import Image from "next/image"
import {
  ArrowUpRightIcon,
  EnvelopeSimpleIcon,
  GithubLogoIcon,
  ListIcon,
  XIcon,
} from "@phosphor-icons/react"
import { Badge } from "@workspace/ui/components/badge"
import { Button, LinkButton } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@workspace/ui/components/dialog"
import { Separator } from "@workspace/ui/components/separator"
import { useSmoothScroll } from "@/components/smooth-scroll-provider"
import { NAV_LINKS, SITE } from "@/lib/site"

export function SiteHeader() {
  const { scrollTo } = useSmoothScroll()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [scrolled, setScrolled] = React.useState(false)

  React.useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 36)
    }
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [])

  const handleAnchor = (
    event: React.MouseEvent<HTMLAnchorElement>,
    href: string
  ) => {
    if (!href.startsWith("#")) {
      return
    }
    event.preventDefault()
    setMenuOpen(false)
    scrollTo(href, href === "#apps" ? -16 : -96)
  }

  return (
    <header
      className={[
        "pointer-events-none fixed inset-x-0 top-3 z-40 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none sm:top-4 md:top-6",
        scrolled
          ? "translate-y-0 delay-100"
          : "translate-y-3 delay-75 sm:translate-y-4",
      ].join(" ")}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-7 sm:px-10 lg:px-0">
        <nav
          aria-label="Primary"
          className={[
            "pointer-events-auto flex items-center justify-between gap-3 rounded-full px-2.5 py-2 ring-1 transition-all duration-300 sm:px-3.5",
            scrolled
              ? "relay-glass-deep shadow-2xl shadow-black/75 ring-white/16"
              : "relay-glass-subtle shadow-lg shadow-black/35 ring-white/12",
          ].join(" ")}
        >
          {/* Brand mark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault()
              setMenuOpen(false)
              scrollTo(0, 0)
            }}
            className="flex shrink-0 items-center gap-2.5 rounded-full py-1 ps-1 pe-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Image
              src="/logo.png"
              alt="Relay logo"
              width={32}
              height={32}
              priority
              className="size-8 rounded-xl object-cover"
            />
            <span className="text-sm font-bold tracking-tight text-foreground sm:text-base">
              {SITE.name}
            </span>
          </a>

          {/* Desktop links */}
          <div className="hidden items-center gap-1 md:flex">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={(e) => handleAnchor(e, link.href)}
                className="rounded-full px-3.5 py-1.5 text-sm font-medium text-zinc-300 transition-colors outline-none hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
              >
                {link.label}
              </a>
            ))}
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-1.5">
            <LinkButton
              href={SITE.github}
              target="_blank"
              rel="noreferrer"
              variant="outline"
              size="sm"
              className="hidden border-white/12 bg-white/4 text-foreground hover:bg-white/10 sm:inline-flex"
            >
              <GithubLogoIcon weight="fill" />
              GitHub
            </LinkButton>

            <DialogTrigger>
              <Button size="sm" className="hidden font-semibold sm:inline-flex">
                Updates
                <ArrowUpRightIcon weight="bold" />
              </Button>
              <Dialog className="relay-glass-deep max-w-md border border-white/14 p-6 sm:rounded-[2rem]">
                <DialogHeader>
                  <div className="mb-1 flex items-center gap-2">
                    <Image
                      src="/logo.png"
                      alt=""
                      width={28}
                      height={28}
                      className="size-7 rounded-lg"
                    />
                    <Badge
                      variant="outline"
                      className="border-white/14 text-muted-foreground"
                    >
                      Under construction
                    </Badge>
                  </div>
                  <DialogTitle className="text-xl font-bold tracking-tight">
                    Apps are coming soon.
                  </DialogTitle>
                  <DialogDescription className="text-sm leading-relaxed text-muted-foreground">
                    Android, iOS, Desktop, and the self-hosted Relay server are
                    in active development. Watch releases on GitHub or reach out
                    directly.
                  </DialogDescription>
                </DialogHeader>

                <Separator className="bg-white/10" />

                <div className="flex flex-col gap-2">
                  <LinkButton
                    href={SITE.repoLinks.releases}
                    target="_blank"
                    rel="noreferrer"
                    className="h-11 w-full justify-between font-semibold"
                  >
                    <span className="inline-flex items-center gap-2">
                      <GithubLogoIcon weight="fill" className="size-4" />
                      GitHub Releases
                    </span>
                    <ArrowUpRightIcon weight="bold" />
                  </LinkButton>
                  <LinkButton
                    href={`mailto:${SITE.email}?subject=Relay%20updates`}
                    variant="secondary"
                    className="h-11 w-full justify-between border border-white/8 bg-white/6 hover:bg-white/10"
                  >
                    <span className="inline-flex items-center gap-2 font-mono text-xs">
                      <EnvelopeSimpleIcon weight="bold" className="size-4" />
                      {SITE.email}
                    </span>
                    <ArrowUpRightIcon weight="bold" />
                  </LinkButton>
                </div>

                <DialogFooter showCloseButton />
              </Dialog>
            </DialogTrigger>

            {/* Mobile toggle */}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              onPress={() => setMenuOpen((prev) => !prev)}
              className="border border-white/10 bg-white/5 text-foreground hover:bg-white/10 md:hidden"
            >
              {menuOpen ? (
                <XIcon weight="bold" />
              ) : (
                <ListIcon weight="bold" />
              )}
            </Button>
          </div>
        </nav>

        {/* Detached mobile menu card */}
        {menuOpen && (
          <div className="pointer-events-auto relay-glass-deep rounded-[1.75rem] p-3 shadow-2xl shadow-black/80 ring-1 ring-white/14 md:hidden">
            <div className="flex flex-col gap-1">
              {NAV_LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={(e) => handleAnchor(e, link.href)}
                  className="flex items-center justify-between rounded-2xl px-4 py-3 text-base font-semibold text-foreground transition-colors hover:bg-white/8"
                >
                  {link.label}
                  <ArrowUpRightIcon className="size-4 text-muted-foreground" />
                </a>
              ))}
            </div>
            <Separator className="my-2 bg-white/10" />
            <div className="grid grid-cols-2 gap-2">
              <LinkButton
                href={SITE.github}
                target="_blank"
                rel="noreferrer"
                variant="outline"
                className="h-10 border-white/12 bg-white/4"
              >
                <GithubLogoIcon weight="fill" />
                GitHub
              </LinkButton>
              <LinkButton
                href={`mailto:${SITE.email}`}
                className="h-10 font-semibold"
              >
                <EnvelopeSimpleIcon weight="bold" />
                Contact
              </LinkButton>
            </div>
          </div>
        )}
      </div>
    </header>
  )
}

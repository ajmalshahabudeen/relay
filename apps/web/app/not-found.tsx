import Link from "next/link"
import Image from "next/image"
import { SITE } from "@/lib/site"

export default function NotFound() {
  return (
    <main className="flex min-h-svh w-full items-center justify-center bg-black p-3 sm:p-6">
      <div className="relative flex w-full max-w-[1440px] flex-col items-start justify-between gap-12 overflow-hidden rounded-[2rem] bg-[#070709] p-8 ring-1 ring-white/10 sm:min-h-[calc(100svh-3rem)] sm:rounded-[3rem] sm:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-6 -bottom-10 font-extrabold tracking-[-0.07em] text-white/[0.05] select-none text-[clamp(8rem,32vw,30rem)] leading-[0.75]"
        >
          404
        </div>

        <Link
          href="/"
          className="relative z-10 inline-flex items-center gap-2.5 rounded-full"
        >
          <Image
            src="/logo.png"
            alt="Relay logo"
            width={32}
            height={32}
            className="size-8 rounded-xl"
          />
          <span className="text-base font-bold tracking-tight text-foreground">
            {SITE.name}
          </span>
        </Link>

        <div className="relative z-10 flex flex-col items-start gap-5">
          <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
            Route not found
          </span>
          <h1 className="max-w-lg text-balance font-extrabold tracking-[-0.045em] text-foreground text-[clamp(2.5rem,6vw,4.75rem)] leading-[0.94]">
            Nothing relayed here.
          </h1>
          <Link
            href="/"
            className="inline-flex h-11 items-center justify-center rounded-4xl bg-primary px-6 text-sm font-bold text-primary-foreground transition-colors outline-none hover:bg-primary/85 focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            Back home
          </Link>
        </div>

        <div className="relative z-10 font-mono text-xs text-muted-foreground">
          {SITE.tagline}
        </div>
      </div>
    </main>
  )
}

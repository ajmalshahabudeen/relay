"use client"

import * as React from "react"
import { motion, useScroll, useTransform } from "motion/react"
import {
  DesktopIcon,
  DeviceMobileIcon,
  GlobeHemisphereWestIcon,
  ShareNetworkIcon,
  TerminalWindowIcon,
  WifiHighIcon,
} from "@phosphor-icons/react"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@workspace/ui/components/code-block"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs"
import { NETWORK_MODES, type NetworkModeId } from "@/lib/site"

function NodeIcon({ mode }: { mode: NetworkModeId }) {
  if (mode === "lan") {
    return <WifiHighIcon weight="bold" className="size-5 text-primary-foreground" />
  }
  if (mode === "tailscale") {
    return (
      <ShareNetworkIcon weight="bold" className="size-5 text-primary-foreground" />
    )
  }
  return (
    <GlobeHemisphereWestIcon
      weight="bold"
      className="size-5 text-primary-foreground"
    />
  )
}

export function NetworkSection() {
  const sectionRef = React.useRef<HTMLElement>(null)
  const [selected, setSelected] = React.useState<NetworkModeId>("lan")

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ["start end", "end start"],
  })

  const backdropY = useTransform(scrollYProgress, [0, 1], [-90, 90])

  return (
    <section
      id="network"
      ref={sectionRef}
      aria-labelledby="network-heading"
      className="relative overflow-hidden rounded-[2rem] bg-[#0a0a0d] px-5 py-12 ring-1 ring-white/10 sm:rounded-[2.5rem] sm:px-10 sm:py-16 lg:rounded-[3rem] lg:px-14 lg:py-20"
    >
      {/* Monumental parallax word filling roughly half the section */}
      <motion.div
        aria-hidden="true"
        style={{ y: backdropY }}
        className="pointer-events-none absolute right-[-0.04em] bottom-[2%] font-extrabold tracking-[-0.07em] text-white/4.5 select-none will-change-transform text-[clamp(8.5rem,30vw,28rem)] leading-[0.75]"
      >
        OWN
      </motion.div>

      <div className="relative z-10 flex flex-col gap-10">
        <Tabs
          selectedKey={selected}
          onSelectionChange={(key) => setSelected(key as NetworkModeId)}
          className="gap-8"
        >
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div className="flex flex-col gap-3">
              <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">
                Network
              </span>
              <h2
                id="network-heading"
                className="text-balance font-extrabold tracking-[-0.045em] text-foreground text-[clamp(2.2rem,5vw,4.25rem)] leading-[0.96]"
              >
                Run it where you live.
              </h2>
            </div>

            <TabsList
              aria-label="Self-hosting network modes"
              className="h-11 bg-black/65 p-1.5 ring-1 ring-white/10 backdrop-blur-xl"
            >
              {NETWORK_MODES.map((mode) => (
                <TabsTrigger
                  key={mode.id}
                  id={mode.id}
                  className="px-4 text-sm font-semibold text-muted-foreground data-selected:bg-primary data-selected:text-primary-foreground data-selected:border-transparent"
                >
                  {mode.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {NETWORK_MODES.map((mode) => (
            <TabsContent key={mode.id} id={mode.id} className="outline-none">
              <div className="grid gap-5 lg:grid-cols-12 lg:items-stretch">
                {/* Topology diagram card */}
                <div className="relay-glass-subtle flex flex-col justify-between gap-8 rounded-[2rem] p-6 ring-1 ring-white/10 sm:p-8 lg:col-span-7">
                  <div className="flex flex-col gap-2">
                    <h3 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                      {mode.headline}
                    </h3>
                    <p className="max-w-lg text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
                      {mode.summary}
                    </p>
                  </div>

                  {/* Clean horizontal node topology */}
                  <div className="grid items-center gap-3 sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
                    <div className="flex items-center gap-3 rounded-2xl bg-black/60 p-4 ring-1 ring-white/10 backdrop-blur-md sm:flex-col sm:items-start">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/6 text-foreground">
                        <DeviceMobileIcon weight="bold" className="size-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-foreground">
                          {mode.nodes[0].label}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          {mode.nodes[0].detail}
                        </div>
                      </div>
                    </div>

                    <div
                      aria-hidden="true"
                      className="hidden h-px w-8 border-t border-dashed border-white/25 sm:block"
                    />

                    <div className="flex items-center gap-3 rounded-2xl bg-primary/10 p-4 ring-1 ring-primary/35 sm:flex-col sm:items-start">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary">
                        <NodeIcon mode={mode.id} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-foreground">
                          {mode.nodes[1].label}
                        </div>
                        <div className="truncate font-mono text-xs text-primary">
                          {mode.nodes[1].detail}
                        </div>
                      </div>
                    </div>

                    <div
                      aria-hidden="true"
                      className="hidden h-px w-8 border-t border-dashed border-white/25 sm:block"
                    />

                    <div className="flex items-center gap-3 rounded-2xl bg-black/60 p-4 ring-1 ring-white/10 backdrop-blur-md sm:flex-col sm:items-start">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/6 text-foreground">
                        <DesktopIcon weight="bold" className="size-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-foreground">
                          {mode.nodes[2].label}
                        </div>
                        <div className="truncate font-mono text-xs text-muted-foreground">
                          {mode.nodes[2].detail}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Example config snippet using @workspace/ui CodeBlock */}
                <CodeBlock className="relay-glass-subtle flex flex-col justify-between rounded-[2rem] ring-1 ring-white/10 lg:col-span-5">
                  <CodeBlockHeader className="border-b border-white/8 px-6 py-4">
                    <CodeBlockTitle className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                      <TerminalWindowIcon weight="bold" className="size-4 text-primary" />
                      {mode.configTitle}
                    </CodeBlockTitle>
                    <CodeBlockActions className="opacity-100">
                      <CodeBlockCopyButton
                        value={mode.configSnippet}
                        size="icon-sm"
                        className="rounded-full text-muted-foreground hover:bg-white/10 hover:text-foreground"
                      />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                  <CodeBlockContent className="flex-1 px-6 py-6 font-mono text-xs leading-7 text-zinc-200 sm:text-[13px]">
                    {mode.configSnippet}
                  </CodeBlockContent>
                </CodeBlock>
              </div>
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </section>
  )
}

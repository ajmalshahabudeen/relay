"use client"

import { MotionConfig } from "motion/react"
import { AppsShowcase } from "@/components/apps-showcase"
import { FaqSection, FooterIsland } from "@/components/faq-footer-section"
import { HeroSection } from "@/components/hero-section"
import { NetworkSection } from "@/components/network-section"
import { ParallaxRail } from "@/components/parallax-rail"
import { PrivacySection } from "@/components/privacy-section"
import { SiteHeader } from "@/components/site-header"

export function LandingPage() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-svh w-full overflow-x-clip bg-black">
        <SiteHeader />

        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-3 p-3 sm:gap-4 sm:p-4 md:gap-5 md:p-6">
          <main className="flex flex-col gap-3 sm:gap-4 md:gap-5">
            <HeroSection />
            <ParallaxRail />
            <NetworkSection />
            <AppsShowcase />
            <PrivacySection />
            <FaqSection />
          </main>

          <FooterIsland />
        </div>
      </div>
    </MotionConfig>
  )
}

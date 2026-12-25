import type { Metadata, Viewport } from "next"
import { Geist_Mono, Manrope } from "next/font/google"
import { Analytics } from "@vercel/analytics/next"

import "@workspace/ui/globals.css"
import "./relay.css"
import { OverlayScrollbar } from "@/components/overlay-scrollbar"
import { SmoothScrollProvider } from "@/components/smooth-scroll-provider"
import { SITE } from "@/lib/site"
import { cn } from "@workspace/ui/lib/utils"

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-sans",
  display: "swap",
})

const fontMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
})

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
}

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: `${SITE.name} — ${SITE.tagline}`,
    template: `%s · ${SITE.name}`,
  },
  description: SITE.description,
  applicationName: SITE.name,
  category: "technology",
  keywords: [
    "Relay",
    "private messaging",
    "self-hosted messaging",
    "open source chat",
    "end-to-end encrypted messaging",
    "LAN messaging app",
    "Tailscale messaging",
    "self-hosted chat server",
    "free messaging app",
    "MIT licensed",
    "messages moving between devices",
  ],
  authors: [{ name: SITE.author, url: SITE.github }],
  creator: SITE.author,
  publisher: SITE.name,
  alternates: {
    canonical: SITE.urlWithSlash,
  },
  openGraph: {
    type: "website",
    url: SITE.urlWithSlash,
    siteName: SITE.name,
    title: `${SITE.name} — ${SITE.tagline}`,
    description: SITE.shortDescription,
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: `${SITE.name} — ${SITE.tagline}`,
    description: SITE.shortDescription,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  verification: {
    google: "Cb7wkgRki51B-WMG6kwVpetvAJBeWCMtU41zbmmF830",
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="en"
      dir="ltr"
      className={cn("dark antialiased", fontMono.variable, manrope.variable)}
    >
      <body className="min-h-svh bg-black font-sans text-foreground selection:bg-primary selection:text-primary-foreground">
        <SmoothScrollProvider>
          {children}
          <OverlayScrollbar />
        </SmoothScrollProvider>
        <Analytics />
      </body>
    </html>
  )
}

import type { Metadata, Viewport } from "next";
import { Geist_Mono, Manrope } from "next/font/google";

import "@workspace/ui/globals.css";
import "./relay.css";
import { AppProviders } from "@/components/app-providers";
import { cn } from "@workspace/ui/lib/utils";

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-sans",
  display: "swap",
});

const fontMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: {
    default: "Relay Server — Admin Console",
    template: "%s · Relay Server",
  },
  description:
    "Self-hosted Relay server API, authentication, and administrator console.",
  applicationName: "Relay Server",
  robots: {
    index: false,
    follow: false,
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
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      dir="ltr"
      suppressHydrationWarning
      className={cn("dark antialiased", fontMono.variable, manrope.variable)}
    >
      <body className="min-h-svh bg-black font-sans text-foreground selection:bg-primary selection:text-primary-foreground">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}

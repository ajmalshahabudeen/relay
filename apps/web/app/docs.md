# `apps/web/app` Documentation

This directory holds the Next.js App Router entry files, styles, metadata routes, and social image generators for the Relay web landing page.

## Files

- `layout.tsx`
  - **Purpose**: Root App Router layout permanently locked to pure-black dark mode (`<html className="dark">`), loading `Manrope` (weights 400–800) and `Geist_Mono`, importing `@workspace/ui/globals.css` and `./relay.css`, exporting full SEO metadata (preserving `verification.google`), wrapping children in `SmoothScrollProvider` + `OverlayScrollbar`, and keeping Vercel `<Analytics />` for the landing page.
  - **How it was created**: Scaffolded in the initial commit (`141ced2`), updated in `86453d4` for Google site verification and Vercel Analytics, and rewritten on 2026-12-25 for the pure-black Relay landing page without a theme toggle.
- `relay.css`
  - **Purpose**: Scoped pure-black theme overrides (`#000000` canvas, `#A5FB2A` primary matching `logo.png`, `#0E0F13` primary-foreground for 15.8:1 contrast), hidden native scrollbars, Lenis base styles, `.relay-outline-text` hollow monumental stroke typography, and `.relay-glass` / `.relay-glass-subtle` / `.relay-glass-deep` translucent blur utilities (`-webkit-backdrop-filter` ordered before `backdrop-filter` so LightningCSS retains both).
  - **How it was created**: Created on 2026-12-25 alongside the Relay landing page; updated on 2026-12-25 to fix LightningCSS stripping standard `backdrop-filter`, add `.relay-glass-deep`, and strengthen blur/tint readability.
- `page.tsx`
  - **Purpose**: Server Component route (`/`) injecting escaped JSON-LD structured data (`WebSite`, `SoftwareApplication`, `FAQPage`) and rendering `<LandingPage />`.
  - **How it was created**: Scaffolded in `141ced2` and replaced on 2026-12-25 with the Relay landing page entry.
- `not-found.tsx`
  - **Purpose**: Detached rounded pure-black 404 page with oversized `404` backdrop typography and a link back to `/`.
  - **How it was created**: Created on 2026-12-25.
- `sitemap.ts`
  - **Purpose**: Next.js `MetadataRoute.Sitemap` route emitting `/sitemap.xml` for `https://relay-messaging.vercel.app/` with static `lastModified`.
  - **How it was created**: Created on 2026-12-25.
- `robots.ts`
  - **Purpose**: Next.js `MetadataRoute.Robots` route emitting `/robots.txt` pointing to the sitemap and canonical host.
  - **How it was created**: Created on 2026-12-25.
- `manifest.ts`
  - **Purpose**: Next.js `MetadataRoute.Manifest` route emitting `/manifest.webmanifest` referencing existing PNG icons and pure-black theme colors.
  - **How it was created**: Created on 2026-12-25.
- `opengraph-image.tsx`
  - **Purpose**: Statically rendered 1200×630 Open Graph PNG (`next/og` `ImageResponse`) embedding `public/logo.png` on a detached rounded dark canvas with lime CTA chip.
  - **How it was created**: Created on 2026-12-25.
- `twitter-image.tsx`
  - **Purpose**: Statically rendered 1200×630 Twitter summary large image matching the Open Graph card.
  - **How it was created**: Created on 2026-12-25.
- `favicon.ico`
  - **Purpose**: Browser favicon served for the `web` app.
  - **How it was created**: Scaffolded as part of the initial repository commit (`141ced2`).
- `docs.md`
  - **Purpose**: Documents the files in `apps/web/app`, their roles, and their origin.
  - **How it was created**: Created on 2026-12-25 and updated with the Relay landing page and SEO files.

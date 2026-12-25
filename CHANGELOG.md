# Changelog

All notable changes to Relay will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) once public releases begin.

## [Unreleased]

### Added

- Public landing page (`apps/web`) with pure-black detached rounded layout, Lenis inertia scrolling, detached overlay scrollbar, GSAP/Motion parallax, and interactive LAN / Tailscale / Cloud route previews.
- SEO infrastructure: `sitemap.ts`, `robots.ts`, `manifest.ts`, Open Graph & Twitter image generation, JSON-LD structured data, `llms.txt`, `llms-full.txt`, `humans.txt`, and `/.well-known/security.txt`.
- Open-source governance files: `LICENSE` (MIT), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, `MAINTAINERS.md`, and `.github/` templates.
- Cross-platform Expo client scaffold (`apps/relay`) with Relay brand icons and splash screen assets.
- Shared shadcn/ui component library (`packages/ui`) using `aria-luma`, React Aria Components, and Tailwind CSS v4.

### Coming Soon

- Android client app
- iOS client app
- Desktop client app (macOS, Windows, Linux)
- Self-hosted Relay server (LAN, Tailscale, and cloud deployment)

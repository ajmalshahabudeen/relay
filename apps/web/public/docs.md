# `apps/web/public` Documentation

Static public assets, icons, crawler guides, and RFC 9116 security contact metadata served from `/`.

## Files

- `logo.png` — Primary 2000×2000 Relay app icon (lime `#A5FB2A` squircle with dark `#0E0F13` R-envelope mark). Created in prior repo setup.
- `android-chrome-192x192.png`, `android-chrome-512x512.png`, `apple-touch-icon.png`, `favicon-16x16.png`, `favicon-32x32.png`, `favicon.ico` — Pre-generated platform icon assets referenced by `app/layout.tsx` and `app/manifest.ts`.
- `llms.txt`
  - **Purpose**: Concise machine-readable project summary for LLM/AI crawlers.
  - **How it was created**: Created on 2026-12-25.
- `llms-full.txt`
  - **Purpose**: Extended structured reference covering Relay hosting modes, coming-soon status, privacy model (noting Vercel Web Analytics on the landing site vs zero analytics inside Relay apps/server), and repository governance files.
  - **How it was created**: Created on 2026-12-25.
- `humans.txt`
  - **Purpose**: Plain-text maintainer and stack credits.
  - **How it was created**: Created on 2026-12-25.
- `.well-known/security.txt`
  - **Purpose**: RFC 9116 security vulnerability disclosure contact file pointing to `ajmalshahabudeen@gmail.com` and GitHub Security Advisories.
  - **How it was created**: Created on 2026-12-25.
- `docs.md`
  - **Purpose**: Documents the files in `apps/web/public`, their roles, and their origin.
  - **How it was created**: Created on 2026-12-25.

# `apps/web/app` Documentation

This directory holds the Next.js App Router entry files for the `web` app.

## Files

- `layout.tsx`
  - **Purpose**: Root App Router layout. Loads the `Manrope` and `Geist_Mono` Google Fonts (exposing `--font-sans` and `--font-mono`), imports `@workspace/ui/globals.css`, exports static `metadata` with Google site verification (`verification.google`), and wraps page content in `ThemeProvider`.
  - **How it was created**: Scaffolded as part of the initial repository commit (`141ced2`). Updated on 2026-12-25 to import `type { Metadata }` from `"next"` and export `metadata.verification.google` (`Cb7wkgRki51B-WMG6kwVpetvAJBeWCMtU41zbmmF830`) so Next.js renders `<meta name="google-site-verification" content="Cb7wkgRki51B-WMG6kwVpetvAJBeWCMtU41zbmmF830" />`.
- `page.tsx`
  - **Purpose**: Default home page route (`/`) displaying the starter "Project ready!" message, a `Button` from `@workspace/ui/components/button`, and a dark-mode toggle hint.
  - **How it was created**: Scaffolded as part of the initial repository commit (`141ced2`).
- `favicon.ico`
  - **Purpose**: Browser favicon served for the `web` app.
  - **How it was created**: Scaffolded as part of the initial repository commit (`141ced2`).
- `docs.md`
  - **Purpose**: Documents the files in `apps/web/app`, their roles, and their origin.
  - **How it was created**: Created on 2026-12-25 while updating `layout.tsx`.

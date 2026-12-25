# `apps/web/components` Documentation

Client UI components powering the Relay landing page, smooth inertia scrolling, detached overlay scrollbar, and section choreography.

## Files

- `smooth-scroll-provider.tsx`
  - **Purpose**: Initializes Lenis smooth wheel inertia scrolling (respecting `prefers-reduced-motion`), syncs Lenis with GSAP `ScrollTrigger` via `gsap.ticker`, prevents hijacking inside React Aria dialogs (`[data-slot="dialog-content"]`), and provides `useSmoothScroll()` context for anchor navigation and the overlay scrollbar.
  - **How it was created**: Created on 2026-12-25.
- `overlay-scrollbar.tsx`
  - **Purpose**: Renders a detached, zero-background custom overlay scrollbar pill thumb on the right edge (`md+`), sized and positioned via GPU `translate3d` synced to Lenis/native scroll with pointer dragging, invisible track click-to-jump, idle fade-out, and lime hover/active state.
  - **How it was created**: Created on 2026-12-25.
- `site-header.tsx`
  - **Purpose**: Compact detached floating translucent blurred pill navbar (`fixed inset-x-0 top-3..6`, offset down via `translate-y-3 sm:translate-y-4` while at the hero top so top borders never align, then gliding smoothly back up to `translate-y-0` on scroll with a slight delay and `cubic-bezier(0.22,1,0.36,1)` easing; centered `max-w-3xl` pill with `px-7 sm:px-10 lg:px-0` inset cleanly inside the hero panel borders on mobile/tablet; switching from `.relay-glass-subtle` at top to `.relay-glass-deep` on scroll for readability) with Relay logo, 4 section anchors, GitHub `LinkButton`, frosted `@workspace/ui` `Dialog` for coming-soon release links & email contact, and a detached frosted mobile menu drawer.
  - **How it was created**: Created on 2026-12-25; updated on 2026-12-25 to use `.relay-glass-deep`, remove the near-opaque dialog override, brighten nav link contrast, size the header as a compact centered `max-w-3xl` floating pill, animate top offset on scroll down, and widen mobile/tablet side insets (`px-7 sm:px-10 lg:px-0`) so the header never touches the hero panel side borders.
- `hero-section.tsx`
  - **Purpose**: Full-viewport detached rounded hero island featuring monumental parallax `RELAY` and `E2EE` background typography, the `Messages moving between devices` `<h1>`, smooth-scroll CTA, GitHub button, and an interactive translucent blurred message-flow preview built with `@workspace/ui` `Tabs`, `Message`, `Bubble`, and `Kbd`.
  - **How it was created**: Created on 2026-12-25.
- `parallax-rail.tsx`
  - **Purpose**: Detached rounded obsidian band with two colossal opposing horizontal typography rows scrubbed by vertical scroll via GSAP `ScrollTrigger` (`matchMedia` respects reduced motion).
  - **How it was created**: Created on 2026-12-25.
- `network-section.tsx`
  - **Purpose**: Detached rounded network architecture island with monumental parallax `OWN` backdrop, `@workspace/ui` `Tabs` switching Private LAN / Tailscale / Cloud, a crisp 3-node topology diagram, and an illustrative `relay.env` snippet rendered with `@workspace/ui` `CodeBlock`.
  - **How it was created**: Created on 2026-12-25.
- `apps-showcase.tsx`
  - **Purpose**: Scroll-driven horizontal showcase on desktop (`lg:sticky` detached island with `SOON` parallax backdrop, measured `ResizeObserver` track shift, and lime scroll progress bar) and a native horizontal snap strip on mobile/tablet displaying Android, iOS, Desktop, and Server as coming soon plus a GitHub end-cap card.
  - **How it was created**: Created on 2026-12-25.
- `privacy-section.tsx`
  - **Purpose**: Asymmetric typographic bento with a solid lime `#A5FB2A` `Free forever. No catch.` anchor card and parallax-offset frosted translucent glass panels (`.relay-glass` and `.relay-glass-subtle`) covering end-to-end encryption, zero in-app analytics, and open-source transparency, layered over monumental `FREE` type.
  - **How it was created**: Created on 2026-12-25; updated on 2026-12-25 so all right-stack panels use translucent blurred surfaces over the `FREE` backdrop.
- `faq-footer-section.tsx`
  - **Purpose**: Exports `FaqSection` (minimal `@workspace/ui` `Accordion` FAQ over `ASK` parallax type) and `FooterIsland` (detached rounded footer with real links to repository governance files, contact email, and monumental cropped `RELAY` wordmark).
  - **How it was created**: Created on 2026-12-25.
- `landing-page.tsx`
  - **Purpose**: Client shell wrapping all detached landing sections and `SiteHeader` inside `<MotionConfig reducedMotion="user">` with consistent outer gutters and pure-black spacing.
  - **How it was created**: Created on 2026-12-25.
- `theme-provider.tsx`
  - **Purpose**: Legacy starter `next-themes` provider with `d` dark-mode hotkey; currently unused on the locked pure-black landing page.
  - **How it was created**: Scaffolded as part of the initial repository commit (`141ced2`).
- `docs.md`
  - **Purpose**: Documents the files in `apps/web/components`, their roles, and their origin.
  - **How it was created**: Created on 2026-12-25.

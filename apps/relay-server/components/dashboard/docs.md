# `apps/relay-server/components/dashboard` Documentation

Layout shell components for the protected Relay Server administrator console.

## Files & Purposes

- `dashboard-shell.tsx`: Detached pure-black sidebar island, mobile `Sheet` drawer, sticky `.relay-glass-deep` top bar with `ADMIN` badge and `@workspace/ui` `DropdownMenu` account menu, working sign-out flow (`authClient.signOut()`), diagnostic probe links (`/api/health`, `/api/ready`), and subtle `motion` main-panel entrance. Created manually on 2026-12-25.

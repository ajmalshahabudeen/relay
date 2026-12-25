# `apps/relay-server/components/dashboard` Documentation

Layout shell components for the protected Relay Server administrator console.

## Files & Purposes

- `dashboard-shell.tsx`: Minimal detached pure-black sidebar, mobile `Sheet` drawer, sticky `.relay-glass-deep` header with account dropdown, and `motion` entrance. Sign-out uses `window.location.replace("/login")` to clear client Router Cache and state, plus `pathname`/`user.id` and `pageshow` resets so the sign-out spinner never gets stuck after logging back in. Updated on 2026-12-25.

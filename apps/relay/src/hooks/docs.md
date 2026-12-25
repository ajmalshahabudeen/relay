# `apps/relay/src/hooks`

Reusable React hooks for platform-safe incoming share handling and theming.

## Files

- `use-incoming-share-safe.ts` — Native re-export of `useIncomingShare` from `expo-sharing`. Created on 2026-12-25.
- `use-incoming-share-safe.web.ts` — Inert web fallback returning empty share payloads without throwing (since `expo-sharing`'s web module throws on `getSharedPayloads()`). Created on 2026-12-25.
- `use-color-scheme.ts` / `use-color-scheme.web.ts` / `use-theme.ts` — Starter theme and color-scheme hooks retained from the Expo template.

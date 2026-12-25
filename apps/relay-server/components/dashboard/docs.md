# `apps/relay-server/components/dashboard` Documentation

Client components for the protected Relay Server administrator console, including realtime WebSocket state, signal indicator popover, Users Data Table, and Storage provider manager.

## Files & Subfolders

- `dashboard-shell.tsx`: Detached pure-black sidebar (`Overview`, `Users`, `Storage`), mobile `Sheet` drawer, sticky `.relay-glass-deep` header with `<SignalIndicator />` next to the account dropdown, `<RealtimeProvider>` wrapper, and `motion` entrance. Sign-out uses `window.location.replace("/login")` to prevent stuck spinner state. Updated on 2026-12-25.
- `realtime-provider.tsx`: React context wrapping `partysocket` auto-reconnecting WebSocket client authenticated via single-use `/api/ws-ticket` tokens; measures RTT ping/average/jitter every 3 seconds, tracks DB/Redis/PubSub/LISTEN health telemetry, and exposes `subscribe()` for live event syncing. Created manually on 2026-12-25.
- `signal-indicator.tsx`: Compact header trigger showing 4 latency-colored signal bars and `tabular-nums` ping ms next to the user dropdown; opens `@workspace/ui/components/popover` with latency sparkline, endpoint copy, client IP, connection ID, DB/Redis status, sync indicators, and Ping/Reconnect buttons. Created manually on 2026-12-25.
- `users/`: TanStack Table v9 + React Aria `<Table>` Users Data Table (`users-table-features.ts`, `users-view.tsx`, `create-user-dialog.tsx`, `user-details-dialog.tsx`). Created manually on 2026-12-25.
- `storage/`: Unlimited multi-provider storage UI (`storage-view.tsx`, `connect-storage-dialog.tsx`, `telegram-channel-dialog.tsx`, `bucket-objects-dialog.tsx`). Created manually on 2026-12-25.

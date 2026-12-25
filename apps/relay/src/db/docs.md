# `apps/relay/src/db`

Local offline-first persistence layer for Relay.

## Files

- `schema.ts` — Versioned SQLite DDL (`kv_settings`, `users_cache`, `conversations`, `messages`, `outbox`, `status_updates`, `call_logs`, `sync_state`) plus shared `RelayDatabaseAdapter` interface. Created on 2026-12-25.
- `database.ts` — Native `expo-sqlite` implementation with WAL mode, foreign keys, `user_version` migrations inside transactions, promise-chain serialized write/transaction queue (preventing overlapping `BEGIN`/`COMMIT` errors during concurrent `refreshAll()` and WebSocket updates), indexed queries, local search, and outbox queue. Updated on 2026-12-25.
- `database.web.ts` — Web `localStorage`-backed adapter implementing the exact same async interface so Expo Web runs smoothly without requiring COOP/COEP headers for `wa-sqlite`. Created on 2026-12-25.

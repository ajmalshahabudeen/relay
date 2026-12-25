# `apps/relay/src/db`

Local offline-first persistence layer for Relay.

## Files

- `schema.ts` — Versioned SQLite DDL (`kv_settings`, `users_cache`, `conversations`, `messages`, `outbox`, `status_updates`, `call_logs`, `sync_state`) plus shared `RelayDatabaseAdapter` interface (including `getMessagesPage` for latest-first pagination, bulk `markMessagesDeletedForMe`, and `markStatusViewed`). Updated on 2026-12-25.
- `database.ts` — Native `expo-sqlite` implementation with WAL mode, foreign keys, `user_version` migrations inside transactions, promise-chain serialized write/transaction queue, latest-first `getMessagesPage()` cursor paging, bulk delete-for-me transaction, status-viewed persistence, indexed queries, local search, and outbox queue. Updated on 2026-12-25.
- `database.web.ts` — Web `localStorage`-backed adapter implementing the exact same async interface (including latest-first `getMessagesPage()`, bulk delete-for-me, and status-viewed persistence) so Expo Web runs smoothly without requiring COOP/COEP headers for `wa-sqlite`. Updated on 2026-12-25.

# `apps/relay-server/components/dashboard/users` Documentation

User management UI built with TanStack Table v9 and `@workspace/ui` React Aria `<Table>` components following `https://ui.shadcn.com/docs/components/aria/data-table`.

## Files & Purposes

- `users-table-features.ts`: Declares TanStack Table v9 `tableFeatures()` (`columnFilteringFeature`, `columnVisibilityFeature`, `rowPaginationFeature`, `rowSelectionFeature`, `rowSortingFeature`, row models, filter/sort functions) and exports `UsersTableFeatures`. Created manually on 2026-12-25.
- `users-view.tsx`: Interactive Aria Data Table with live WebSocket sync (`users.changed`, `sessions.changed`), clickable user profile photo lightbox preview, summary counts, multi-field search (handles username-only users with synthetic emails), role/status/account-mode filters, column visibility toggles, row selection, sorting, pagination, and role/approve/suspend/delete actions. Updated on 2026-12-25.
- `create-user-dialog.tsx`: `react-hook-form` + Zod dialog creating either email+password or username-only+password accounts with `admin` or `user` role. Created manually on 2026-12-25.
- `user-details-dialog.tsx`: Dialog loading and displaying user profile photo (with click-to-enlarge preview), metadata, identity mode, linked providers, passkey count, and active sessions from `GET /api/admin/users/[id]`. Updated on 2026-12-25.

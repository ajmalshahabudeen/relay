# `packages/db` (`@workspace/db`) Documentation

Shared Prisma 7 + PostgreSQL client package connected to the Relay Docker PostgreSQL database (`postgres:5432` inside Kiri Compose `relay-net`).

## Files & Purposes

- `package.json`: Defines Prisma 7 CLI scripts (`db:generate`, `db:push`, `db:pull`, `db:studio`, `auth:generate`) running Prisma via `node ./node_modules/prisma/build/index.js --config prisma7.config.ts` to avoid Windows Bun schema-engine crashes.
- `prisma7.config.ts`: Prisma 7 config loading `.env` and targeting `prisma/schema.prisma`.
- `prisma/schema.prisma`: PostgreSQL `public` schema defining Better Auth tables (`User` extended with `age`, `bio`, `lastSeenAt`, `privacyLastSeen`, `privacyReadReceipts`, `privacyTyping`; `Session`, `Account`, `Verification`, `Passkey`, `Organization`, `Member`, `Invitation`, `TwoFactor`), `StorageProvider`, `RelayFile`, `PushDevice` (per-user/device push endpoints supporting `relay_local`, `unifiedpush`/ntfy, `expo`, `fcm`, `apns`, `webpush` with `hidePreview` and health tracking), and private messenger models (`Conversation`, `ConversationMember`, `Message` with client-ID idempotency + ordered `seq`, `MessageEvent` cursor log, `MessageReaction`, `MessageReceipt`, `UserBlock`, `StatusUpdate`, `CallRecord`). Updated on 2026-12-25.
- `index.ts`: Exports singleton `prisma` (`PrismaClient` with `PrismaPg` adapter and build-time fallback URL `postgresql://relay:relay@postgres:5432/relay?schema=public`).
- `generated/prisma/`: Auto-generated Prisma 7 TypeScript client output (rebuilt via `bun --cwd packages/db run db:generate` and inside Docker builder stage).
- `.env` / `.env.example`: Local `.env` (untouched) and placeholder template targeting `postgres:5432/relay` and `http://localhost:38490`.

# `packages/mail` (`@workspace/mail`) Documentation

Shared Nodemailer + React Email package for Relay transactional notifications (OTP codes, password resets, organization/workspace invites, and communications).

## Files & Purposes

- `package.json`: Package manifest depending on `nodemailer`, `@react-email/components`, `dotenv`, and `react`.
- `index.ts`: Creates Nodemailer SMTP transport strictly from `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` environment variables and exports `sendEmail()`.
- `render.ts`: Renders React Email JSX templates to static HTML via `react-dom/server`.
- `templates/forget-password.tsx`, `templates/org-invite.tsx`, `templates/workspace-invite.tsx`, `templates/communication.tsx`: Relay-branded email templates (`communication.tsx` default `unsubscribeUrl` updated to `http://localhost:38490/dashboard`).
- `.env` / `.env.example`: SMTP runtime credentials (local `.env` untouched) and placeholder-only template (`SMTP_FROM="Relay <noreply@example.com>"`).

# Contributing to Relay

Thank you for contributing to Relay — *Messages moving between devices*.

All contributions must follow the [Code of Conduct](CODE_OF_CONDUCT.md) and align with Relay's privacy-first design: self-hosted, encrypted, open source, and zero analytics or telemetry inside the Relay client apps and server.

## Prerequisites

- [Bun](https://bun.sh/) (`>= 1.3`) — this repository uses **Bun**, not `npm` or `yarn`.
- Node.js `>= 20.9.0`
- Git

## Getting Started

1. Fork and clone the repository:

   ```bash
   git clone https://github.com/ajmalshahabudeen/relay.git
   cd relay
   ```

2. Install dependencies:

   ```bash
   bun install
   ```

3. Run the web landing page in development:

   ```bash
   bun run dev --filter=web
   ```

## Repository Layout

- `apps/web` — Next.js landing page (`https://relay-messaging.vercel.app/`).
- `apps/relay` — Cross-platform mobile/desktop client scaffold (Expo).
- `packages/ui` — Shared shadcn/ui component package (`aria-luma`, React Aria Components, Tailwind CSS v4).
- `packages/eslint-config` — Shared ESLint configuration.
- `packages/typescript-config` — Shared TypeScript configuration.

## Adding UI Components

Add shared shadcn/ui components into `packages/ui` using Bun:

```bash
bunx shadcn@latest add <component> -c apps/web
```

Import them via `@workspace/ui/components/<component>`.

## Quality Checks

Before opening a pull request, run linting, typechecking, and build for the affected workspace:

```bash
bun run lint --filter=web
bun run typecheck --filter=web
bun run build --filter=web
```

## Pull Requests

- Keep changes focused and small.
- Do not introduce tracking, telemetry, or analytics into Relay client apps or self-hosted server code.
- Update the relevant `docs.md` file when adding, removing, or substantially changing source files in a main code folder.
- Never commit secrets, keys, or `.env` files.
- Use clear commit messages and fill out the pull request template.

## Reporting Bugs & Suggesting Features

- Bugs: open an issue using the **Bug report** template.
- Ideas: open an issue using the **Feature request** template.
- Security issues: **do not** open a public issue — follow [SECURITY.md](SECURITY.md).

## Contact

Questions? Email [ajmalshahabudeen@gmail.com](mailto:ajmalshahabudeen@gmail.com).

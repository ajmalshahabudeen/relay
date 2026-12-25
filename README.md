# Relay

> Messages moving between devices.

Relay is a free, open-source, self-hosted private messaging platform. Run your own server on a **private LAN**, a **Tailscale mesh**, or a **cloud host** you control, and connect with client apps for **Android**, **iOS**, and **Desktop**.

- **Website**: [relay-messaging.vercel.app](https://relay-messaging.vercel.app/)
- **Source**: [github.com/ajmalshahabudeen/relay](https://github.com/ajmalshahabudeen/relay)
- **Contact**: [ajmalshahabudeen@gmail.com](mailto:ajmalshahabudeen@gmail.com)
- **License**: [MIT](LICENSE)

## Status

All client apps and the self-hosted relay server are currently **under construction (coming soon)**:

- Android — Coming soon
- iOS — Coming soon
- Desktop (macOS, Windows, Linux) — Coming soon
- Self-hosted Server — Coming soon

## Why Relay

- **Self-hosted**: LAN, Tailscale, or your own VPS.
- **End-to-end encrypted**: Keys stay on your devices.
- **Zero in-app analytics**: No ads, telemetry, or tracking inside Relay apps and server.
- **Free forever**: MIT licensed open source with no paid tiers.

## Monorepo Structure

```text
apps/
  web/        Next.js landing page (pure-black detached UI, Lenis, GSAP, Motion)
  relay/      Cross-platform client scaffold (Expo)
packages/
  ui/         Shared shadcn/ui component library (aria-luma, React Aria, Tailwind v4)
  eslint-config/
  typescript-config/
```

## Development

This repository uses **Bun** and **Turborepo**.

```bash
bun install
bun run dev --filter=web
bun run lint --filter=web
bun run build --filter=web
```

To add shared shadcn/ui components into `packages/ui`:

```bash
bunx shadcn@latest add <component> -c apps/web
```

## Community & Policies

- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [Support](SUPPORT.md)
- [Changelog](CHANGELOG.md)
- [Maintainers](MAINTAINERS.md)
- [License (MIT)](LICENSE)

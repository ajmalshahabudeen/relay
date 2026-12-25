export const SITE = {
  name: "Relay",
  tagline: "Messages moving between devices",
  description:
    "Relay is a free, open-source, self-hosted private messaging platform for LAN, Tailscale, and cloud networks. End-to-end encrypted, MIT licensed, and built with zero in-app analytics.",
  shortDescription:
    "Self-hosted encrypted messaging for private LAN, Tailscale, and cloud networks. Free forever and open source.",
  url: "https://relay-messaging.vercel.app",
  urlWithSlash: "https://relay-messaging.vercel.app/",
  github: "https://github.com/ajmalshahabudeen/relay",
  email: "ajmalshahabudeen@gmail.com",
  author: "Ajmal Shahabudeen",
  license: "MIT",
  repoLinks: {
    source: "https://github.com/ajmalshahabudeen/relay",
    issues: "https://github.com/ajmalshahabudeen/relay/issues",
    releases: "https://github.com/ajmalshahabudeen/relay/releases",
    advisories: "https://github.com/ajmalshahabudeen/relay/security/advisories",
    license: "https://github.com/ajmalshahabudeen/relay/blob/main/LICENSE",
    contributing:
      "https://github.com/ajmalshahabudeen/relay/blob/main/CONTRIBUTING.md",
    security: "https://github.com/ajmalshahabudeen/relay/blob/main/SECURITY.md",
    codeOfConduct:
      "https://github.com/ajmalshahabudeen/relay/blob/main/CODE_OF_CONDUCT.md",
    support: "https://github.com/ajmalshahabudeen/relay/blob/main/SUPPORT.md",
  },
} as const

export const NAV_LINKS = [
  { label: "Network", href: "#network" },
  { label: "Apps", href: "#apps" },
  { label: "Privacy", href: "#privacy" },
  { label: "FAQ", href: "#faq" },
] as const

export type NetworkModeId = "lan" | "tailscale" | "cloud"

export interface NetworkMode {
  id: NetworkModeId
  label: string
  headline: string
  summary: string
  endpoint: string
  scope: string
  previewMessageFrom: string
  previewMessageTo: string
  previewBubble: string
  previewReply: string
  configTitle: string
  configSnippet: string
  nodes: readonly [
    { label: string; detail: string },
    { label: string; detail: string },
    { label: string; detail: string },
  ]
}

export const NETWORK_MODES: readonly NetworkMode[] = [
  {
    id: "lan",
    label: "Private LAN",
    headline: "Zero internet required.",
    summary: "Run Relay on a home box or office subnet. Traffic stays inside your walls.",
    endpoint: "192.168.1.40:8080",
    scope: "Local subnet",
    previewMessageFrom: "Phone · Wi-Fi",
    previewMessageTo: "Laptop · Ethernet",
    previewBubble: "Sent over home LAN. Never left the router.",
    previewReply: "Received directly via 192.168.1.40.",
    configTitle: "Example · relay.env (LAN)",
    configSnippet: `# Example configuration (server under construction)
RELAY_MODE=lan
RELAY_BIND=192.168.1.40:8080
RELAY_TLS=self-signed
RELAY_TELEMETRY=off`,
    nodes: [
      { label: "Phone", detail: "Android / iOS" },
      { label: "LAN Node", detail: "192.168.1.40" },
      { label: "Desktop", detail: "macOS / Win / Linux" },
    ],
  },
  {
    id: "tailscale",
    label: "Tailscale",
    headline: "Private across any distance.",
    summary: "Bind Relay to your tailnet. Reach every device with no open public ports.",
    endpoint: "relay.tailnet.ts.net",
    scope: "WireGuard mesh",
    previewMessageFrom: "Phone · Cellular",
    previewMessageTo: "Home Server · Tailnet",
    previewBubble: "Checking in over Tailscale mesh.",
    previewReply: "Routed privately. Zero exposed ports.",
    configTitle: "Example · relay.env (Tailscale)",
    configSnippet: `# Example configuration (server under construction)
RELAY_MODE=tailscale
RELAY_BIND=100.x.y.z:8080
RELAY_HOST=relay.tailnet.ts.net
RELAY_TELEMETRY=off`,
    nodes: [
      { label: "Phone", detail: "On tailnet" },
      { label: "Tailnet Node", detail: "relay.tailnet.ts.net" },
      { label: "Desktop", detail: "On tailnet" },
    ],
  },
  {
    id: "cloud",
    label: "Cloud",
    headline: "Your VPS. Your keys.",
    summary: "Deploy to any cloud server you rent. Relay only forwards encrypted payloads.",
    endpoint: "relay.yourdomain.com",
    scope: "Self-hosted TLS",
    previewMessageFrom: "Team Phone",
    previewMessageTo: "Cloud Node",
    previewBubble: "Ciphertext forwarded through our own VPS.",
    previewReply: "Decrypted only on target devices.",
    configTitle: "Example · relay.env (Cloud)",
    configSnippet: `# Example configuration (server under construction)
RELAY_MODE=cloud
RELAY_BIND=0.0.0.0:443
RELAY_HOST=relay.yourdomain.com
RELAY_TELEMETRY=off`,
    nodes: [
      { label: "Phone", detail: "E2EE client" },
      { label: "Your VPS", detail: "relay.yourdomain.com" },
      { label: "Desktop", detail: "E2EE client" },
    ],
  },
] as const

export interface PlatformItem {
  id: string
  index: string
  name: string
  subtitle: string
  status: string
  note: string
  icon: "android" | "ios" | "desktop" | "server"
  accent?: boolean
}

export const PLATFORM_ITEMS: readonly PlatformItem[] = [
  {
    id: "android",
    index: "01",
    name: "Android",
    subtitle: "Phone & tablet client",
    status: "Coming soon",
    note: "Under active construction. Links will appear here when ready.",
    icon: "android",
  },
  {
    id: "ios",
    index: "02",
    name: "iOS",
    subtitle: "iPhone & iPad client",
    status: "Coming soon",
    note: "Under active construction. Encrypted sync between your devices.",
    icon: "ios",
  },
  {
    id: "desktop",
    index: "03",
    name: "Desktop",
    subtitle: "macOS, Windows & Linux",
    status: "Coming soon",
    note: "Under active construction. Built for fast keyboard-first messaging.",
    icon: "desktop",
  },
  {
    id: "server",
    index: "04",
    name: "Server",
    subtitle: "Self-hosted relay node",
    status: "Coming soon",
    note: "Deploy on private LAN, Tailscale, or your own cloud host.",
    icon: "server",
    accent: true,
  },
] as const

export interface FaqEntry {
  id: string
  question: string
  answer: string
}

export const FAQ_ENTRIES: readonly FaqEntry[] = [
  {
    id: "launch",
    question: "When will the client apps be available?",
    answer:
      "Android, iOS, Desktop, and the self-hosted server are currently under construction. Releases will appear on this page and on GitHub as soon as they are ready.",
  },
  {
    id: "cloud",
    question: "Do I need a cloud server to use Relay?",
    answer:
      "No. You can run Relay on a private local LAN, inside a Tailscale mesh network, or on your own cloud server.",
  },
  {
    id: "privacy",
    question: "Does Relay track users or include analytics?",
    answer:
      "No. Relay's client apps and self-hosted server are designed with zero analytics, zero ads, and end-to-end encryption where only your devices hold the keys.",
  },
  {
    id: "pricing",
    question: "Is Relay free forever?",
    answer:
      "Yes. Relay is MIT licensed, open source, and free forever with no paid tiers or locked features.",
  },
  {
    id: "security",
    question: "How do I report a security vulnerability?",
    answer:
      "Email ajmalshahabudeen@gmail.com or open a private GitHub Security Advisory. Do not disclose vulnerabilities in public issues.",
  },
] as const

# Relay Mobile & Client — Recommended Next Steps (`todo-file.md`)

Everything requested for the initial Relay client milestone is now wired in `apps/relay` with matching additive backend support in `apps/relay-server`, `packages/db`, and `packages/auth`.

Use this checklist **after testing and confirming the current build works end-to-end on your private network**.

---

## 1. Security & Encryption (Critical Before Real Private Messaging)
> **Current status:** Messages, attachments, and call signaling travel over the configured transport with scoped server-side membership checks. **End-to-end encryption (E2EE) is NOT yet active** — never claim E2EE or use this build for sensitive production messages until an independently reviewed protocol is integrated.

- [ ] Select and have a qualified reviewer validate an established E2EE protocol library (**Signal Double Ratchet / libsignal** for 1:1 and **MLS / OpenMLS** for groups).
- [ ] Move client authentication back to **invite-only / admin approval** by default (or add a toggle `ALLOW_MOBILE_SELF_SIGNUP=false` in `packages/auth/auth.ts`) to match `specs.txt` section 1 if you do not want open LAN sign-up.
- [ ] Replace plain `expo-sqlite` with **SQLCipher** (`useSQLCipher: true` plugin option in `app.json`, requires native dev build) and store the DB passphrase in `expo-secure-store` (Keychain/Keystore).
- [ ] Enable **TLS / HTTPS + WSS** on your private network (reverse proxy with internal CA / Tailscale / WireGuard / Caddy) so tokens and traffic are never sent in cleartext over Wi-Fi.
- [ ] Add Android `usesCleartextTraffic` strictly for dev/LAN profiles only (`expo-build-properties`), disabling cleartext in release builds.
- [ ] Implement client-side file E2EE (**XChaCha20-Poly1305** / **AES-256-GCM**) wired to `apps/relay-server`'s existing `/internal/media/**` spool + smart router + 60-day auto-delete / ACK delete pipeline (see `apps/relay-server/TODO.md`).
- [ ] Add **device identity verification** (safety numbers / scannable real QR) and identity-change warning banners inside `chat/info/[id].tsx`.
- [ ] Exclude sensitive chat thumbnails, local caches, and SQLite DB from OS cloud backups (iCloud / Android Auto Backup).

---

## 2. Media, Voice Notes & File Attachments (Real Cloud Pipeline)
- [ ] Add public authenticated client endpoints (using Better Auth token + short-lived upload/download tickets, never exposing `OPS_API_TOKEN`) for:
  - `POST /api/client/media/upload` (streaming ciphertext into FastAPI `/internal/media/upload`)
  - `GET /api/client/media/[fileId]/download`
  - `POST /api/client/media/[fileId]/ack` (triggers Condition 2 cloud auto-delete once saved locally)
  - `POST /api/client/media/heartbeat` (resets 60-day inactivity clock)
- [ ] Wire real microphone recording & playback in `src/app/chat/[id].tsx` using `expo-audio` (`useAudioRecorder`, `useAudioPlayer`, real amplitude metering waveform, real `1× / 1.5× / 2×` `playbackRate`, pause/resume, cancel).
- [ ] Add bounded local media cache manager using `expo-file-system` (size cap, LRU eviction, thumbnail generation, upload/download progress bars, resume/retry for flaky Wi-Fi).
- [ ] Add multi-attachment selection, full-screen image/video lightbox viewer, and encrypted GIF/sticker pack support.
- [ ] Add client-side **disappearing message sweeper** deleting expired rows locally and pruning attachments on timer tick.

---

## 3. Real-Time WebRTC Calls & Notifications (Native Dev Build)
- [ ] Switch from Expo Go to a **development build** (`bunx expo prebuild` / `eas build --profile development`) to unlock:
  - `react-native-webrtc` for real peer-to-peer voice & video media (signaling is already wired over FastAPI `/ws` `call.signal`!)
  - Self-hosted **coturn** (STUN/TURN relay container inside `apps/relay-server/compose.yaml`) for NAT traversal across VLANs/mobile networks
  - **LiveKit** or **mediasoup** SFU for group calls, screen sharing, and call links
  - `expo-camera` / real QR scanning library (`qrcode-svg` or `react-native-qrcode-svg` + camera barcode scanner) to replace the deterministic SVG preview matrix in `src/components/qr-matrix.tsx`
- [ ] Wire background push notifications (`expo-notifications`, FCM / APNs) sending **generic wake-up payloads only** (no message bodies sent to push servers!), fetching actual content from `/api/client/sync` on open.
- [ ] Add native incoming call UX (CallKit on iOS, Telecom/ConnectionService on Android) and handle audio-route switching (earpiece, speaker, Bluetooth).
- [ ] Add call timeout (auto-mark `missed` after 45s ringing), busy detection, and network handoff (Wi-Fi ↔ cellular reconnect).

---

## 4. Chat UX Polish & Phase 4 Features (`specs.txt`)
- [ ] Add **multi-select message mode** (bulk forward, copy, star, delete for me/everyone).
- [ ] Add **forward message picker modal** listing recent conversations.
- [ ] Add **unread messages divider** inside `chat/[id].tsx` (`"X unread messages"`) and jump-to-quoted-message scroll highlighting.
- [ ] Add **true inverted paginated history** loading older pages via `beforeSeq` from both local SQLite and `/api/client/conversations/[id]/messages`.
- [ ] Add **local SQLite FTS5** full-text search index (fast instant search across 10k+ messages) + web `wa-sqlite` COOP/COEP headers if web SQLite is desired.
- [ ] Add **Status media** (photo/video status updates), viewer receipts list, status replies, and custom audience contact pickers (`selected` / `except`).
- [ ] Add **in-chat search**, **shared media gallery tabs** (`Media`, `Docs`, `Links`) inside `chat/info/[id].tsx`, and **group permissions editing** UI (`onlyAdminsEditInfo`, `onlyAdminsSend`, `onlyAdminsInvite`).
- [ ] Add keyboard shortcuts (`Ctrl/Cmd+K` search, `Enter` send / `Shift+Enter` newline) for web/tablet/desktop usage.
- [ ] Add **quiet hours** scheduling enforcement, **mention-only group alert** logic, **font size scaling** application across components, and **i18n / language** selector.
- [ ] Optional later: announcement channels, communities, broadcast lists, and explicit-consent expiring live location sharing.

---

## 5. Testing & Acceptance Verification Checklist (`specs.txt` §10)
- [ ] First-time auto network scanner discovers `relay-server` on port `38490` on real Wi-Fi LAN devices (iOS + Android + Web) AND manual IP fallback connects cleanly when port scan misses.
- [ ] Single-field registration flow (`username`, `full name`, `age`, `password`, `confirm password`) creates user on PostgreSQL (`relay-server`) and saves session securely in `expo-secure-store`.
- [ ] Single-field login flow signs in existing user and blocks banned/suspended accounts.
- [ ] Theme toggle in Settings switches live between **Device default**, **Light**, and **Dark**, persisting across app restart.
- [ ] Overlay blur renders smoothly across header, floating tab dock, composer, reaction menus, banners, and modals on iOS, Android 12+, and Web.
- [ ] Offline send queues in SQLite `outbox` and flushes on reconnect with **zero duplicates** (deduplicated by client message ID).
- [ ] Receipt transitions progress cleanly (`pending` → `sent` → `delivered` → `read`) respecting `privacyReadReceipts`.
- [ ] Typing indicator appears transiently via WebSocket and expires automatically after ~5s.
- [ ] Blocking a user prevents direct sends; removing a member revokes access to future events.
- [ ] Linked device revocation immediately invalidates that device's session.
- [ ] Server container restart reconnects WebSocket automatically with exponential backoff + jitter and catches up missed events via `/api/client/sync?afterSeq=...`.
- [ ] Restore / clear local cache cleanly re-hydrates from server without crashing.

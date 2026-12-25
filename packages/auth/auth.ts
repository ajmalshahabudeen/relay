import { timingSafeEqual } from "node:crypto"
import { prisma } from "@workspace/db"
import { sendEmail } from "@workspace/mail"
import { renderForgetPasswordEmail, renderOtpEmail } from "@workspace/mail/render"
import { expo } from "@better-auth/expo"
import { passkey } from "@better-auth/passkey"
import { betterAuth } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import {
  APIError,
  addOAuthServerContext,
  createAuthMiddleware,
  getOAuthState,
} from "better-auth/api"
import { nextCookies } from "better-auth/next-js"
import {
  admin,
  emailOTP,
  haveIBeenPwned,
  lastLoginMethod,
  organization,
  twoFactor,
  username,
} from "better-auth/plugins"

const BOOTSTRAP_LOCK_KEY = BigInt("7429183042")

function safeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isValidSetupToken(headers?: Headers | null): boolean {
  const expected = process.env.ADMIN_SETUP_TOKEN?.trim()
  if (!expected) return true
  const provided = headers?.get("x-relay-setup-token")?.trim() ?? ""
  if (!provided) return false
  return safeTokenEquals(provided, expected)
}

function hasGoogleOAuthConfigured(): boolean {
  return (
    Boolean(process.env.GOOGLE_CLIENT_ID?.trim()) &&
    Boolean(process.env.GOOGLE_CLIENT_SECRET?.trim())
  )
}

const hasGoogleOAuth = hasGoogleOAuthConfigured()

const adminPort = process.env.PORT || process.env.ADMIN_PORT || "38490"
const adminUrl = process.env.BETTER_AUTH_URL?.trim()

const configuredAllowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .flatMap((entry) => {
    try {
      return [new URL(entry).origin]
    } catch {
      return []
    }
  })

const rfc1918LanHosts = [
  `10.*.*.*:${adminPort}`,
  `192.168.*.*:${adminPort}`,
  ...Array.from({ length: 16 }, (_, idx) => `172.${16 + idx}.*.*:${adminPort}`),
  `100.*.*.*:${adminPort}`,
  `*.local:${adminPort}`,
]

const tailscaleAndPublicHosts = [
  ...configuredAllowedOrigins.map((origin) => new URL(origin).host),
]

const webTrustedOrigins = [
  `http://localhost:${adminPort}`,
  `http://127.0.0.1:${adminPort}`,
  "http://*.kiri.local",
  "https://*.kiri.local",
  ...configuredAllowedOrigins,
  ...(adminUrl ? [new URL(adminUrl).origin] : []),
]

const lanTrustedOrigins = [
  ...rfc1918LanHosts.map((host) => `http://${host}`),
  ...rfc1918LanHosts.map((host) => `https://${host}`),
]

const mobileTrustedOrigins = [
  "relay://",
  "relay://**",
  "exp://",
  "exp://**",
  "exps://**",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://192.168.*.*:8081",
  "http://10.*.*.*:8081",
]

const trustedOrigins = [
  ...new Set([
    ...webTrustedOrigins,
    ...lanTrustedOrigins,
    ...mobileTrustedOrigins,
  ]),
]

const allowedHosts = [
  ...new Set([
    ...webTrustedOrigins.map((origin) => {
      try {
        return new URL(origin).host
      } catch {
        return origin.replace(/^https?:\/\//i, "")
      }
    }),
    `*.kiri.local:${adminPort}`,
    ...rfc1918LanHosts,
    ...tailscaleAndPublicHosts,
  ]),
]

function hasMobileHeaders(headers?: Headers | null): boolean {
  if (!headers) return false
  if (headers.get("x-relay-client") === "mobile") {
    return true
  }
  const expoOrigin = headers.get("expo-origin")?.trim().toLowerCase() ?? ""
  return (
    expoOrigin.startsWith("relay://") ||
    expoOrigin.startsWith("exp://") ||
    expoOrigin.startsWith("exps://")
  )
}

async function isMobileAuthContext(
  ctx?: { headers?: Headers | null } | null
): Promise<boolean> {
  if (hasMobileHeaders(ctx?.headers)) {
    return true
  }
  try {
    const oauthState = await getOAuthState<{
      serverContext?: { clientApp?: string }
    }>()
    return oauthState?.serverContext?.clientApp === "relay-mobile"
  } catch {
    return false
  }
}

export const auth = betterAuth({
  appName: "Relay",
  baseURL: {
    allowedHosts,
  },
  advanced: { trustedProxyHeaders: true },
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  user: {
    additionalFields: {
      age: {
        type: "number",
        required: false,
        input: true,
      },
      bio: {
        type: "string",
        required: false,
        input: true,
      },
      lastSeenAt: {
        type: "date",
        required: false,
        input: false,
      },
      privacyLastSeen: {
        type: "string",
        required: false,
        defaultValue: "everyone",
        input: true,
      },
      privacyReadReceipts: {
        type: "boolean",
        required: false,
        defaultValue: true,
        input: true,
      },
      privacyTyping: {
        type: "boolean",
        required: false,
        defaultValue: true,
        input: true,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    // Keep autoSignIn off so subsequent non-first admin web sign-ups stay pending approval.
    autoSignIn: false,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    resetPasswordTokenExpiresIn: 60 * 15,
    revokeSessionsOnPasswordReset: true,
    async sendResetPassword({ user, url }, request) {
      const dbUser = await prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, banned: true, name: true },
      })
      if (!dbUser || dbUser.banned) {
        return
      }
      const isMobile = hasMobileHeaders(request?.headers)
      if (!isMobile && dbUser.role !== "admin") {
        return
      }
      try {
        const html = await renderForgetPasswordEmail(
          dbUser.name || user.name || "Administrator",
          url
        )
        await sendEmail({
          to: user.email,
          subject: "Relay - Password Reset Request",
          html,
          text: `Reset your Relay password using this link (expires in 15 minutes): ${url}`,
        })
      } catch (err) {
        console.error("[auth] Failed to send password reset email:", err)
      }
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 60,
    customRules: {
      "/sign-in/email": { window: 60, max: 10 },
      "/sign-up/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 60, max: 5 },
      "/reset-password": { window: 60, max: 5 },
      "/two-factor/verify-otp": { window: 60, max: 5 },
      "/two-factor/verify-totp": { window: 60, max: 5 },
      "/email-otp/send-verification-otp": { window: 60, max: 5 },
    },
  },
  ...(hasGoogleOAuth
    ? {
        socialProviders: {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID as string,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
          },
        },
      }
    : {}),
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/social" && hasMobileHeaders(ctx.headers)) {
        await addOAuthServerContext({ clientApp: "relay-mobile" })
      }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user, ctx) => {
          if (ctx?.path?.startsWith("/admin/")) {
            return { data: user }
          }

          if (await isMobileAuthContext(ctx)) {
            return {
              data: {
                ...user,
                role: "user",
                banned: false,
                banReason: null,
              },
            }
          }

          const existingUsers = await prisma.user.count()
          if (existingUsers === 0) {
            // Only explicit email/password setup can claim the first admin account.
            // Web OAuth callbacks and OTP flows remain fail-closed even on an empty DB.
            if (ctx?.path !== "/sign-up/email") {
              return {
                data: {
                  ...user,
                  role: "user",
                  banned: true,
                  banReason: "Pending admin approval",
                  emailVerified: false,
                },
              }
            }
            if (!isValidSetupToken(ctx?.headers)) {
              throw new APIError("FORBIDDEN", {
                message: "Invalid or missing administrator setup token.",
              })
            }
            return {
              data: {
                ...user,
                role: "admin",
                banned: false,
                banReason: null,
                emailVerified: true,
              },
            }
          }

          return {
            data: {
              ...user,
              role: "user",
              banned: true,
              banReason: "Pending admin approval",
              emailVerified: false,
            },
          }
        },
        after: async (user, ctx) => {
          if (ctx?.path?.startsWith("/admin/") || user.role !== "admin") {
            return
          }
          // Serialize concurrent first-user sign-ups across processes via PostgreSQL advisory lock.
          await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_KEY})`
            const earliestUsers = await tx.user.findMany({
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              take: 1,
              select: { id: true },
            })
            const earliest = earliestUsers[0]
            if (!earliest || earliest.id !== user.id) {
              await tx.user.update({
                where: { id: user.id },
                data: {
                  role: "user",
                  banned: true,
                  banReason: "Pending admin approval",
                  emailVerified: false,
                },
              })
              await tx.session.deleteMany({
                where: { userId: user.id },
              })
            }
          })
        },
      },
    },
    session: {
      create: {
        before: async (session, ctx) => {
          const dbUser = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { role: true, banned: true, banReason: true },
          })
          if (!dbUser) {
            throw new APIError("UNAUTHORIZED", {
              message: "Account not found.",
            })
          }
          if (dbUser.banned) {
            throw new APIError("FORBIDDEN", {
              message:
                dbUser.banReason ||
                "Your account is pending administrator approval.",
            })
          }
          const isMobile = await isMobileAuthContext(ctx)
          if (!isMobile && dbUser.role !== "admin") {
            throw new APIError("FORBIDDEN", {
              message: "Administrator role is required to access Relay Admin.",
            })
          }
        },
      },
    },
  },
  plugins: [
    expo(),
    admin({
      defaultRole: "user",
      adminRoles: ["admin"],
      bannedUserMessage:
        "Your account is pending administrator approval or has been suspended.",
    }),
    passkey(),
    username(),
    organization(),
    twoFactor({
      otpOptions: {
        async sendOTP({ user, otp }) {
          const html = await renderOtpEmail({
            title: "Two-Factor Verification",
            purpose: "complete your Relay sign-in",
            otp,
            expiresMinutes: 5,
          })
          await sendEmail({
            to: user.email,
            subject: "Relay - Two-Factor Security Code",
            html,
            text: `Your Relay two-factor authentication code is: ${otp}. It will expire in 5 minutes.`,
          })
        },
      },
    }),
    lastLoginMethod(),
    haveIBeenPwned(),
    emailOTP({
      disableSignUp: true,
      async sendVerificationOTP({ email, otp, type }) {
        let subject = "Relay - Verification Code"
        let title = "Your Verification Code"
        let purpose = "complete your verification"
        if (type === "sign-in") {
          subject = "Relay - Sign-In Code"
          title = "Sign-In Verification"
          purpose = "sign in to your Relay account"
        } else if (type === "email-verification") {
          subject = "Relay - Verify Your Email"
          title = "Email Verification"
          purpose = "verify your email address"
        } else if (type === "forget-password") {
          subject = "Relay - Password Reset Code"
          title = "Password Reset Request"
          purpose = "reset your password"
        }

        const html = await renderOtpEmail({
          title,
          purpose,
          otp,
          expiresMinutes: 5,
        })
        await sendEmail({
          to: email,
          subject,
          html,
          text: `Your Relay verification code is: ${otp}. It will expire in 5 minutes.`,
        })
      },
    }),
    nextCookies(),
  ],
})

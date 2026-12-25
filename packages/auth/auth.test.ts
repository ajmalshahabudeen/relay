import { expect, test } from "bun:test"
import { resolveBaseURL } from "better-auth"

test("admin auth uses the configured HTTPS origin behind a proxy and still accepts local and LAN hosts", async () => {
  const previousUrl = process.env.BETTER_AUTH_URL
  const origin = "https://device.tailnet.ts.net"
  process.env.BETTER_AUTH_URL = origin
  try {
    const { auth } = await import("./auth")
    const context = await auth.$context
    const resolve = (headers: Headers) =>
      resolveBaseURL(
        auth.options.baseURL,
        "/api/auth",
        headers,
        false,
        auth.options.advanced?.trustedProxyHeaders
      )
    const port = process.env.PORT || process.env.ADMIN_PORT || "38490"
    const headers = new Headers({
      host: `127.0.0.1:${port}`,
      "x-forwarded-host": "device.tailnet.ts.net",
      "x-forwarded-proto": "https",
    })
    expect(resolve(headers)).toBe(`${origin}/api/auth`)
    expect(context.isTrustedOrigin(`${origin}/dashboard`)).toBe(true)
    expect(context.isTrustedOrigin("http://device.tailnet.ts.net")).toBe(false)
    expect(context.isTrustedOrigin("https://other.tailnet.ts.net")).toBe(false)
    headers.set("x-forwarded-host", "other.tailnet.ts.net")
    expect(() => resolve(headers)).toThrow()

    for (const host of [
      `localhost:${port}`,
      `127.0.0.1:${port}`,
      "admin.kiri.local",
      `192.168.1.50:${port}`,
      `10.0.2.2:${port}`,
    ]) {
      const local = new Headers({ host, "x-forwarded-proto": "http" })
      expect(resolve(local)).toBe(`http://${host}/api/auth`)
      expect(context.isTrustedOrigin(`http://${host}`)).toBe(true)
    }

    expect(context.isTrustedOrigin("relay://")).toBe(true)
    expect(context.isTrustedOrigin("relay://settings")).toBe(true)
    expect(context.isTrustedOrigin("exp://192.168.1.50:8081")).toBe(true)
  } finally {
    if (previousUrl === undefined) delete process.env.BETTER_AUTH_URL
    else process.env.BETTER_AUTH_URL = previousUrl
  }
}, 15000)

test("mobile registration creates normal active users and admin panel blocks non-admin login", async () => {
  const { auth } = await import("./auth")
  const { prisma } = await import("@workspace/db")

  const origCount = prisma.user.count
  const origFindUnique = prisma.user.findUnique
  try {
    ;(prisma.user as unknown as { count: () => Promise<number> }).count =
      async () => 0

    const userCreateHook = auth.options.databaseHooks?.user?.create?.before
    expect(userCreateHook).toBeDefined()

    // Even when 0 users exist, mobile sign-up must create a normal non-admin active user.
    const mobileUserResult = await userCreateHook!(
      { name: "Listener", email: "listener@example.com" } as never,
      {
        path: "/sign-up/email",
        headers: new Headers({ "expo-origin": "relay://" }),
      } as never
    )
    expect(mobileUserResult).toEqual({
      data: {
        name: "Listener",
        email: "listener@example.com",
        role: "user",
        banned: false,
        banReason: null,
      },
    })

    // Web first-user email sign-up still grants admin role.
    const adminUserResult = await userCreateHook!(
      { name: "Admin", email: "admin@example.com" } as never,
      {
        path: "/sign-up/email",
        headers: new Headers({ origin: "http://localhost:38490" }),
      } as never
    )
    expect(adminUserResult).toEqual({
      data: {
        name: "Admin",
        email: "admin@example.com",
        role: "admin",
        banned: false,
        banReason: null,
        emailVerified: true,
      },
    })

    // Web OAuth callback on an empty DB must stay fail-closed (pending approval, non-admin).
    const oauthUserResult = await userCreateHook!(
      { name: "Stranger", email: "stranger@example.com" } as never,
      {
        path: "/callback/google",
        headers: new Headers({ origin: "http://localhost:38490" }),
      } as never
    )
    expect(oauthUserResult).toEqual({
      data: {
        name: "Stranger",
        email: "stranger@example.com",
        role: "user",
        banned: true,
        banReason: "Pending admin approval",
        emailVerified: false,
      },
    })

    // Non-signup paths (e.g. OTP) must also stay fail-closed on an empty DB.
    const otpUserResult = await userCreateHook!(
      { name: "OtpUser", email: "otp@example.com" } as never,
      {
        path: "/sign-in/email-otp",
        headers: new Headers({ origin: "http://localhost:38490" }),
      } as never
    )
    expect(otpUserResult).toEqual({
      data: {
        name: "OtpUser",
        email: "otp@example.com",
        role: "user",
        banned: true,
        banReason: "Pending admin approval",
        emailVerified: false,
      },
    })

    // Optional ADMIN_SETUP_TOKEN must match when configured.
    const prevSetupToken = process.env.ADMIN_SETUP_TOKEN
    process.env.ADMIN_SETUP_TOKEN = "secret-bootstrap-token-123"
    try {
      await expect(
        userCreateHook!(
          { name: "Admin", email: "admin@example.com" } as never,
          {
            path: "/sign-up/email",
            headers: new Headers({ origin: "http://localhost:38490" }),
          } as never
        )
      ).rejects.toThrow("Invalid or missing administrator setup token.")

      const validTokenResult = await userCreateHook!(
        { name: "Admin", email: "admin@example.com" } as never,
        {
          path: "/sign-up/email",
          headers: new Headers({
            origin: "http://localhost:38490",
            "x-relay-setup-token": "secret-bootstrap-token-123",
          }),
        } as never
      )
      expect(validTokenResult).toEqual({
        data: {
          name: "Admin",
          email: "admin@example.com",
          role: "admin",
          banned: false,
          banReason: null,
          emailVerified: true,
        },
      })
    } finally {
      if (prevSetupToken === undefined) delete process.env.ADMIN_SETUP_TOKEN
      else process.env.ADMIN_SETUP_TOKEN = prevSetupToken
    }

    // Subsequent web sign-up after a user exists is always pending approval.
    ;(prisma.user as unknown as { count: () => Promise<number> }).count =
      async () => 1
    const secondUserResult = await userCreateHook!(
      { name: "Second", email: "second@example.com" } as never,
      {
        path: "/sign-up/email",
        headers: new Headers({ origin: "http://localhost:38490" }),
      } as never
    )
    expect(secondUserResult).toEqual({
      data: {
        name: "Second",
        email: "second@example.com",
        role: "user",
        banned: true,
        banReason: "Pending admin approval",
        emailVerified: false,
      },
    })

    // Atomic after-hook demotes a racing duplicate admin if an earlier user exists.
    const userCreateAfterHook = auth.options.databaseHooks?.user?.create?.after
    expect(userCreateAfterHook).toBeDefined()
    const origTransaction = prisma.$transaction
    let updatedArgs: unknown = null
    let deletedSessionsArgs: unknown = null
    try {
      ;(
        prisma as unknown as {
          $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>
        }
      ).$transaction = async (fn) =>
        fn({
          $executeRaw: async () => 1,
          user: {
            findMany: async () => [{ id: "first-user" }],
            update: async (args: unknown) => {
              updatedArgs = args
              return args
            },
          },
          session: {
            deleteMany: async (args: unknown) => {
              deletedSessionsArgs = args
              return { count: 0 }
            },
          },
        })
      await userCreateAfterHook!(
        { id: "raced-user", role: "admin" } as never,
        { path: "/sign-up/email" } as never
      )
      expect(updatedArgs).toEqual({
        where: { id: "raced-user" },
        data: {
          role: "user",
          banned: true,
          banReason: "Pending admin approval",
          emailVerified: false,
        },
      })
      expect(deletedSessionsArgs).toEqual({
        where: { userId: "raced-user" },
      })
    } finally {
      prisma.$transaction = origTransaction
    }

    const sessionCreateHook =
      auth.options.databaseHooks?.session?.create?.before
    expect(sessionCreateHook).toBeDefined()

    // Normal user can sign into mobile app, but is blocked from admin web panel.
    ;(
      prisma.user as unknown as { findUnique: () => Promise<unknown> }
    ).findUnique = async () => ({
      role: "user",
      banned: false,
      banReason: null,
    })
    await expect(
      sessionCreateHook!(
        { userId: "u1" } as never,
        { headers: new Headers({ "expo-origin": "relay://" }) } as never
      )
    ).resolves.toBeUndefined()

    await expect(
      sessionCreateHook!(
        { userId: "u1" } as never,
        { headers: new Headers({ origin: "http://localhost:38490" }) } as never
      )
    ).rejects.toThrow("Administrator role is required to access Relay Admin.")

    // Admin user can sign into both mobile app and admin web panel.
    ;(
      prisma.user as unknown as { findUnique: () => Promise<unknown> }
    ).findUnique = async () => ({
      role: "admin",
      banned: false,
      banReason: null,
    })
    await expect(
      sessionCreateHook!(
        { userId: "u2" } as never,
        { headers: new Headers({ "expo-origin": "relay://" }) } as never
      )
    ).resolves.toBeUndefined()
    await expect(
      sessionCreateHook!(
        { userId: "u2" } as never,
        { headers: new Headers({ origin: "http://localhost:38490" }) } as never
      )
    ).resolves.toBeUndefined()

    // Banned/suspended user is blocked on both mobile and admin.
    ;(
      prisma.user as unknown as { findUnique: () => Promise<unknown> }
    ).findUnique = async () => ({
      role: "user",
      banned: true,
      banReason: "Suspended",
    })
    await expect(
      sessionCreateHook!(
        { userId: "u3" } as never,
        { headers: new Headers({ "expo-origin": "relay://" }) } as never
      )
    ).rejects.toThrow("Suspended")
  } finally {
    prisma.user.count = origCount
    prisma.user.findUnique = origFindUnique
  }
})

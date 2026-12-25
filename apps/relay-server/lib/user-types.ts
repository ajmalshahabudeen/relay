import { z } from "zod";

export const SYNTHETIC_EMAIL_SUFFIX = "@username.relay.local";

export type AdminUserRecord = {
  id: string;
  name: string;
  email: string;
  emailIsSynthetic: boolean;
  emailVerified: boolean;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: "admin" | "user";
  banned: boolean;
  banReason: string | null;
  banExpires: string | null;
  twoFactorEnabled: boolean;
  activeSessionCount: number;
  passkeyCount: number;
  authProviders: string[];
  createdAt: string;
  updatedAt: string;
};

export function isSyntheticUsernameEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  const normalized = email.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized.endsWith(SYNTHETIC_EMAIL_SUFFIX) ||
    normalized.endsWith("@no-email.local")
  );
}

export const createUserSchema = z
  .object({
    authMode: z.enum(["email", "username"]),
    name: z.string().trim().min(1, "Name is required").max(100),
    email: z.string().trim().optional(),
    username: z.string().trim().optional(),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be 128 characters or fewer"),
    role: z.enum(["admin", "user"]),
    emailVerified: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.authMode === "email") {
      if (!val.email || !z.email().safeParse(val.email).success) {
        ctx.addIssue({
          code: "custom",
          path: ["email"],
          message: "Enter a valid email address.",
        });
      }
      if (val.username && val.username.length > 0 && !/^[a-zA-Z0-9._-]{3,32}$/.test(val.username)) {
        ctx.addIssue({
          code: "custom",
          path: ["username"],
          message: "Use 3–32 letters, numbers, dots, underscores, or hyphens.",
        });
      }
    } else {
      if (!val.username || !/^[a-zA-Z0-9._-]{3,32}$/.test(val.username)) {
        ctx.addIssue({
          code: "custom",
          path: ["username"],
          message: "Enter a username (3–32 letters, numbers, ., _, or -).",
        });
      }
    }
  });

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  role: z.enum(["admin", "user"]).optional(),
  banned: z.boolean().optional(),
  banReason: z.string().trim().max(240).nullable().optional(),
  emailVerified: z.boolean().optional(),
  name: z.string().trim().min(1).max(100).optional(),
});

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

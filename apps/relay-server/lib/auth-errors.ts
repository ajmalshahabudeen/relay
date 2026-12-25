export function sanitizeCallbackUrl(raw?: string | null): string {
  if (!raw) return "/dashboard";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\r") ||
    trimmed.includes("\n")
  ) {
    return "/dashboard";
  }
  return trimmed;
}

const AUTH_ERROR_MESSAGES = new Map<string, string>([
  [
    "admin_required",
    "Administrator privileges are required to access the Relay Server dashboard.",
  ],
  [
    "pending_approval",
    "Your account is pending administrator approval before it can sign in.",
  ],
  [
    "banned",
    "Your account is pending administrator approval or has been suspended.",
  ],
  [
    "access_denied",
    "Sign-in was canceled or denied by the identity provider.",
  ],
  [
    "account_not_linked",
    "This email is already registered with a different sign-in method.",
  ],
  [
    "oauth_error",
    "Unable to complete OAuth sign-in. Only approved administrator accounts may sign in.",
  ],
  [
    "INVALID_TOKEN",
    "This password reset link is invalid or has expired. Request a new link below.",
  ],
]);

export function mapAuthQueryError(code?: string | null): string | null {
  if (!code) return null;
  const known = AUTH_ERROR_MESSAGES.get(code);
  if (known) return known;
  const lower = code.toLowerCase();
  if (lower.includes("admin")) {
    return AUTH_ERROR_MESSAGES.get("admin_required") ?? null;
  }
  if (lower.includes("banned") || lower.includes("pending")) {
    return AUTH_ERROR_MESSAGES.get("pending_approval") ?? null;
  }
  if (lower.includes("token")) {
    return AUTH_ERROR_MESSAGES.get("INVALID_TOKEN") ?? null;
  }
  return "Authentication could not be completed. Confirm your account has administrator access and try again.";
}

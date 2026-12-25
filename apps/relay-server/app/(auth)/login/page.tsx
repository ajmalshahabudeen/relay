import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthPageSkeleton } from "@/components/auth/auth-page-skeleton";
import { LoginForm } from "@/components/auth/login-form";
import { sanitizeCallbackUrl } from "@/lib/auth-errors";
import { getAdminSession, getRegistrationStatus } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the Relay Server administrator console.",
};

type LoginSearchParams = Promise<{
  next?: string;
  registered?: string;
  reset?: string;
  error?: string;
}>;

async function LoginContent({
  searchParams,
}: {
  searchParams: LoginSearchParams;
}) {
  const params = await searchParams;
  const safeNext = sanitizeCallbackUrl(params.next);

  const session = await getAdminSession();
  if (session) {
    redirect(safeNext);
  }

  const status = await getRegistrationStatus();

  return (
    <LoginForm
      isFirstRun={status.isFirstRun}
      googleOAuthEnabled={status.googleOAuthEnabled}
      dbUnavailable={status.dbUnavailable}
      nextUrl={safeNext}
      registeredFlag={params.registered}
      resetFlag={params.reset}
      errorCode={params.error}
    />
  );
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: LoginSearchParams;
}) {
  return (
    <Suspense fallback={<AuthPageSkeleton />}>
      <LoginContent searchParams={searchParams} />
    </Suspense>
  );
}

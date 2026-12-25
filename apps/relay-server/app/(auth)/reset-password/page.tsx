import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthPageSkeleton } from "@/components/auth/auth-page-skeleton";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const metadata: Metadata = {
  title: "Reset password",
  description: "Set a new password for your Relay Server administrator account.",
};

type ResetSearchParams = Promise<{
  token?: string;
  error?: string;
}>;

async function ResetPasswordContent({
  searchParams,
}: {
  searchParams: ResetSearchParams;
}) {
  const params = await searchParams;
  return <ResetPasswordForm token={params.token} errorCode={params.error} />;
}

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: ResetSearchParams;
}) {
  return (
    <Suspense fallback={<AuthPageSkeleton />}>
      <ResetPasswordContent searchParams={searchParams} />
    </Suspense>
  );
}

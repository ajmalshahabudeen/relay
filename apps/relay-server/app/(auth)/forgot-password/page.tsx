import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthPageSkeleton } from "@/components/auth/auth-page-skeleton";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";

export const metadata: Metadata = {
  title: "Forgot password",
  description: "Request a password reset link for your Relay Server admin account.",
};

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={<AuthPageSkeleton />}>
      <ForgotPasswordForm />
    </Suspense>
  );
}

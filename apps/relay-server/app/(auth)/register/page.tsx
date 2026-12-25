import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthPageSkeleton } from "@/components/auth/auth-page-skeleton";
import { RegisterForm } from "@/components/auth/register-form";
import { getAdminSession, getRegistrationStatus } from "@/lib/auth-session";

export const metadata: Metadata = {
  title: "Register",
  description:
    "Initial administrator setup and restricted account registration for Relay Server.",
};

async function RegisterContent() {
  const session = await getAdminSession();
  if (session) {
    redirect("/dashboard");
  }

  const status = await getRegistrationStatus();

  return (
    <RegisterForm
      isFirstRun={status.isFirstRun}
      googleOAuthEnabled={status.googleOAuthEnabled}
      setupTokenRequired={status.setupTokenRequired}
      dbUnavailable={status.dbUnavailable}
    />
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<AuthPageSkeleton wide />}>
      <RegisterContent />
    </Suspense>
  );
}

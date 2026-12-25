"use client";

import { useState } from "react";
import Link from "next/link";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "motion/react";
import { useForm } from "react-hook-form";
import {
  ArrowRightIcon,
  EnvelopeSimpleIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { authClient } from "@workspace/auth/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import { Button, LinkButton } from "@workspace/ui/components/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Spinner } from "@workspace/ui/components/spinner";
import { AuthShell } from "@/components/auth/auth-shell";
import {
  forgotPasswordSchema,
  type ForgotPasswordInput,
} from "@/lib/auth-schemas";

export function ForgotPasswordForm() {
  const [formError, setFormError] = useState("");
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  const form = useForm<ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  });

  const onSubmit = async (values: ForgotPasswordInput) => {
    setFormError("");
    try {
      const result = await authClient.requestPasswordReset({
        email: values.email,
        redirectTo: "/reset-password",
      });

      if (result.error) {
        setFormError(
          result.error.message ||
            "Unable to process your request right now. Please try again."
        );
        return;
      }

      setSubmittedEmail(values.email);
    } catch {
      setFormError(
        "Unable to contact the authentication service. Please try again."
      );
    }
  };

  return (
    <AuthShell
      backdropWord="RECOVER"
      badgeLabel="Password Recovery"
      title={submittedEmail ? "Check your inbox" : "Forgot your password?"}
      description={
        submittedEmail
          ? "We never disclose whether an account exists. Eligible administrator emails receive a single-use reset link."
          : "Enter your administrator email address and we will send a password reset link that expires in 15 minutes."
      }
      footer={
        <span>
          Remembered your password?{" "}
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Back to sign in
          </Link>
        </span>
      }
    >
      <AnimatePresence mode="wait">
        {submittedEmail ? (
          <motion.div
            key="sent"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col gap-5"
          >
            <Alert className="border-primary/30 bg-primary/10 text-foreground">
              <EnvelopeSimpleIcon weight="fill" className="text-primary" />
              <AlertTitle className="text-foreground">
                Reset link requested
              </AlertTitle>
              <AlertDescription className="text-zinc-300">
                If an active administrator account exists for{" "}
                <strong className="text-foreground">{submittedEmail}</strong>, a
                reset link has been queued via Relay Mail.
              </AlertDescription>
            </Alert>

            <div className="flex flex-col gap-2.5">
              <LinkButton
                href="/login"
                size="lg"
                className="h-11 w-full rounded-full font-bold"
              >
                Return to sign in
                <ArrowRightIcon weight="bold" />
              </LinkButton>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onPress={() => {
                  setSubmittedEmail(null);
                  form.reset({ email: submittedEmail });
                }}
                className="w-full rounded-full text-muted-foreground hover:text-foreground"
              >
                Try a different email
              </Button>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="form"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col gap-5"
          >
            {formError ? (
              <Alert
                variant="destructive"
                className="border-destructive/35 bg-destructive/12"
              >
                <WarningCircleIcon weight="fill" />
                <AlertTitle>Request failed</AlertTitle>
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <form
              onSubmit={form.handleSubmit(onSubmit)}
              noValidate
              className="flex flex-col gap-5"
            >
              <FieldGroup>
                <Field data-invalid={Boolean(form.formState.errors.email)}>
                  <FieldLabel htmlFor="forgot-email">Email</FieldLabel>
                  <Input
                    id="forgot-email"
                    type="email"
                    autoComplete="email"
                    placeholder="admin@example.com"
                    aria-invalid={Boolean(form.formState.errors.email)}
                    className="h-11 rounded-2xl border-white/10 bg-black/45 px-4 text-foreground placeholder:text-zinc-500"
                    {...form.register("email")}
                  />
                  <FieldError errors={[form.formState.errors.email]} />
                </Field>
              </FieldGroup>

              <Button
                type="submit"
                size="lg"
                isDisabled={form.formState.isSubmitting}
                className="h-11 w-full rounded-full font-bold"
              >
                {form.formState.isSubmitting ? (
                  <>
                    <Spinner />
                    Sending link…
                  </>
                ) : (
                  <>
                    Send reset link
                    <ArrowRightIcon weight="bold" />
                  </>
                )}
              </Button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}

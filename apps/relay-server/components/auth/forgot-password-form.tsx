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

const inputClass =
  "h-11 rounded-2xl border-white/10 bg-[#0a0a0c] px-4 text-foreground placeholder:text-zinc-500";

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
          result.error.message || "Unable to send reset link. Try again."
        );
        return;
      }

      setSubmittedEmail(values.email);
    } catch {
      setFormError("Could not reach the server. Please try again.");
    }
  };

  return (
    <AuthShell
      title={submittedEmail ? "Check your email" : "Forgot password"}
      description={
        submittedEmail
          ? "If an eligible account matches, a link is on the way."
          : "Enter your email to receive a reset link."
      }
      footer={
        <span>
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
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col gap-5"
          >
            <p className="flex items-start gap-2.5 text-sm leading-relaxed text-zinc-300">
              <EnvelopeSimpleIcon
                weight="fill"
                className="mt-0.5 size-4.5 shrink-0 text-primary"
              />
              <span>
                Sent to{" "}
                <strong className="text-foreground">{submittedEmail}</strong>.
                Links expire after 15 minutes.
              </span>
            </p>

            <div className="flex flex-col gap-2">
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
                Use another email
              </Button>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="form"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col gap-4"
          >
            {formError ? (
              <Alert
                variant="destructive"
                className="border-destructive/30 bg-destructive/10 py-2.5"
              >
                <WarningCircleIcon weight="fill" />
                <AlertTitle className="sr-only">Error</AlertTitle>
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <form
              onSubmit={form.handleSubmit(onSubmit)}
              autoComplete="off"
              noValidate
              className="flex flex-col gap-5"
            >
              <FieldGroup>
                <Field data-invalid={Boolean(form.formState.errors.email)}>
                  <FieldLabel htmlFor="forgot-email">Email</FieldLabel>
                  <Input
                    id="forgot-email"
                    type="email"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="name@example.com"
                    aria-invalid={Boolean(form.formState.errors.email)}
                    className={inputClass}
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
                    Sending…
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

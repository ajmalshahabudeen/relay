"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { motion } from "motion/react";
import { useForm, useWatch } from "react-hook-form";
import {
  ArrowRightIcon,
  EyeIcon,
  EyeSlashIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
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
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { mapAuthQueryError } from "@/lib/auth-errors";
import {
  resetPasswordSchema,
  type ResetPasswordInput,
} from "@/lib/auth-schemas";

const inputClass =
  "h-11 rounded-2xl border-white/10 bg-[#0a0a0c] px-4 text-foreground placeholder:text-zinc-500";

export function ResetPasswordForm({
  token,
  errorCode,
}: {
  token?: string;
  errorCode?: string;
}) {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [formError, setFormError] = useState("");

  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
  });

  const watchedPassword = useWatch({
    control: form.control,
    name: "password",
    defaultValue: "",
  });

  const invalidTokenMessage =
    mapAuthQueryError(errorCode) ||
    (!token ? "Reset link is missing or expired." : null);

  if (invalidTokenMessage || !token) {
    return (
      <AuthShell
        title="Link expired"
        description="Request a new reset link to continue."
        footer={
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Back to sign in
          </Link>
        }
      >
        <div className="flex flex-col gap-5">
          <p
            role="alert"
            className="flex items-start gap-2.5 text-sm leading-relaxed text-zinc-300"
          >
            <WarningCircleIcon
              weight="fill"
              className="mt-0.5 size-4.5 shrink-0 text-destructive"
            />
            <span>{invalidTokenMessage}</span>
          </p>

          <LinkButton
            href="/forgot-password"
            size="lg"
            className="h-11 w-full rounded-full font-bold"
          >
            Request new link
            <ArrowRightIcon weight="bold" />
          </LinkButton>
        </div>
      </AuthShell>
    );
  }

  const onSubmit = async (values: ResetPasswordInput) => {
    setFormError("");
    try {
      const result = await authClient.resetPassword({
        token,
        newPassword: values.password,
      });

      if (result.error) {
        setFormError(
          result.error.message || "Reset link is invalid or expired."
        );
        return;
      }

      toast.success("Password updated.");
      router.replace("/login?reset=success");
      router.refresh();
    } catch {
      setFormError("Unable to update password. Please try again.");
    }
  };

  return (
    <AuthShell
      title="Reset password"
      description="Choose a new password. Existing sessions will be signed out."
      footer={
        <Link
          href="/login"
          className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
        >
          Back to sign in
        </Link>
      }
    >
      <div className="flex flex-col gap-4">
        {formError ? (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16 }}
          >
            <Alert
              variant="destructive"
              className="border-destructive/30 bg-destructive/10 py-2.5"
            >
              <WarningCircleIcon weight="fill" />
              <AlertTitle className="sr-only">Error</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          </motion.div>
        ) : null}

        <form
          onSubmit={form.handleSubmit(onSubmit)}
          autoComplete="off"
          noValidate
          className="flex flex-col gap-5"
        >
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(form.formState.errors.password)}>
              <FieldLabel htmlFor="reset-password">New password</FieldLabel>
              <div className="relative">
                <Input
                  id="reset-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="off"
                  placeholder="Create password"
                  aria-invalid={Boolean(form.formState.errors.password)}
                  className={`${inputClass} pe-11`}
                  {...form.register("password")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 end-0 inline-flex w-11 items-center justify-center rounded-e-2xl text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {showPassword ? (
                    <EyeSlashIcon weight="bold" className="size-4" />
                  ) : (
                    <EyeIcon weight="bold" className="size-4" />
                  )}
                </button>
              </div>
              <FieldError errors={[form.formState.errors.password]} />
              <PasswordChecklist
                password={watchedPassword ?? ""}
                className="pt-1"
              />
            </Field>

            <Field
              data-invalid={Boolean(form.formState.errors.confirmPassword)}
            >
              <FieldLabel htmlFor="reset-confirm">Confirm password</FieldLabel>
              <div className="relative">
                <Input
                  id="reset-confirm"
                  type={showConfirm ? "text" : "password"}
                  autoComplete="off"
                  placeholder="Repeat password"
                  aria-invalid={Boolean(form.formState.errors.confirmPassword)}
                  className={`${inputClass} pe-11`}
                  {...form.register("confirmPassword")}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((prev) => !prev)}
                  aria-label={
                    showConfirm
                      ? "Hide confirm password"
                      : "Show confirm password"
                  }
                  className="absolute inset-y-0 end-0 inline-flex w-11 items-center justify-center rounded-e-2xl text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {showConfirm ? (
                    <EyeSlashIcon weight="bold" className="size-4" />
                  ) : (
                    <EyeIcon weight="bold" className="size-4" />
                  )}
                </button>
              </div>
              <FieldError errors={[form.formState.errors.confirmPassword]} />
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
                Updating…
              </>
            ) : (
              <>
                Update password
                <ArrowRightIcon weight="bold" />
              </>
            )}
          </Button>
        </form>
      </div>
    </AuthShell>
  );
}

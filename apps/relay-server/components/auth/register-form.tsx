"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "motion/react";
import { useForm, useWatch } from "react-hook-form";
import {
  ArrowRightIcon,
  CheckCircleIcon,
  EyeIcon,
  EyeSlashIcon,
  KeyIcon,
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
  FieldSeparator,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Spinner } from "@workspace/ui/components/spinner";
import { AuthShell } from "@/components/auth/auth-shell";
import { GoogleOAuthButton } from "@/components/auth/google-oauth-button";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { registerSchema, type RegisterInput } from "@/lib/auth-schemas";

const inputClass =
  "h-11 rounded-2xl border-white/10 bg-[#0a0a0c] px-4 text-foreground placeholder:text-zinc-500";

export function RegisterForm({
  isFirstRun,
  googleOAuthEnabled,
  setupTokenRequired,
  dbUnavailable = false,
}: {
  isFirstRun: boolean;
  googleOAuthEnabled: boolean;
  setupTokenRequired: boolean;
  dbUnavailable?: boolean;
}) {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [formError, setFormError] = useState("");
  const [pendingApprovalEmail, setPendingApprovalEmail] = useState<
    string | null
  >(null);

  const form = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      name: "",
      email: "",
      password: "",
      confirmPassword: "",
      setupToken: "",
    },
  });

  const watchedPassword = useWatch({
    control: form.control,
    name: "password",
    defaultValue: "",
  });

  const onSubmit = async (values: RegisterInput) => {
    setFormError("");

    if (isFirstRun && setupTokenRequired && !values.setupToken?.trim()) {
      form.setError("setupToken", {
        message: "Enter your setup token.",
      });
      return;
    }

    try {
      const result = await authClient.signUp.email(
        {
          name: values.name,
          email: values.email,
          password: values.password,
        },
        values.setupToken?.trim()
          ? {
              headers: {
                "x-relay-setup-token": values.setupToken.trim(),
              },
            }
          : undefined
      );

      if (result.error) {
        setFormError(
          result.error.message || "Registration failed. Check your details."
        );
        return;
      }

      if (isFirstRun) {
        toast.success("Admin account created.");
        router.replace("/login?registered=admin");
        router.refresh();
        return;
      }

      setPendingApprovalEmail(values.email);
    } catch {
      setFormError("Could not reach the server. Please try again.");
    }
  };

  if (pendingApprovalEmail) {
    return (
      <AuthShell
        title="Request sent"
        description="Your account is waiting for administrator approval."
        footer={
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Back to sign in
          </Link>
        }
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="flex flex-col gap-5"
        >
          <p className="flex items-start gap-2.5 text-sm leading-relaxed text-zinc-300">
            <CheckCircleIcon
              weight="fill"
              className="mt-0.5 size-4.5 shrink-0 text-primary"
            />
            <span>
              We saved{" "}
              <strong className="text-foreground">{pendingApprovalEmail}</strong>{" "}
              as pending. Ask an administrator to approve it before signing in.
            </span>
          </p>

          <LinkButton
            href="/login"
            size="lg"
            className="h-11 w-full rounded-full font-bold"
          >
            Return to sign in
            <ArrowRightIcon weight="bold" />
          </LinkButton>
        </motion.div>
      </AuthShell>
    );
  }

  const aside = (
    <div className="flex flex-col gap-6">
      {dbUnavailable ? (
        <p
          role="alert"
          className="flex items-start gap-2 text-xs leading-relaxed text-destructive"
        >
          <WarningCircleIcon weight="fill" className="mt-0.5 size-4 shrink-0" />
          <span>Database is offline. Try again in a moment.</span>
        </p>
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {isFirstRun
            ? "Only the first signup receives admin access. Later signups and Google logins stay locked until approved."
            : "Accounts created here stay locked until an existing administrator approves them."}
        </p>
      )}

      <div className="hidden flex-col gap-2.5 border-t border-white/10 pt-5 lg:flex">
        <span className="text-xs font-medium text-foreground">
          Password requirements
        </span>
        <PasswordChecklist
          password={watchedPassword ?? ""}
          className="sm:grid-cols-1"
        />
      </div>
    </div>
  );

  return (
    <AuthShell
      layout="split"
      title={isFirstRun ? "Create admin account" : "Request access"}
      description={
        isFirstRun
          ? "Set up the first administrator for this server."
          : "An admin account already exists."
      }
      aside={aside}
      footer={
        <span>
          Already have access?{" "}
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Sign in
          </Link>
        </span>
      }
    >
      <div className="flex flex-col gap-4">
        <AnimatePresence mode="wait">
          {formError ? (
            <motion.div
              key={formError}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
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
        </AnimatePresence>

        <form
          onSubmit={form.handleSubmit(onSubmit)}
          autoComplete="off"
          noValidate
          className="flex flex-col gap-5"
        >
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(form.formState.errors.name)}>
              <FieldLabel htmlFor="register-name">Full name</FieldLabel>
              <Input
                id="register-name"
                type="text"
                autoComplete="off"
                placeholder="Your name"
                aria-invalid={Boolean(form.formState.errors.name)}
                className={inputClass}
                {...form.register("name")}
              />
              <FieldError errors={[form.formState.errors.name]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.email)}>
              <FieldLabel htmlFor="register-email">Email</FieldLabel>
              <Input
                id="register-email"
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

            {isFirstRun && setupTokenRequired ? (
              <Field data-invalid={Boolean(form.formState.errors.setupToken)}>
                <FieldLabel htmlFor="register-setup-token">
                  <KeyIcon weight="bold" className="size-3.5 text-primary" />
                  Setup token
                </FieldLabel>
                <Input
                  id="register-setup-token"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Enter setup token"
                  aria-invalid={Boolean(form.formState.errors.setupToken)}
                  className={`${inputClass} font-mono text-sm`}
                  {...form.register("setupToken")}
                />
                <FieldError errors={[form.formState.errors.setupToken]} />
              </Field>
            ) : null}

            <div className="grid gap-4 lg:grid-cols-2">
              <Field data-invalid={Boolean(form.formState.errors.password)}>
                <FieldLabel htmlFor="register-password">Password</FieldLabel>
                <div className="relative">
                  <Input
                    id="register-password"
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
              </Field>

              <Field
                data-invalid={Boolean(form.formState.errors.confirmPassword)}
              >
                <FieldLabel htmlFor="register-confirm">
                  Confirm password
                </FieldLabel>
                <div className="relative">
                  <Input
                    id="register-confirm"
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
            </div>

            {/* Keep checklist directly below passwords on mobile only; desktop renders it in the left panel */}
            <PasswordChecklist
              password={watchedPassword ?? ""}
              className="lg:hidden"
            />
          </FieldGroup>

          <Button
            type="submit"
            size="lg"
            isDisabled={dbUnavailable || form.formState.isSubmitting}
            className="h-11 w-full rounded-full font-bold"
          >
            {form.formState.isSubmitting ? (
              <>
                <Spinner />
                {isFirstRun ? "Creating account…" : "Submitting…"}
              </>
            ) : (
              <>
                {isFirstRun ? "Create admin account" : "Request access"}
                <ArrowRightIcon weight="bold" />
              </>
            )}
          </Button>
        </form>

        {googleOAuthEnabled && !isFirstRun ? (
          <>
            <FieldSeparator>
              <span className="bg-[#0a0a0c] px-2 text-xs text-muted-foreground">
                or
              </span>
            </FieldSeparator>
            <GoogleOAuthButton
              label="Sign in with Google"
              disabled={dbUnavailable || form.formState.isSubmitting}
              onError={setFormError}
            />
          </>
        ) : null}
      </div>
    </AuthShell>
  );
}

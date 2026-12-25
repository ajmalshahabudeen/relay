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
  LockKeyIcon,
  ShieldCheckIcon,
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
  FieldDescription,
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
        message: "Enter the server administrator setup token.",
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
          result.error.message ||
            "Registration failed. Verify your details and try again."
        );
        return;
      }

      if (isFirstRun) {
        toast.success("Initial administrator account created.");
        router.replace("/login?registered=admin");
        router.refresh();
        return;
      }

      setPendingApprovalEmail(values.email);
      toast.success("Access request submitted for administrator review.");
    } catch {
      setFormError(
        "Unable to complete registration. Verify the server and database are reachable."
      );
    }
  };

  if (pendingApprovalEmail) {
    return (
      <AuthShell
        backdropWord="PENDING"
        badgeLabel="Approval Required"
        title="Request submitted"
        description="Your account was created in a locked pending state until an administrator approves it."
        footer={
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Return to sign in
          </Link>
        }
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          className="flex flex-col gap-5"
        >
          <Alert className="border-primary/30 bg-primary/10 text-foreground">
            <CheckCircleIcon weight="fill" className="text-primary" />
            <AlertTitle className="text-foreground">
              Pending administrator approval
            </AlertTitle>
            <AlertDescription className="text-zinc-300">
              We recorded <strong className="text-foreground">{pendingApprovalEmail}</strong>{" "}
              with standard locked status. Ask an existing server administrator
              to review and promote this account before signing in.
            </AlertDescription>
          </Alert>

          <LinkButton
            href="/login"
            size="lg"
            className="h-11 w-full rounded-full font-bold"
          >
            Back to sign in
            <ArrowRightIcon weight="bold" />
          </LinkButton>
        </motion.div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      backdropWord={isFirstRun ? "SETUP" : "ACCESS"}
      badgeLabel={isFirstRun ? "Initial Admin Setup" : "Restricted Registration"}
      title={
        isFirstRun ? "Create your admin account" : "Request console access"
      }
      description={
        isFirstRun
          ? "No users exist yet. This first email registration atomically claims the administrator role."
          : "An administrator is already configured. New web accounts start locked pending admin approval."
      }
      footer={
        <span>
          Already an administrator?{" "}
          <Link
            href="/login"
            className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
          >
            Sign in
          </Link>
        </span>
      }
    >
      <div className="flex flex-col gap-5">
        {dbUnavailable ? (
          <Alert
            variant="destructive"
            className="border-destructive/35 bg-destructive/12"
          >
            <WarningCircleIcon weight="fill" />
            <AlertTitle>Database unreachable</AlertTitle>
            <AlertDescription>
              Registration is unavailable until PostgreSQL is online.
            </AlertDescription>
          </Alert>
        ) : isFirstRun ? (
          <Alert className="border-primary/35 bg-primary/10 text-foreground">
            <ShieldCheckIcon weight="fill" className="text-primary" />
            <AlertTitle className="text-foreground">
              First-time setup is open
            </AlertTitle>
            <AlertDescription className="text-zinc-300">
              Only the first email/password registration receives{" "}
              <span className="font-mono text-xs text-primary">admin</span>{" "}
              privileges. Subsequent registrations and OAuth logins are locked
              pending approval.
            </AlertDescription>
          </Alert>
        ) : (
          <Alert className="border-white/14 bg-white/4 text-foreground">
            <LockKeyIcon weight="bold" className="text-primary" />
            <AlertTitle className="text-foreground">
              Admin approval required
            </AlertTitle>
            <AlertDescription className="text-muted-foreground">
              This account will be created as{" "}
              <span className="font-mono text-xs text-foreground">user</span>{" "}
              with sign-in disabled until an existing administrator approves it.
            </AlertDescription>
          </Alert>
        )}

        <AnimatePresence mode="wait">
          {formError ? (
            <motion.div
              key={formError}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              <Alert
                variant="destructive"
                className="border-destructive/35 bg-destructive/12"
              >
                <WarningCircleIcon weight="fill" />
                <AlertTitle>Unable to register</AlertTitle>
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <form
          onSubmit={form.handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(form.formState.errors.name)}>
              <FieldLabel htmlFor="register-name">Full name</FieldLabel>
              <Input
                id="register-name"
                type="text"
                autoComplete="name"
                placeholder="Alex Rivera"
                aria-invalid={Boolean(form.formState.errors.name)}
                className="h-11 rounded-2xl border-white/10 bg-black/45 px-4 text-foreground placeholder:text-zinc-500"
                {...form.register("name")}
              />
              <FieldError errors={[form.formState.errors.name]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.email)}>
              <FieldLabel htmlFor="register-email">Email</FieldLabel>
              <Input
                id="register-email"
                type="email"
                autoComplete="email"
                placeholder="admin@example.com"
                aria-invalid={Boolean(form.formState.errors.email)}
                className="h-11 rounded-2xl border-white/10 bg-black/45 px-4 text-foreground placeholder:text-zinc-500"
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
                  placeholder="Enter ADMIN_SETUP_TOKEN"
                  aria-invalid={Boolean(form.formState.errors.setupToken)}
                  className="h-11 rounded-2xl border-primary/25 bg-black/45 px-4 font-mono text-sm text-foreground placeholder:text-zinc-500"
                  {...form.register("setupToken")}
                />
                <FieldDescription className="text-xs">
                  Configured via{" "}
                  <span className="font-mono text-foreground">
                    ADMIN_SETUP_TOKEN
                  </span>{" "}
                  on this server.
                </FieldDescription>
                <FieldError errors={[form.formState.errors.setupToken]} />
              </Field>
            ) : null}

            <Field data-invalid={Boolean(form.formState.errors.password)}>
              <FieldLabel htmlFor="register-password">Password</FieldLabel>
              <div className="relative">
                <Input
                  id="register-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Create a strong password"
                  aria-invalid={Boolean(form.formState.errors.password)}
                  className="h-11 rounded-2xl border-white/10 bg-black/45 ps-4 pe-11 text-foreground placeholder:text-zinc-500"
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
              <PasswordChecklist password={watchedPassword ?? ""} />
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
                  autoComplete="new-password"
                  placeholder="Re-enter your password"
                  aria-invalid={Boolean(form.formState.errors.confirmPassword)}
                  className="h-11 rounded-2xl border-white/10 bg-black/45 ps-4 pe-11 text-foreground placeholder:text-zinc-500"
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
            isDisabled={dbUnavailable || form.formState.isSubmitting}
            className="h-11 w-full rounded-full font-bold"
          >
            {form.formState.isSubmitting ? (
              <>
                <Spinner />
                {isFirstRun ? "Creating admin…" : "Submitting request…"}
              </>
            ) : (
              <>
                {isFirstRun ? "Create admin account" : "Submit access request"}
                <ArrowRightIcon weight="bold" />
              </>
            )}
          </Button>
        </form>

        {googleOAuthEnabled && !isFirstRun ? (
          <>
            <FieldSeparator>
              <span className="bg-[#0b0b0e] px-2 text-xs text-muted-foreground">
                already approved?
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

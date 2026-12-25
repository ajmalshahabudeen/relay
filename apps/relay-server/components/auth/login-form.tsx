"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "motion/react";
import { Controller, useForm } from "react-hook-form";
import {
  ArrowRightIcon,
  CheckCircleIcon,
  EyeIcon,
  EyeSlashIcon,
  PaperPlaneTiltIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { authClient } from "@workspace/auth/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@workspace/ui/components/input-otp";
import { Spinner } from "@workspace/ui/components/spinner";
import { AuthShell } from "@/components/auth/auth-shell";
import { GoogleOAuthButton } from "@/components/auth/google-oauth-button";
import { mapAuthQueryError, sanitizeCallbackUrl } from "@/lib/auth-errors";
import {
  loginSchema,
  twoFactorOtpSchema,
  type LoginInput,
  type TwoFactorOtpInput,
} from "@/lib/auth-schemas";

type TwoFactorMethod = "totp" | "otp";

const inputClass =
  "h-11 rounded-2xl border-white/10 bg-[#0a0a0c] px-4 text-foreground placeholder:text-zinc-500";

export function LoginForm({
  isFirstRun,
  googleOAuthEnabled,
  dbUnavailable = false,
  nextUrl,
  registeredFlag,
  resetFlag,
  errorCode,
}: {
  isFirstRun: boolean;
  googleOAuthEnabled: boolean;
  dbUnavailable?: boolean;
  nextUrl?: string;
  registeredFlag?: string;
  resetFlag?: string;
  errorCode?: string;
}) {
  const router = useRouter();
  const safeNext = sanitizeCallbackUrl(nextUrl);

  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string>(
    mapAuthQueryError(errorCode) ?? ""
  );
  const [step, setStep] = useState<"credentials" | "two-factor">("credentials");
  const [twoFactorMethod, setTwoFactorMethod] =
    useState<TwoFactorMethod>("totp");
  const [otpSent, setOtpSent] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);

  const loginForm = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
      rememberMe: true,
    },
  });

  const twoFactorForm = useForm<TwoFactorOtpInput>({
    resolver: zodResolver(twoFactorOtpSchema),
    defaultValues: {
      code: "",
    },
  });

  const onSubmitCredentials = async (values: LoginInput) => {
    setFormError("");
    try {
      const result = await authClient.signIn.email({
        email: values.email,
        password: values.password,
        rememberMe: values.rememberMe,
      });

      if (result.error) {
        setFormError(
          result.error.message || "Invalid credentials or access denied."
        );
        return;
      }

      const payload = result.data as { twoFactorRedirect?: boolean } | null;
      if (payload?.twoFactorRedirect) {
        setStep("two-factor");
        setTwoFactorMethod("totp");
        setOtpSent(false);
        twoFactorForm.reset({ code: "" });
        return;
      }

      router.replace(safeNext);
      router.refresh();
    } catch {
      setFormError("Could not reach the server. Please try again.");
    }
  };

  const handleSendEmailOtp = async () => {
    setFormError("");
    setSendingOtp(true);
    try {
      const result = await authClient.twoFactor.sendOtp();
      if (result.error) {
        setFormError(
          result.error.message || "Unable to send verification code."
        );
        return;
      }
      setTwoFactorMethod("otp");
      setOtpSent(true);
      toast.success("Verification code sent.");
    } catch {
      setFormError("Unable to send verification code.");
    } finally {
      setSendingOtp(false);
    }
  };

  const onSubmitTwoFactor = async (values: TwoFactorOtpInput) => {
    setFormError("");
    try {
      const result =
        twoFactorMethod === "otp"
          ? await authClient.twoFactor.verifyOtp({ code: values.code })
          : await authClient.twoFactor.verifyTotp({ code: values.code });

      if (result.error) {
        setFormError(
          result.error.message || "Invalid or expired verification code."
        );
        return;
      }

      router.replace(safeNext);
      router.refresh();
    } catch {
      setFormError("Unable to verify code. Please try again.");
    }
  };

  const showAdminRegisteredBanner = registeredFlag === "admin";
  const showResetSuccessBanner = resetFlag === "success";

  return (
    <AuthShell
      title={step === "two-factor" ? "Two-factor code" : "Sign in"}
      description={
        step === "two-factor"
          ? twoFactorMethod === "otp"
            ? "Enter the 6-digit code sent to your email."
            : "Enter the 6-digit code from your authenticator app."
          : "Use your administrator account."
      }
      footer={
        step === "two-factor" ? (
          <button
            type="button"
            onClick={() => {
              setStep("credentials");
              setFormError("");
            }}
            className="font-medium text-foreground underline underline-offset-4 transition-colors hover:text-primary"
          >
            Back to sign in
          </button>
        ) : (
          <span>
            {isFirstRun ? "First time here? " : "Need an account? "}
            <Link
              href="/register"
              className="font-semibold text-primary underline underline-offset-4 transition-colors hover:text-primary/80"
            >
              {isFirstRun ? "Set up admin" : "Request access"}
            </Link>
          </span>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {dbUnavailable ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
          >
            <WarningCircleIcon weight="fill" className="mt-0.5 size-4 shrink-0" />
            <span>Database is offline. Try again in a moment.</span>
          </p>
        ) : null}

        {isFirstRun && !showAdminRegisteredBanner ? (
          <p className="flex items-start gap-2 text-xs leading-relaxed text-zinc-300">
            <CheckCircleIcon
              weight="fill"
              className="mt-0.5 size-4 shrink-0 text-primary"
            />
            <span>
              No admin exists yet.{" "}
              <Link
                href="/register"
                className="font-semibold text-primary underline underline-offset-4"
              >
                Create the first account
              </Link>
              .
            </span>
          </p>
        ) : null}

        {showAdminRegisteredBanner ? (
          <p className="flex items-center gap-2 text-xs text-primary">
            <CheckCircleIcon weight="fill" className="size-4 shrink-0" />
            Admin account created. Sign in below.
          </p>
        ) : null}

        {showResetSuccessBanner ? (
          <p className="flex items-center gap-2 text-xs text-primary">
            <CheckCircleIcon weight="fill" className="size-4 shrink-0" />
            Password updated. Sign in below.
          </p>
        ) : null}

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

        <AnimatePresence mode="wait">
          {step === "credentials" ? (
            <motion.div
              key="credentials-step"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="flex flex-col gap-5"
            >
              <form
                onSubmit={loginForm.handleSubmit(onSubmitCredentials)}
                autoComplete="off"
                noValidate
                className="flex flex-col gap-5"
              >
                <FieldGroup className="gap-4">
                  <Field data-invalid={Boolean(loginForm.formState.errors.email)}>
                    <FieldLabel htmlFor="login-email">Email</FieldLabel>
                    <Input
                      id="login-email"
                      type="email"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="name@example.com"
                      aria-invalid={Boolean(loginForm.formState.errors.email)}
                      className={inputClass}
                      {...loginForm.register("email")}
                    />
                    <FieldError errors={[loginForm.formState.errors.email]} />
                  </Field>

                  <Field
                    data-invalid={Boolean(loginForm.formState.errors.password)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor="login-password">Password</FieldLabel>
                      <Link
                        href="/forgot-password"
                        className="text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
                      >
                        Forgot?
                      </Link>
                    </div>
                    <div className="relative">
                      <Input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="off"
                        placeholder="Enter password"
                        aria-invalid={Boolean(
                          loginForm.formState.errors.password
                        )}
                        className={`${inputClass} pe-11`}
                        {...loginForm.register("password")}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? "Hide password" : "Show password"
                        }
                        className="absolute inset-y-0 end-0 inline-flex w-11 items-center justify-center rounded-e-2xl text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        {showPassword ? (
                          <EyeSlashIcon weight="bold" className="size-4" />
                        ) : (
                          <EyeIcon weight="bold" className="size-4" />
                        )}
                      </button>
                    </div>
                    <FieldError
                      errors={[loginForm.formState.errors.password]}
                    />
                  </Field>

                  <Controller
                    control={loginForm.control}
                    name="rememberMe"
                    render={({ field }) => (
                      <Field
                        orientation="horizontal"
                        className="items-center gap-2.5"
                      >
                        <Checkbox
                          id="login-remember"
                          isSelected={field.value}
                          onChange={field.onChange}
                        />
                        <FieldLabel
                          htmlFor="login-remember"
                          className="cursor-pointer text-xs font-normal text-muted-foreground"
                        >
                          Keep me signed in
                        </FieldLabel>
                      </Field>
                    )}
                  />
                </FieldGroup>

                <Button
                  type="submit"
                  size="lg"
                  isDisabled={loginForm.formState.isSubmitting}
                  className="h-11 w-full rounded-full font-bold"
                >
                  {loginForm.formState.isSubmitting ? (
                    <>
                      <Spinner />
                      Signing in…
                    </>
                  ) : (
                    <>
                      Sign in
                      <ArrowRightIcon weight="bold" />
                    </>
                  )}
                </Button>
              </form>

              {googleOAuthEnabled ? (
                <>
                  <FieldSeparator>
                    <span className="bg-[#0a0a0c] px-2 text-xs text-muted-foreground">
                      or
                    </span>
                  </FieldSeparator>

                  <div className="flex flex-col gap-2">
                    <GoogleOAuthButton
                      callbackURL={safeNext}
                      disabled={loginForm.formState.isSubmitting}
                      onError={setFormError}
                    />
                    <p className="text-center text-xs text-muted-foreground">
                      Approved accounts only.
                    </p>
                  </div>
                </>
              ) : null}
            </motion.div>
          ) : (
            <motion.form
              key="two-factor-step"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onSubmit={twoFactorForm.handleSubmit(onSubmitTwoFactor)}
              autoComplete="off"
              noValidate
              className="flex flex-col gap-5"
            >
              <FieldGroup className="gap-4">
                <Field
                  data-invalid={Boolean(twoFactorForm.formState.errors.code)}
                  className="items-center"
                >
                  <FieldLabel htmlFor="two-factor-code">
                    Security code
                  </FieldLabel>
                  <Controller
                    control={twoFactorForm.control}
                    name="code"
                    render={({ field }) => (
                      <InputOTP
                        id="two-factor-code"
                        maxLength={6}
                        autoComplete="off"
                        value={field.value}
                        onChange={field.onChange}
                        containerClassName="justify-center"
                      >
                        <InputOTPGroup>
                          {[0, 1, 2, 3, 4, 5].map((idx) => (
                            <InputOTPSlot
                              key={idx}
                              index={idx}
                              className="size-11 border-white/14 bg-[#0a0a0c] text-base font-bold text-foreground"
                            />
                          ))}
                        </InputOTPGroup>
                      </InputOTP>
                    )}
                  />
                  {otpSent ? (
                    <FieldDescription className="text-center text-xs">
                      Code sent. Expires in 5 minutes.
                    </FieldDescription>
                  ) : null}
                  <FieldError errors={[twoFactorForm.formState.errors.code]} />
                </Field>
              </FieldGroup>

              <Button
                type="submit"
                size="lg"
                isDisabled={twoFactorForm.formState.isSubmitting}
                className="h-11 w-full rounded-full font-bold"
              >
                {twoFactorForm.formState.isSubmitting ? (
                  <>
                    <Spinner />
                    Verifying…
                  </>
                ) : (
                  <>
                    Verify
                    <ArrowRightIcon weight="bold" />
                  </>
                )}
              </Button>

              <div className="flex flex-wrap items-center justify-center gap-4 text-xs">
                <button
                  type="button"
                  disabled={sendingOtp}
                  onClick={() => {
                    void handleSendEmailOtp();
                  }}
                  className="inline-flex items-center gap-1.5 font-medium text-primary transition-colors hover:text-primary/80 disabled:opacity-50"
                >
                  {sendingOtp ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <PaperPlaneTiltIcon weight="bold" className="size-3.5" />
                  )}
                  {otpSent ? "Resend code" : "Email code instead"}
                </button>
                {twoFactorMethod === "otp" ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTwoFactorMethod("totp");
                      setFormError("");
                    }}
                    className="font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Use authenticator app
                  </button>
                ) : null}
              </div>
            </motion.form>
          )}
        </AnimatePresence>
      </div>
    </AuthShell>
  );
}

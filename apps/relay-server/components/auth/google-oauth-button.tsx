"use client";

import { useState } from "react";
import { GoogleLogoIcon } from "@phosphor-icons/react";
import { authClient } from "@workspace/auth/client";
import { Button } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";

export function GoogleOAuthButton({
  callbackURL = "/dashboard",
  disabled = false,
  label = "Continue with Google",
  onError,
}: {
  callbackURL?: string;
  disabled?: boolean;
  label?: string;
  onError: (message: string) => void;
}) {
  const [pending, setPending] = useState(false);

  const handleGoogleSignIn = async () => {
    setPending(true);
    onError("");
    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL: "/login?error=oauth_error",
      });
      if (result.error) {
        onError(
          result.error.message ||
            "Google sign-in is restricted to approved administrator accounts."
        );
        setPending(false);
      }
    } catch {
      onError(
        "Unable to start Google sign-in. Confirm this account has administrator access."
      );
      setPending(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      isDisabled={disabled || pending}
      onPress={() => {
        void handleGoogleSignIn();
      }}
      className="h-11 w-full rounded-full border-white/14 bg-white/4 font-semibold text-foreground hover:bg-white/10"
    >
      {pending ? <Spinner /> : <GoogleLogoIcon weight="bold" className="size-4" />}
      {label}
    </Button>
  );
}

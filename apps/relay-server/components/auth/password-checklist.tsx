"use client";

import { CheckCircleIcon, CircleIcon } from "@phosphor-icons/react";
import { cn } from "@workspace/ui/lib/utils";
import { passwordRules } from "@/lib/auth-schemas";

export function PasswordChecklist({
  password,
  className,
}: {
  password: string;
  className?: string;
}) {
  return (
    <ul
      aria-label="Password requirements"
      className={cn("grid grid-cols-1 gap-1.5 sm:grid-cols-2", className)}
    >
      {passwordRules.map((rule) => {
        const met = rule.test(password);
        return (
          <li
            key={rule.id}
            className={
              met
                ? "flex items-center gap-1.5 text-xs text-primary transition-colors"
                : "flex items-center gap-1.5 text-xs text-muted-foreground transition-colors"
            }
          >
            {met ? (
              <CheckCircleIcon weight="fill" className="size-3.5 shrink-0" />
            ) : (
              <CircleIcon weight="bold" className="size-3.5 shrink-0 opacity-55" />
            )}
            <span>{rule.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

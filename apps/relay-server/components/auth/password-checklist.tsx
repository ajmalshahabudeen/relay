"use client";

import { CheckCircleIcon, CircleIcon } from "@phosphor-icons/react";
import { passwordRules } from "@/lib/auth-schemas";

export function PasswordChecklist({ password }: { password: string }) {
  return (
    <ul
      aria-label="Password requirements"
      className="grid grid-cols-1 gap-1.5 rounded-2xl border border-white/8 bg-black/35 p-3 sm:grid-cols-2"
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
              <CircleIcon weight="bold" className="size-3.5 shrink-0 opacity-60" />
            )}
            <span>{rule.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

"use client";

import { useEffect, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { EyeIcon, EyeSlashIcon, UserPlusIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import { cn } from "@workspace/ui/lib/utils";
import {
  createUserSchema,
  type AdminUserRecord,
  type CreateUserInput,
} from "@/lib/user-types";

export function CreateUserDialog({
  isOpen,
  onOpenChange,
  onCreated,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (user: AdminUserRecord) => void;
}) {
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const form = useForm<CreateUserInput>({
    resolver: zodResolver(createUserSchema),
    defaultValues: {
      authMode: "email",
      name: "",
      email: "",
      username: "",
      password: "",
      role: "user",
      emailVerified: true,
    },
  });

  const authMode = form.watch("authMode");

  useEffect(() => {
    if (!isOpen) {
      setServerError(null);
      setShowPassword(false);
      form.reset({
        authMode: "email",
        name: "",
        email: "",
        username: "",
        password: "",
        role: "user",
        emailVerified: true,
      });
    }
  }, [form, isOpen]);

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const payload = (await response.json().catch(() => null)) as {
        user?: AdminUserRecord;
        error?: string;
      } | null;

      if (!response.ok || !payload?.user) {
        setServerError(payload?.error || "Unable to create user.");
        return;
      }

      toast.success(
        values.authMode === "username"
          ? `Created @${values.username} (${values.role}).`
          : `Created ${values.email} (${values.role}).`
      );
      onCreated(payload.user);
      onOpenChange(false);
    } catch {
      setServerError("Network error while creating user.");
    }
  });

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      className="relay-glass-deep border border-white/14 bg-[#0a0a0c] sm:max-w-[460px]"
    >
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-lg font-bold text-foreground">
          <UserPlusIcon weight="bold" className="size-5 text-primary" />
          Add user
        </DialogTitle>
        <DialogDescription className="text-xs text-muted-foreground">
          Create an admin or client-side normal user with email or username-only
          credentials.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={onSubmit} autoComplete="off" className="flex flex-col gap-4">
        {/* Account credential mode */}
        <div className="grid grid-cols-2 gap-1 rounded-full bg-white/5 p-1 ring-1 ring-white/10">
          <button
            type="button"
            onClick={() => {
              form.setValue("authMode", "email");
              form.clearErrors(["email", "username"]);
            }}
            className={cn(
              "rounded-full py-1.5 text-xs font-semibold transition-colors",
              authMode === "email"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Email + password
          </button>
          <button
            type="button"
            onClick={() => {
              form.setValue("authMode", "username");
              form.clearErrors(["email", "username"]);
            }}
            className={cn(
              "rounded-full py-1.5 text-xs font-semibold transition-colors",
              authMode === "username"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Username only
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="create-user-name" className="text-xs text-zinc-300">
            Display name
          </Label>
          <Input
            id="create-user-name"
            placeholder="Alex Rivera"
            autoComplete="off"
            {...form.register("name")}
            className="border-white/12 bg-[#0a0a0c]"
          />
          {form.formState.errors.name ? (
            <p className="text-xs text-rose-400">
              {form.formState.errors.name.message}
            </p>
          ) : null}
        </div>

        {authMode === "email" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-user-email" className="text-xs text-zinc-300">
              Email address
            </Label>
            <Input
              id="create-user-email"
              type="email"
              placeholder="alex@example.com"
              autoComplete="off"
              spellCheck={false}
              {...form.register("email")}
              className="border-white/12 bg-[#0a0a0c]"
            />
            {form.formState.errors.email ? (
              <p className="text-xs text-rose-400">
                {form.formState.errors.email.message}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="create-user-username" className="text-xs text-zinc-300">
            Username{authMode === "email" ? " (optional)" : ""}
          </Label>
          <Input
            id="create-user-username"
            placeholder="alex.rivera"
            autoComplete="off"
            spellCheck={false}
            {...form.register("username")}
            className="border-white/12 bg-[#0a0a0c]"
          />
          {form.formState.errors.username ? (
            <p className="text-xs text-rose-400">
              {form.formState.errors.username.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="create-user-password" className="text-xs text-zinc-300">
            Password
          </Label>
          <div className="relative">
            <Input
              id="create-user-password"
              type={showPassword ? "text" : "password"}
              placeholder="Minimum 8 characters"
              autoComplete="new-password"
              {...form.register("password")}
              className="border-white/12 bg-[#0a0a0c] pe-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute inset-y-0 end-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
            >
              {showPassword ? (
                <EyeSlashIcon weight="bold" className="size-4" />
              ) : (
                <EyeIcon weight="bold" className="size-4" />
              )}
            </button>
          </div>
          {form.formState.errors.password ? (
            <p className="text-xs text-rose-400">
              {form.formState.errors.password.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-zinc-300">Role</Label>
            <Controller
              control={form.control}
              name="role"
              render={({ field }) => (
                <Select
                  selectedKey={field.value}
                  onSelectionChange={(key) => {
                    if (key === "admin" || key === "user") {
                      field.onChange(key);
                    }
                  }}
                  className="w-40"
                >
                  <SelectTrigger className="border-white/12 bg-[#0a0a0c]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="relay-glass-deep border border-white/14">
                    <SelectItem id="user">User (client)</SelectItem>
                    <SelectItem id="admin">Admin</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </div>

          {authMode === "email" ? (
            <Controller
              control={form.control}
              name="emailVerified"
              render={({ field }) => (
                <div className="flex items-center gap-2.5 pt-5">
                  <Switch
                    isSelected={Boolean(field.value)}
                    onChange={field.onChange}
                    aria-label="Mark email verified"
                  />
                  <span className="text-xs text-zinc-300">Verified email</span>
                </div>
              )}
            />
          ) : (
            <p className="max-w-[200px] pt-4 text-[11px] leading-snug text-muted-foreground">
              Stored without requiring a real email address for client login.
            </p>
          )}
        </div>

        {serverError ? (
          <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-rose-500/20">
            {serverError}
          </p>
        ) : null}

        <DialogFooter className="pt-2">
          <Button
            type="button"
            variant="ghost"
            onPress={() => onOpenChange(false)}
            className="rounded-full"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            isDisabled={form.formState.isSubmitting}
            className="rounded-full bg-primary px-5 font-semibold text-primary-foreground hover:bg-primary/90"
          >
            {form.formState.isSubmitting ? (
              <Spinner className="size-3.5" />
            ) : null}
            Create user
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

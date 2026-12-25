"use client";

import { useState } from "react";
import {
  ArrowsClockwiseIcon,
  CheckIcon,
  CopyIcon,
  LightningIcon,
} from "@phosphor-icons/react";
import { Button } from "@workspace/ui/components/button";
import {
  Popover,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import { Separator } from "@workspace/ui/components/separator";
import { cn } from "@workspace/ui/lib/utils";
import { useRealtime, type WsConnectionStatus } from "./realtime-provider";

function getSignalProfile(
  status: WsConnectionStatus,
  pingMs: number | null
): {
  bars: number;
  label: string;
  barColor: string;
  textColor: string;
  dotColor: string;
} {
  if (status === "offline") {
    return {
      bars: 0,
      label: "Offline",
      barColor: "bg-rose-500",
      textColor: "text-rose-400",
      dotColor: "bg-rose-500",
    };
  }
  if (status === "connecting" || status === "reconnecting") {
    return {
      bars: 1,
      label: status === "reconnecting" ? "Reconnecting" : "Connecting",
      barColor: "bg-amber-400",
      textColor: "text-amber-300",
      dotColor: "bg-amber-400 animate-pulse",
    };
  }
  if (pingMs === null) {
    return {
      bars: 3,
      label: "Connected",
      barColor: "bg-primary",
      textColor: "text-foreground",
      dotColor: "bg-primary",
    };
  }
  if (pingMs < 80) {
    return {
      bars: 4,
      label: "Excellent",
      barColor: "bg-primary",
      textColor: "text-primary",
      dotColor: "bg-primary",
    };
  }
  if (pingMs < 180) {
    return {
      bars: 3,
      label: "Good",
      barColor: "bg-primary",
      textColor: "text-primary",
      dotColor: "bg-primary",
    };
  }
  if (pingMs < 350) {
    return {
      bars: 2,
      label: "Fair",
      barColor: "bg-amber-400",
      textColor: "text-amber-300",
      dotColor: "bg-amber-400",
    };
  }
  return {
    bars: 1,
    label: "Weak",
    barColor: "bg-rose-400",
    textColor: "text-rose-400",
    dotColor: "bg-rose-400",
  };
}

function SignalBars({
  bars,
  activeColor,
  pulse = false,
  className,
}: {
  bars: number;
  activeColor: string;
  pulse?: boolean;
  className?: string;
}) {
  const heights = ["h-[5px]", "h-[8px]", "h-[11px]", "h-[14px]"];
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex items-end gap-[2px]", className)}
    >
      {heights.map((height, idx) => {
        const active = idx < bars;
        return (
          <span
            key={height}
            className={cn(
              "w-[3px] rounded-full transition-colors",
              height,
              active ? activeColor : "bg-white/18",
              pulse && active && "animate-pulse"
            )}
          />
        );
      })}
    </span>
  );
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatUptime(seconds: number | undefined): string {
  if (seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ${seconds % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function SignalIndicator() {
  const rt = useRealtime();
  const [copied, setCopied] = useState(false);

  const profile = getSignalProfile(rt.status, rt.pingMs);
  const maxSample = Math.max(40, ...rt.samples);

  const handleCopyUrl = async () => {
    if (!rt.wsUrl) return;
    try {
      await navigator.clipboard.writeText(rt.wsUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable.
    }
  };

  return (
    <PopoverTrigger>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Realtime signal ${profile.label}${rt.pingMs !== null ? `, ${rt.pingMs} milliseconds` : ""}`}
        className="h-9 gap-2 rounded-full border border-white/10 bg-white/4 px-3 text-foreground hover:bg-white/10"
      >
        <SignalBars
          bars={profile.bars}
          activeColor={profile.barColor}
          pulse={rt.status === "connecting" || rt.status === "reconnecting"}
        />
        <span
          className={cn(
            "text-xs font-semibold tabular-nums",
            rt.status === "connected" ? "text-foreground" : profile.textColor
          )}
        >
          {rt.status === "connected" && rt.pingMs !== null
            ? `${rt.pingMs} ms`
            : rt.status === "connecting"
              ? "…"
              : rt.status === "reconnecting"
                ? "Retry"
                : "Off"}
        </span>
      </Button>

      <Popover
        placement="bottom end"
        offset={8}
        className="relay-glass-deep w-[332px] max-w-[calc(100vw-1.5rem)] gap-3.5 border border-white/14 p-4 shadow-2xl"
      >
        <PopoverHeader className="flex-row items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <PopoverTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <span className={cn("size-2 rounded-full", profile.dotColor)} />
              Realtime link
            </PopoverTitle>
            <PopoverDescription className="text-xs text-muted-foreground">
              {profile.label}
              {rt.status === "connected" && rt.pingMs !== null
                ? ` · ${rt.pingMs} ms round-trip`
                : ""}
            </PopoverDescription>
          </div>
          <SignalBars
            bars={profile.bars}
            activeColor={profile.barColor}
            pulse={rt.status === "connecting" || rt.status === "reconnecting"}
            className="pt-1"
          />
        </PopoverHeader>

        {rt.error ? (
          <p className="rounded-2xl bg-rose-500/10 px-3 py-2 text-xs text-rose-300 ring-1 ring-rose-500/20">
            {rt.error}
          </p>
        ) : null}

        {/* Latency metrics + mini sparkline */}
        <div className="flex flex-col gap-2.5 rounded-2xl bg-white/4 p-3 ring-1 ring-white/8">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Ping
              </span>
              <span className="text-sm font-bold tabular-nums text-foreground">
                {rt.pingMs !== null ? `${rt.pingMs} ms` : "—"}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Average
              </span>
              <span className="text-sm font-bold tabular-nums text-foreground">
                {rt.avgPingMs !== null ? `${rt.avgPingMs} ms` : "—"}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Jitter
              </span>
              <span className="text-sm font-bold tabular-nums text-foreground">
                {rt.jitterMs !== null ? `${rt.jitterMs} ms` : "—"}
              </span>
            </div>
          </div>

          <div
            aria-label="Recent ping latency samples"
            className="flex h-8 items-end gap-1 pt-1"
          >
            {Array.from({ length: 12 }).map((_, idx) => {
              const offset = idx - (12 - rt.samples.length);
              const val = offset >= 0 ? rt.samples[offset] : undefined;
              const pct =
                val !== undefined ? Math.max(18, Math.round((val / maxSample) * 100)) : 12;
              return (
                <span
                  key={idx}
                  title={val !== undefined ? `${val} ms` : "Waiting"}
                  className={cn(
                    "flex-1 rounded-full transition-all",
                    val === undefined
                      ? "bg-white/10"
                      : val < 180
                        ? "bg-primary/80"
                        : val < 350
                          ? "bg-amber-400/80"
                          : "bg-rose-400/85"
                  )}
                  style={{ height: `${pct}%` }}
                />
              );
            })}
          </div>
        </div>

        {/* Connection details */}
        <dl className="flex flex-col gap-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="shrink-0 text-muted-foreground">Endpoint</dt>
            <dd className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-foreground">
              <span className="truncate">{rt.wsUrl || "Resolving…"}</span>
              {rt.wsUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyUrl();
                  }}
                  aria-label="Copy WebSocket endpoint"
                  className="shrink-0 rounded-md p-0.5 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground"
                >
                  {copied ? (
                    <CheckIcon weight="bold" className="size-3 text-primary" />
                  ) : (
                    <CopyIcon weight="bold" className="size-3" />
                  )}
                </button>
              ) : null}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Your address</dt>
            <dd className="truncate font-mono text-[11px] text-foreground">
              {rt.clientAddress || "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Connection ID</dt>
            <dd className="truncate font-mono text-[11px] text-foreground">
              {rt.connectionId || "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Active clients</dt>
            <dd className="tabular-nums text-foreground">
              {rt.activeConnections}
              {rt.reconnectCount > 0 ? ` · ${rt.reconnectCount} retries` : ""}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Last pong</dt>
            <dd className="tabular-nums text-foreground">
              {formatTime(rt.lastPongAt)}
            </dd>
          </div>
        </dl>

        <Separator className="bg-white/10" />

        {/* Backend sync status */}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Database</dt>
            <dd
              className={cn(
                "tabular-nums font-medium",
                rt.services?.postgres.ok ? "text-primary" : "text-rose-400"
              )}
            >
              {rt.services
                ? rt.services.postgres.ok
                  ? `${rt.services.postgres.latencyMs} ms`
                  : "Down"
                : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Redis</dt>
            <dd
              className={cn(
                "tabular-nums font-medium",
                rt.services?.redis.ok ? "text-primary" : "text-rose-400"
              )}
            >
              {rt.services
                ? rt.services.redis.ok
                  ? `${rt.services.redis.latencyMs} ms`
                  : "Down"
                : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">DB sync</dt>
            <dd
              className={cn(
                "font-medium",
                rt.services?.realtime.postgresListen
                  ? "text-foreground"
                  : "text-muted-foreground"
              )}
            >
              {rt.services?.realtime.postgresListen ? "Live" : "Idle"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Pub/Sub</dt>
            <dd
              className={cn(
                "font-medium",
                rt.services?.realtime.redisPubSub
                  ? "text-foreground"
                  : "text-muted-foreground"
              )}
            >
              {rt.services?.realtime.redisPubSub ? "Live" : "Idle"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Uptime</dt>
            <dd className="tabular-nums text-foreground">
              {formatUptime(rt.services?.realtime.uptimeSeconds)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">Version</dt>
            <dd className="font-mono text-foreground">
              {rt.serverVersion || "—"}
            </dd>
          </div>
        </dl>

        <div className="flex items-center gap-2 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onPress={() => rt.pingNow()}
            className="h-8 flex-1 rounded-full border-white/12 bg-white/5 text-xs font-semibold text-foreground hover:bg-white/10"
          >
            <LightningIcon weight="bold" className="size-3.5 text-primary" />
            Ping now
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onPress={() => rt.reconnect()}
            className="h-8 flex-1 rounded-full border-white/12 bg-white/5 text-xs font-semibold text-foreground hover:bg-white/10"
          >
            <ArrowsClockwiseIcon weight="bold" className="size-3.5" />
            Reconnect
          </Button>
        </div>
      </Popover>
    </PopoverTrigger>
  );
}

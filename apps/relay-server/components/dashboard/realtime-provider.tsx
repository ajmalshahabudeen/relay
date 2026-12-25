"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReconnectingWebSocket from "partysocket/ws";

export type WsConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

export type RealtimeEventEnvelope = {
  type: string;
  timestamp: string;
  data: Record<string, unknown>;
};

export type ServiceProbeState = {
  postgres: { ok: boolean; latencyMs: number; error?: string | null };
  redis: { ok: boolean; latencyMs: number; error?: string | null };
  realtime: {
    activeConnections: number;
    redisPubSub: boolean;
    postgresListen: boolean;
    uptimeSeconds: number;
  };
};

export type HealthMonitorSummary = {
  status: string;
  updatedAt: string | null;
};

export type RealtimeContextValue = {
  status: WsConnectionStatus;
  pingMs: number | null;
  avgPingMs: number | null;
  jitterMs: number | null;
  samples: number[];
  wsUrl: string | null;
  connectionId: string | null;
  clientAddress: string | null;
  serverVersion: string | null;
  host: string | null;
  connectedAt: string | null;
  lastPongAt: string | null;
  lastEventAt: string | null;
  reconnectCount: number;
  activeConnections: number;
  services: ServiceProbeState | null;
  healthMonitor: HealthMonitorSummary | null;
  error: string | null;
  pingNow: () => void;
  reconnect: () => void;
  subscribe: (
    eventType: string,
    handler: (event: RealtimeEventEnvelope) => void
  ) => () => void;
};

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

const MAX_SAMPLES = 12;
const PING_INTERVAL_MS = 3000;

function buildWsBaseUrl(wsPort: number, wsUrlOverride: string | null): string {
  if (wsUrlOverride) {
    return wsUrlOverride.replace(/\/+$/, "");
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.hostname}:${wsPort}/ws`;
}

function computeAvg(samples: number[]): number | null {
  if (samples.length === 0) return null;
  const total = samples.reduce((sum, n) => sum + n, 0);
  return Math.round(total / samples.length);
}

function computeJitter(samples: number[]): number | null {
  if (samples.length < 2) return null;
  let diffs = 0;
  for (let i = 1; i < samples.length; i += 1) {
    diffs += Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0));
  }
  return Math.round(diffs / (samples.length - 1));
}

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<WsConnectionStatus>("connecting");
  const [samples, setSamples] = useState<number[]>([]);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [wsUrl, setWsUrl] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [clientAddress, setClientAddress] = useState<string | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [connectedAt, setConnectedAt] = useState<string | null>(null);
  const [lastPongAt, setLastPongAt] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [activeConnections, setActiveConnections] = useState(0);
  const [services, setServices] = useState<ServiceProbeState | null>(null);
  const [healthMonitor, setHealthMonitor] = useState<HealthMonitorSummary | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  const socketRef = useRef<ReconnectingWebSocket | null>(null);
  const pingCountRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);
  const pendingPingTsRef = useRef<number | null>(null);
  const listenersRef = useRef<
    Map<string, Set<(event: RealtimeEventEnvelope) => void>>
  >(new Map());

  const notifyListeners = useCallback((event: RealtimeEventEnvelope) => {
    const exact = listenersRef.current.get(event.type);
    if (exact) {
      for (const handler of exact) {
        handler(event);
      }
    }
    const wildcard = listenersRef.current.get("*");
    if (wildcard) {
      for (const handler of wildcard) {
        handler(event);
      }
    }
  }, []);

  const sendPing = useCallback((includeProbes = false) => {
    const sock = socketRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    pendingPingTsRef.current = now;
    try {
      sock.send(
        JSON.stringify({
          type: "ping",
          clientTs: now,
          includeProbes,
        })
      );
    } catch {
      // Ignore send errors while socket transitions.
    }
  }, []);

  const pingNow = useCallback(() => {
    sendPing(true);
  }, [sendPing]);

  const reconnect = useCallback(() => {
    const sock = socketRef.current;
    if (!sock) return;
    setStatus("reconnecting");
    setError(null);
    sock.reconnect();
  }, []);

  const subscribe = useCallback(
    (
      eventType: string,
      handler: (event: RealtimeEventEnvelope) => void
    ): (() => void) => {
      let set = listenersRef.current.get(eventType);
      if (!set) {
        set = new Set();
        listenersRef.current.set(eventType, set);
      }
      set.add(handler);
      return () => {
        const current = listenersRef.current.get(eventType);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) {
          listenersRef.current.delete(eventType);
        }
      };
    },
    []
  );

  useEffect(() => {
    let disposed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const urlProvider = async (): Promise<string> => {
      const response = await fetch("/api/ws-ticket", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) {
        const errPayload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          errPayload?.error || `WebSocket ticket failed (${response.status})`
        );
      }
      const data = (await response.json()) as {
        ticket: string;
        wsPort: number;
        wsUrlOverride: string | null;
      };
      const base = buildWsBaseUrl(data.wsPort || 38491, data.wsUrlOverride);
      if (!disposed) {
        setWsUrl(base);
      }
      return `${base}?ticket=${encodeURIComponent(data.ticket)}`;
    };

    const socket = new ReconnectingWebSocket(urlProvider, [], {
      minReconnectionDelay: 1000,
      maxReconnectionDelay: 12000,
      reconnectionDelayGrowFactor: 1.5,
      connectionTimeout: 6000,
    });

    socketRef.current = socket;

    const handleOpen = () => {
      if (disposed) return;
      if (hasConnectedOnceRef.current) {
        setReconnectCount((count) => count + 1);
      }
      hasConnectedOnceRef.current = true;
      setStatus("connected");
      setError(null);
      pingCountRef.current = 0;
      sendPing(true);
    };

    const handleMessage = (event: MessageEvent) => {
      if (disposed || typeof event.data !== "string") return;
      let parsed: RealtimeEventEnvelope;
      try {
        parsed = JSON.parse(event.data) as RealtimeEventEnvelope;
      } catch {
        return;
      }

      if (parsed.type === "pong") {
        const clientTs =
          typeof parsed.data.clientTs === "number"
            ? parsed.data.clientTs
            : pendingPingTsRef.current;
        if (typeof clientTs === "number") {
          const rtt = Math.max(1, Math.round(performance.now() - clientTs));
          setPingMs(rtt);
          setSamples((prev) => [...prev.slice(-(MAX_SAMPLES - 1)), rtt]);
        }
        setLastPongAt(parsed.timestamp || new Date().toISOString());
        if (typeof parsed.data.activeConnections === "number") {
          setActiveConnections(parsed.data.activeConnections);
        }
        if (parsed.data.services && typeof parsed.data.services === "object") {
          setServices(parsed.data.services as ServiceProbeState);
        }
        return;
      }

      setLastEventAt(parsed.timestamp || new Date().toISOString());

      if (parsed.type === "welcome") {
        setConnectionId(String(parsed.data.connectionId ?? ""));
        setClientAddress(String(parsed.data.clientAddress ?? ""));
        setServerVersion(String(parsed.data.serverVersion ?? ""));
        setHost(String(parsed.data.host ?? ""));
        setConnectedAt(String(parsed.data.connectedAt ?? parsed.timestamp));
        if (parsed.data.services && typeof parsed.data.services === "object") {
          const svc = parsed.data.services as ServiceProbeState;
          setServices(svc);
          if (typeof svc.realtime?.activeConnections === "number") {
            setActiveConnections(svc.realtime.activeConnections);
          }
        }
        if (
          parsed.data.healthMonitor &&
          typeof parsed.data.healthMonitor === "object"
        ) {
          setHealthMonitor(parsed.data.healthMonitor as HealthMonitorSummary);
        }
      } else if (parsed.type === "presence.count") {
        if (typeof parsed.data.activeConnections === "number") {
          setActiveConnections(parsed.data.activeConnections);
        }
      } else if (parsed.type === "telemetry.tick") {
        const svc = parsed.data as unknown as ServiceProbeState;
        if (svc.postgres && svc.redis && svc.realtime) {
          setServices({
            postgres: svc.postgres,
            redis: svc.redis,
            realtime: svc.realtime,
          });
          setActiveConnections(svc.realtime.activeConnections);
        }
        if (
          parsed.data.healthMonitor &&
          typeof parsed.data.healthMonitor === "object"
        ) {
          setHealthMonitor(parsed.data.healthMonitor as HealthMonitorSummary);
        }
      } else if (parsed.type === "health.update") {
        setHealthMonitor({
          status: String(parsed.data.status ?? "unknown"),
          updatedAt: parsed.timestamp || new Date().toISOString(),
        });
      }

      notifyListeners(parsed);
    };

    const handleClose = () => {
      if (disposed) return;
      setStatus(hasConnectedOnceRef.current ? "reconnecting" : "offline");
    };

    const handleError = () => {
      if (disposed) return;
      setError("Realtime connection interrupted. Retrying…");
    };

    socket.addEventListener("open", handleOpen);
    socket.addEventListener("message", handleMessage);
    socket.addEventListener("close", handleClose);
    socket.addEventListener("error", handleError);

    pingTimer = setInterval(() => {
      pingCountRef.current += 1;
      sendPing(pingCountRef.current % 5 === 0);
    }, PING_INTERVAL_MS);

    const handleOnline = () => {
      if (disposed) return;
      setError(null);
      socket.reconnect();
    };
    const handleOffline = () => {
      if (disposed) return;
      setStatus("offline");
      setError("Browser network is offline.");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      disposed = true;
      if (pingTimer) clearInterval(pingTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      socket.removeEventListener("open", handleOpen);
      socket.removeEventListener("message", handleMessage);
      socket.removeEventListener("close", handleClose);
      socket.removeEventListener("error", handleError);
      socket.close();
      socketRef.current = null;
    };
  }, [notifyListeners, sendPing]);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      status,
      pingMs,
      avgPingMs: computeAvg(samples),
      jitterMs: computeJitter(samples),
      samples,
      wsUrl,
      connectionId,
      clientAddress,
      serverVersion,
      host,
      connectedAt,
      lastPongAt,
      lastEventAt,
      reconnectCount,
      activeConnections,
      services,
      healthMonitor,
      error,
      pingNow,
      reconnect,
      subscribe,
    }),
    [
      activeConnections,
      clientAddress,
      connectedAt,
      connectionId,
      error,
      healthMonitor,
      host,
      lastEventAt,
      lastPongAt,
      pingMs,
      pingNow,
      reconnect,
      reconnectCount,
      samples,
      serverVersion,
      services,
      status,
      subscribe,
      wsUrl,
    ]
  );

  return (
    <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>
  );
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    throw new Error("useRealtime must be used inside <RealtimeProvider>.");
  }
  return ctx;
}

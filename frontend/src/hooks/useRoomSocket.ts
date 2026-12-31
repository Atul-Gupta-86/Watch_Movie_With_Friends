import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerWsMessage } from "../types";

interface UseRoomSocketOptions {
  enabled: boolean;
  onMessage: (msg: ServerWsMessage) => void;
  onLocalOffline: () => void;
  getCurrentTime?: () => number;
}

const HEARTBEAT_INTERVAL_MS = 1500;
const HEARTBEAT_ACK_TIMEOUT_MS = 4500;
const RECONNECT_DELAY_MS = 2000;

export function useRoomSocket({
  enabled,
  onMessage,
  onLocalOffline,
  getCurrentTime,
}: UseRoomSocketOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const onMessageRef = useRef(onMessage);
  const onLocalOfflineRef = useRef(onLocalOffline);
  const getCurrentTimeRef = useRef(getCurrentTime);
  const [isConnected, setIsConnected] = useState(false);

  onMessageRef.current = onMessage;
  onLocalOfflineRef.current = onLocalOffline;
  getCurrentTimeRef.current = getCurrentTime;

  const sendMessage = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let closedByCleanup = false;
    let reconnectTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let lastAckAt = Date.now();

    const clearTimers = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connect = () => {
      if (closedByCleanup) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        lastAckAt = Date.now();
        setIsConnected(true);
        if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);

        heartbeatTimer = window.setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;

          // Detect silent internet drop when OS hasn't closed the TCP socket yet
          if (Date.now() - lastAckAt > HEARTBEAT_ACK_TIMEOUT_MS) {
            setIsConnected(false);
            onLocalOfflineRef.current();
            try {
              ws.close(4000, "Heartbeat ack timeout");
            } catch {
              // Ignore
            }
            return;
          }

          ws.send(
            JSON.stringify({
              type: "heartbeat",
              currentTime: getCurrentTimeRef.current?.() ?? 0,
            })
          );
        }, HEARTBEAT_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        lastAckAt = Date.now();
        try {
          const parsed = JSON.parse(String(event.data)) as ServerWsMessage;
          onMessageRef.current(parsed);
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        setIsConnected(false);
        if (heartbeatTimer !== null) {
          window.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        onLocalOfflineRef.current();
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, RECONNECT_DELAY_MS);
        }
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      };
    };

    const handleBrowserOffline = () => {
      setIsConnected(false);
      sendMessage({ type: "video_event", action: "network_offline" });
      onLocalOfflineRef.current();
      try {
        wsRef.current?.close();
      } catch {
        // Ignore
      }
    };

    const handleBrowserOnline = () => {
      if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
        connect();
      }
    };

    window.addEventListener("offline", handleBrowserOffline);
    window.addEventListener("online", handleBrowserOnline);
    connect();

    return () => {
      closedByCleanup = true;
      window.removeEventListener("offline", handleBrowserOffline);
      window.removeEventListener("online", handleBrowserOnline);
      clearTimers();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [enabled, sendMessage]);

  return { isConnected, sendMessage };
}

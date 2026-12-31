import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerWsMessage } from "../types";

interface UseRoomSocketOptions {
  enabled: boolean;
  onMessage: (msg: ServerWsMessage) => void;
  onLocalOffline: () => void;
  getCurrentTime?: () => number;
}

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

    const connect = () => {
      if (closedByCleanup) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setIsConnected(true);
        if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
        heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "heartbeat",
                currentTime: getCurrentTimeRef.current?.() ?? 0,
              })
            );
          }
        }, 2000);
      };

      ws.onmessage = (event) => {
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
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const handleBrowserOffline = () => {
      sendMessage({ type: "video_event", action: "network_offline" });
      onLocalOfflineRef.current();
      wsRef.current?.close();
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
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [enabled, sendMessage]);

  return { isConnected, sendMessage };
}

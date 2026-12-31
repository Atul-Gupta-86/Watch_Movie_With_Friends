import { useCallback, useEffect, useRef, useState } from "react";
import { LoginForm } from "./components/LoginForm";
import { VideoCallPanel } from "./components/VideoCallPanel";
import { VideoPlayer } from "./components/VideoPlayer";
import { useRoomSocket } from "./hooks/useRoomSocket";
import { useWebRTC } from "./hooks/useWebRTC";
import type { AuthUser, PlayerHandle, ServerWsMessage, StopReason } from "./types";

function formatStopMessage(reason: StopReason): string {
  switch (reason) {
    case "pause":
      return "Your partner's video is stopped (Partner paused the video)";
    case "buffering":
      return "Your partner's video is stopped (Partner is buffering / connection slow)";
    case "network_offline":
    case "connection_lost":
    default:
      return "Your partner's video is stopped (Partner's internet connection stopped)";
  }
}

export function App() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (res.ok) {
        const data = (await res.json()) as AuthUser;
        setAuthUser(data);
      } else {
        setAuthUser(null);
      }
    } catch {
      setAuthUser(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  if (!authChecked) {
    return null;
  }

  if (!authUser) {
    return <LoginForm onSuccess={checkAuth} />;
  }

  return (
    <WatchRoom
      user={authUser}
      onLogout={async () => {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        });
        setAuthUser(null);
      }}
    />
  );
}

interface WatchRoomProps {
  user: AuthUser;
  onLogout: () => Promise<void>;
}

function WatchRoom({ user, onLogout }: WatchRoomProps) {
  const playerRef = useRef<PlayerHandle | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const isRemoteUpdateRef = useRef(false);
  const remoteTimerRef = useRef<number | null>(null);
  const shouldBePausedRef = useRef(false);
  const catchUpTimerRef = useRef<number | null>(null);
  const sendMessageRef = useRef<(payload: Record<string, unknown>) => void>(() => {});

  const [partnerOnline, setPartnerOnline] = useState(false);
  const [stopMessage, setStopMessage] = useState<string | null>(null);
  const [syncedSourceUrl, setSyncedSourceUrl] = useState("");

  const clearCatchUpTimer = useCallback(() => {
    if (catchUpTimerRef.current !== null) {
      window.clearInterval(catchUpTimerRef.current);
      catchUpTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const watchdog = window.setInterval(() => {
      if (shouldBePausedRef.current && playerRef.current) {
        isRemoteUpdateRef.current = true;
        playerRef.current.pause();
        if (remoteTimerRef.current !== null) {
          window.clearTimeout(remoteTimerRef.current);
        }
        remoteTimerRef.current = window.setTimeout(() => {
          isRemoteUpdateRef.current = false;
        }, 400);
      }
    }, 500);

    return () => {
      window.clearInterval(watchdog);
      clearCatchUpTimer();
      if (remoteTimerRef.current !== null) {
        window.clearTimeout(remoteTimerRef.current);
      }
    };
  }, [clearCatchUpTimer]);

  const applyRemoteVideoUpdate = useCallback((fn: (player: PlayerHandle) => void) => {
    const player = playerRef.current;
    if (!player) return;
    isRemoteUpdateRef.current = true;
    if (remoteTimerRef.current !== null) {
      window.clearTimeout(remoteTimerRef.current);
    }
    fn(player);
    remoteTimerRef.current = window.setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 600);
  }, []);

  const handleLocalOffline = useCallback(() => {
    clearCatchUpTimer();
    shouldBePausedRef.current = true;
    applyRemoteVideoUpdate((player) => {
      player.pause();
    });
    setStopMessage("Your connection stopped — video paused until reconnected");
  }, [applyRemoteVideoUpdate, clearCatchUpTimer]);

  const webrtcSignalRef = useRef<
    ((signalType: "offer" | "answer" | "ice_candidate", data: unknown) => Promise<void>) | null
  >(null);
  const startOfferRef = useRef<(() => Promise<void>) | null>(null);

  const handleSocketMessage = useCallback(
    (msg: ServerWsMessage) => {
      if (msg.type === "room_state") {
        setPartnerOnline(msg.partnerOnline);
        if (msg.videoState.sourceUrl) {
          setSyncedSourceUrl(msg.videoState.sourceUrl);
        }
        if (msg.videoState.currentTime > 0) {
          pendingSeekRef.current = msg.videoState.currentTime;
          applyRemoteVideoUpdate((player) => {
            player.seek(msg.videoState.currentTime);
          });
        }
        if (msg.shouldAutoRecover) {
          shouldBePausedRef.current = false;
          window.setTimeout(() => {
            sendMessageRef.current({
              type: "video_event",
              action: "recovered",
              currentTime: playerRef.current?.getCurrentTime() ?? 0,
            });
          }, 400);
        } else if (!msg.partnerOnline) {
          shouldBePausedRef.current = true;
          applyRemoteVideoUpdate((player) => player.pause());
          setStopMessage(
            msg.videoState.stopReason
              ? formatStopMessage(msg.videoState.stopReason)
              : "Waiting for partner to connect..."
          );
        } else if (msg.videoState.stopReason) {
          shouldBePausedRef.current = true;
          applyRemoteVideoUpdate((player) => player.pause());
          setStopMessage(formatStopMessage(msg.videoState.stopReason));
        } else {
          shouldBePausedRef.current = false;
          setStopMessage(null);
        }
        if (msg.partnerOnline) {
          window.setTimeout(() => {
            void startOfferRef.current?.();
          }, 300);
        }
        return;
      }

      if (msg.type === "partner_status") {
        setPartnerOnline(msg.online);
        if (msg.online) {
          shouldBePausedRef.current = false;
          setStopMessage(null);
        } else {
          shouldBePausedRef.current = true;
          applyRemoteVideoUpdate((player) => player.pause());
        }
        return;
      }

      if (msg.type === "partner_stopped") {
        clearCatchUpTimer();
        shouldBePausedRef.current = true;
        applyRemoteVideoUpdate((player) => {
          player.pause();
        });
        setStopMessage(formatStopMessage(msg.reason));
        return;
      }

      if (msg.type === "catch_up") {
        clearCatchUpTimer();
        shouldBePausedRef.current = false;
        const targetTime = msg.targetTime;
        setStopMessage("Catching up to your partner...");
        applyRemoteVideoUpdate((player) => {
          player.play();
        });
        catchUpTimerRef.current = window.setInterval(() => {
          const current = playerRef.current?.getCurrentTime() ?? 0;
          if (current >= targetTime - 0.3) {
            clearCatchUpTimer();
            sendMessageRef.current({
              type: "video_event",
              action: "caught_up",
              currentTime: targetTime,
            });
          }
        }, 250);
        return;
      }

      if (msg.type === "partner_catching_up") {
        clearCatchUpTimer();
        shouldBePausedRef.current = true;
        applyRemoteVideoUpdate((player) => {
          player.pause();
        });
        setStopMessage("Partner is catching up to your timestamp...");
        return;
      }

      if (msg.type === "video_sync") {
        if (msg.action === "source" && typeof msg.url === "string") {
          setSyncedSourceUrl(msg.url);
          return;
        }
        if (msg.action === "seek" && typeof msg.currentTime === "number") {
          applyRemoteVideoUpdate((player) => {
            player.seek(msg.currentTime!);
          });
          return;
        }
        if (msg.action === "play") {
          clearCatchUpTimer();
          shouldBePausedRef.current = false;
          setStopMessage(null);
          applyRemoteVideoUpdate((player) => {
            if (typeof msg.currentTime === "number") {
              player.seek(msg.currentTime);
            }
            player.play();
          });
          return;
        }
      }

      if (msg.type === "webrtc_signal") {
        void webrtcSignalRef.current?.(msg.signalType, msg.data);
      }
    },
    [applyRemoteVideoUpdate]
  );

  const { isConnected, sendMessage } = useRoomSocket({
    enabled: true,
    onMessage: handleSocketMessage,
    onLocalOffline: handleLocalOffline,
    getCurrentTime: () => playerRef.current?.getCurrentTime() ?? 0,
  });

  sendMessageRef.current = sendMessage;

  const {
    localVideoRef,
    remoteVideoRef,
    micMuted,
    videoMuted,
    mediaError,
    needsTapToPlay,
    resumeRemotePlayback,
    toggleMic,
    toggleVideo,
    startCallOffer,
    handleSignal,
  } = useWebRTC({
    iceServers: user.iceServers,
    partnerOnline,
    sendMessage,
  });

  webrtcSignalRef.current = handleSignal;
  startOfferRef.current = startCallOffer;

  return (
    <div className="room-shell">
      <header className="topbar">
        <div className="status-pill">
          <span className={`dot ${isConnected && partnerOnline ? "online" : ""}`} />
          <span>
            {!isConnected
              ? "Reconnecting..."
              : partnerOnline
                ? "Partner connected"
                : "Waiting for partner"}
          </span>
        </div>
        <button type="button" onClick={onLogout}>
          Sign Out ({user.username})
        </button>
      </header>

      <main className="room-grid">
        <VideoPlayer
          playerRef={playerRef}
          pendingSeekRef={pendingSeekRef}
          isRemoteUpdateRef={isRemoteUpdateRef}
          partnerOnline={partnerOnline}
          isConnected={isConnected}
          stopMessage={stopMessage}
          onClearStopMessage={() => setStopMessage(null)}
          onLocalPlay={() => {
            shouldBePausedRef.current = false;
          }}
          onShowStopMessage={(msg) => setStopMessage(msg)}
          sendMessage={sendMessage}
          syncedSourceUrl={syncedSourceUrl}
        />

        <VideoCallPanel
          localVideoRef={localVideoRef}
          remoteVideoRef={remoteVideoRef}
          partnerOnline={partnerOnline}
          micMuted={micMuted}
          videoMuted={videoMuted}
          mediaError={mediaError}
          needsTapToPlay={needsTapToPlay}
          onResumeRemote={resumeRemotePlayback}
          onToggleMic={toggleMic}
          onToggleVideo={toggleVideo}
        />
      </main>
    </div>
  );
}

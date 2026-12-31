import { useCallback, useEffect, useRef, useState } from "react";
import { LoginForm } from "./components/LoginForm";
import { VideoCallPanel } from "./components/VideoCallPanel";
import { VideoPlayer } from "./components/VideoPlayer";
import { useRoomSocket } from "./hooks/useRoomSocket";
import { useWebRTC } from "./hooks/useWebRTC";
import type { AuthUser, ServerWsMessage, StopReason } from "./types";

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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isRemoteUpdateRef = useRef(false);

  const [partnerOnline, setPartnerOnline] = useState(false);
  const [stopMessage, setStopMessage] = useState<string | null>(null);
  const [syncedSourceUrl, setSyncedSourceUrl] = useState("");

  const applyRemoteVideoUpdate = useCallback((fn: (video: HTMLVideoElement) => void) => {
    const video = videoRef.current;
    if (!video) return;
    isRemoteUpdateRef.current = true;
    fn(video);
    window.setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 80);
  }, []);

  const handleLocalOffline = useCallback(() => {
    applyRemoteVideoUpdate((video) => {
      if (!video.paused) video.pause();
    });
    setStopMessage("Your connection stopped — video paused until reconnected");
  }, [applyRemoteVideoUpdate]);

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
        if (msg.videoState.stopReason) {
          setStopMessage(formatStopMessage(msg.videoState.stopReason));
        } else {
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
          setStopMessage(null);
        }
        return;
      }

      if (msg.type === "partner_stopped") {
        applyRemoteVideoUpdate((video) => {
          if (!video.paused) video.pause();
          if (
            typeof msg.currentTime === "number" &&
            Math.abs(video.currentTime - msg.currentTime) > 0.5
          ) {
            video.currentTime = msg.currentTime;
          }
        });
        setStopMessage(formatStopMessage(msg.reason));
        return;
      }

      if (msg.type === "video_sync") {
        if (msg.action === "source" && typeof msg.url === "string") {
          setSyncedSourceUrl(msg.url);
          return;
        }
        if (msg.action === "seek" && typeof msg.currentTime === "number") {
          applyRemoteVideoUpdate((video) => {
            if (Math.abs(video.currentTime - msg.currentTime!) > 0.5) {
              video.currentTime = msg.currentTime!;
            }
          });
          return;
        }
        if (msg.action === "play") {
          setStopMessage(null);
          applyRemoteVideoUpdate((video) => {
            if (
              typeof msg.currentTime === "number" &&
              Math.abs(video.currentTime - msg.currentTime) > 0.5
            ) {
              video.currentTime = msg.currentTime;
            }
            void video.play().catch(() => {});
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
  });

  const {
    localVideoRef,
    remoteVideoRef,
    micMuted,
    videoMuted,
    mediaError,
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
          videoRef={videoRef}
          isRemoteUpdateRef={isRemoteUpdateRef}
          partnerOnline={partnerOnline}
          isConnected={isConnected}
          stopMessage={stopMessage}
          onClearStopMessage={() => setStopMessage(null)}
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
          onToggleMic={toggleMic}
          onToggleVideo={toggleVideo}
        />
      </main>
    </div>
  );
}

import { RefObject } from "react";

interface VideoCallPanelProps {
  localVideoRef: RefObject<HTMLVideoElement | null>;
  remoteVideoRef: RefObject<HTMLVideoElement | null>;
  partnerOnline: boolean;
  micMuted: boolean;
  videoMuted: boolean;
  mediaError: string | null;
  needsTapToPlay: boolean;
  onResumeRemote: () => void;
  onToggleMic: () => void;
  onToggleVideo: () => void;
}

export function VideoCallPanel({
  localVideoRef,
  remoteVideoRef,
  partnerOnline,
  micMuted,
  videoMuted,
  mediaError,
  needsTapToPlay,
  onResumeRemote,
  onToggleMic,
  onToggleVideo,
}: VideoCallPanelProps) {
  return (
    <aside className="call-panel">
      <div className="call-box">
        <video
          ref={remoteVideoRef}
          className="call-video mirrored"
          autoPlay
          playsInline
        />
        <span className="call-label">
          {partnerOnline ? "Partner" : "Partner offline"}
        </span>
        {needsTapToPlay && (
          <button
            type="button"
            className="primary"
            style={{ position: "absolute", top: 8, right: 8, width: "auto" }}
            onClick={onResumeRemote}
          >
            Tap to play call
          </button>
        )}
      </div>

      <div className="call-box">
        <video
          ref={localVideoRef}
          className="call-video mirrored"
          autoPlay
          muted
          playsInline
        />
        <span className="call-label">You</span>
      </div>

      {mediaError && <p className="error-text">{mediaError}</p>}

      <div className="call-controls">
        <button
          type="button"
          className={micMuted ? "danger" : ""}
          onClick={onToggleMic}
        >
          {micMuted ? "Unmute Mic" : "Mute Mic"}
        </button>
        <button
          type="button"
          className={videoMuted ? "danger" : ""}
          onClick={onToggleVideo}
        >
          {videoMuted ? "Unmute Video" : "Mute Video"}
        </button>
      </div>
    </aside>
  );
}

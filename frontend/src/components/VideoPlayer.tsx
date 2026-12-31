import { ChangeEvent, RefObject, useEffect, useState } from "react";

interface VideoPlayerProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  isRemoteUpdateRef: RefObject<boolean>;
  partnerOnline: boolean;
  isConnected: boolean;
  stopMessage: string | null;
  onClearStopMessage: () => void;
  onShowStopMessage: (msg: string) => void;
  sendMessage: (payload: Record<string, unknown>) => void;
  syncedSourceUrl: string;
}

export function VideoPlayer({
  videoRef,
  isRemoteUpdateRef,
  partnerOnline,
  isConnected,
  stopMessage,
  onClearStopMessage,
  onShowStopMessage,
  sendMessage,
  syncedSourceUrl,
}: VideoPlayerProps) {
  const [urlInput, setUrlInput] = useState("");
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (syncedSourceUrl && videoRef.current) {
      setLocalObjectUrl(null);
      setUrlInput(syncedSourceUrl);
      videoRef.current.src = syncedSourceUrl;
    }
  }, [syncedSourceUrl, videoRef]);

  useEffect(() => {
    return () => {
      if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    };
  }, [localObjectUrl]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !videoRef.current) return;
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    const nextUrl = URL.createObjectURL(file);
    setLocalObjectUrl(nextUrl);
    videoRef.current.src = nextUrl;
  };

  const handleLoadUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed || !videoRef.current) return;
    if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
      onShowStopMessage("Please enter a valid http:// or https:// video URL.");
      return;
    }
    setLocalObjectUrl(null);
    videoRef.current.src = trimmed;
    sendMessage({ type: "video_event", action: "source", url: trimmed });
  };

  const handlePlay = () => {
    if (isRemoteUpdateRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    if (!isConnected || !partnerOnline) {
      isRemoteUpdateRef.current = true;
      video.pause();
      window.setTimeout(() => {
        isRemoteUpdateRef.current = false;
      }, 50);
      onShowStopMessage(
        "Your partner's video is stopped (Partner's internet connection stopped)"
      );
      return;
    }
    onClearStopMessage();
    sendMessage({
      type: "video_event",
      action: "play",
      currentTime: video.currentTime,
    });
  };

  const handlePause = () => {
    if (isRemoteUpdateRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    sendMessage({
      type: "video_event",
      action: "pause",
      currentTime: video.currentTime,
    });
  };

  const handleBuffering = () => {
    if (isRemoteUpdateRef.current) return;
    const video = videoRef.current;
    if (!video || video.paused) return;
    sendMessage({
      type: "video_event",
      action: "buffering",
      currentTime: video.currentTime,
    });
  };

  const handleSeeked = () => {
    if (isRemoteUpdateRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    sendMessage({
      type: "video_event",
      action: "seek",
      currentTime: video.currentTime,
    });
  };

  return (
    <section className="player-panel">
      <div className="source-bar">
        <label className="file-label">
          Load Local Movie
          <input type="file" accept="video/*" onChange={handleFileChange} />
        </label>
        <input
          type="url"
          placeholder="Or paste direct movie URL (https://...)"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
        />
        <button type="button" onClick={handleLoadUrl}>
          Load URL
        </button>
      </div>

      <div className="video-stage">
        {stopMessage && <div className="stop-banner">{stopMessage}</div>}
        <video
          ref={videoRef}
          className="movie-video"
          controls
          playsInline
          onPlay={handlePlay}
          onPause={handlePause}
          onWaiting={handleBuffering}
          onStalled={handleBuffering}
          onSeeked={handleSeeked}
        />
      </div>
    </section>
  );
}

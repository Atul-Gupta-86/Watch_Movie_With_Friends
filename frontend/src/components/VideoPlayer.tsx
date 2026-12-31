import { ChangeEvent, RefObject, useEffect, useRef, useState } from "react";
import type { PlayerHandle } from "../types";

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        options: {
          width?: string | number;
          height?: string | number;
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YTPlayer }) => void;
            onStateChange?: (event: { data: number; target: YTPlayer }) => void;
            onError?: () => void;
          };
        }
      ) => YTPlayer;
      PlayerState: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  destroy: () => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error("Failed to load YouTube IFrame API"));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

function extractYouTubeId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    let candidate: string | null = null;

    if (host === "youtu.be") {
      candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
    } else if (host === "youtube.com" || host === "m.youtube.com") {
      if (parsed.pathname === "/watch") {
        candidate = parsed.searchParams.get("v");
      } else {
        const parts = parsed.pathname.split("/").filter(Boolean);
        if (
          parts.length >= 2 &&
          (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live")
        ) {
          candidate = parts[1];
        }
      }
    }

    if (candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

interface VideoPlayerProps {
  playerRef: RefObject<PlayerHandle | null>;
  pendingSeekRef: RefObject<number | null>;
  isRemoteUpdateRef: RefObject<boolean>;
  partnerOnline: boolean;
  isConnected: boolean;
  stopMessage: string | null;
  onClearStopMessage: () => void;
  onLocalPlay: () => void;
  onShowStopMessage: (msg: string) => void;
  sendMessage: (payload: Record<string, unknown>) => void;
  syncedSourceUrl: string;
}

export function VideoPlayer({
  playerRef,
  pendingSeekRef,
  isRemoteUpdateRef,
  partnerOnline,
  isConnected,
  stopMessage,
  onClearStopMessage,
  onLocalPlay,
  onShowStopMessage,
  sendMessage,
  syncedSourceUrl,
}: VideoPlayerProps) {
  const htmlVideoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayer | null>(null);

  const [urlInput, setUrlInput] = useState("");
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const [youtubeId, setYoutubeId] = useState<string | null>(null);

  const partnerOnlineRef = useRef(partnerOnline);
  const isConnectedRef = useRef(isConnected);
  const isBufferingRef = useRef(false);
  partnerOnlineRef.current = partnerOnline;
  isConnectedRef.current = isConnected;

  // Expose unified PlayerHandle to App.tsx for both <video> and YouTube IFrame
  useEffect(() => {
    playerRef.current = {
      play: () => {
        if (youtubeId) {
          ytPlayerRef.current?.playVideo();
        } else {
          void htmlVideoRef.current?.play().catch(() => {});
        }
      },
      pause: () => {
        if (youtubeId) {
          ytPlayerRef.current?.pauseVideo();
        } else if (htmlVideoRef.current && !htmlVideoRef.current.paused) {
          htmlVideoRef.current.pause();
        }
      },
      seek: (seconds: number) => {
        if (youtubeId) {
          const yt = ytPlayerRef.current;
          if (yt && Math.abs(yt.getCurrentTime() - seconds) > 0.75) {
            yt.seekTo(seconds, true);
          }
        } else if (
          htmlVideoRef.current &&
          Math.abs(htmlVideoRef.current.currentTime - seconds) > 0.5
        ) {
          htmlVideoRef.current.currentTime = seconds;
        }
      },
      getCurrentTime: () => {
        if (youtubeId) {
          return ytPlayerRef.current?.getCurrentTime() ?? 0;
        }
        return htmlVideoRef.current?.currentTime ?? 0;
      },
    };
  }, [playerRef, youtubeId]);

  const applySourceUrl = (url: string) => {
    setLocalObjectUrl(null);
    onClearStopMessage();
    const ytId = extractYouTubeId(url);
    if (ytId) {
      if (htmlVideoRef.current) {
        htmlVideoRef.current.removeAttribute("src");
        htmlVideoRef.current.load();
      }
      setYoutubeId(ytId);
    } else {
      setYoutubeId(null);
      if (htmlVideoRef.current) {
        htmlVideoRef.current.src = url;
        htmlVideoRef.current.load();
      }
    }
  };

  useEffect(() => {
    if (syncedSourceUrl) {
      setUrlInput(syncedSourceUrl);
      applySourceUrl(syncedSourceUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedSourceUrl]);

  useEffect(() => {
    return () => {
      if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    };
  }, [localObjectUrl]);

  // Mount / destroy YouTube IFrame Player when youtubeId changes
  useEffect(() => {
    if (!youtubeId) {
      ytPlayerRef.current?.destroy();
      ytPlayerRef.current = null;
      return;
    }

    let cancelled = false;
    void loadYouTubeIframeApi()
      .then(() => {
        if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
        ytPlayerRef.current?.destroy();
        ytContainerRef.current.innerHTML = "";
        const mountNode = document.createElement("div");
        ytContainerRef.current.appendChild(mountNode);

        ytPlayerRef.current = new window.YT.Player(mountNode, {
          width: "100%",
          height: "100%",
          videoId: youtubeId,
          playerVars: {
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            origin: window.location.origin,
          },
          events: {
          onReady: (event) => {
            if (pendingSeekRef.current !== null && pendingSeekRef.current > 0) {
              isRemoteUpdateRef.current = true;
              event.target.seekTo(pendingSeekRef.current, true);
              pendingSeekRef.current = null;
              window.setTimeout(() => {
                isRemoteUpdateRef.current = false;
              }, 600);
            }
          },
          onStateChange: (event) => {
            if (isRemoteUpdateRef.current) return;
            const state = event.data;
            const currentTime = event.target.getCurrentTime();

            if (state === window.YT?.PlayerState.PLAYING) {
              if (!isConnectedRef.current || !partnerOnlineRef.current) {
                isRemoteUpdateRef.current = true;
                event.target.pauseVideo();
                window.setTimeout(() => {
                  isRemoteUpdateRef.current = false;
                }, 150);
                onShowStopMessage(
                  "Your partner's video is stopped (Partner's internet connection stopped)"
                );
                return;
              }
              onClearStopMessage();
              onLocalPlay();
              sendMessage({
                type: "video_event",
                action: "play",
                currentTime,
              });
            } else if (state === window.YT?.PlayerState.PAUSED) {
              sendMessage({
                type: "video_event",
                action: "pause",
                currentTime,
              });
            } else if (state === window.YT?.PlayerState.BUFFERING) {
              sendMessage({
                type: "video_event",
                action: "buffering",
                currentTime,
              });
            }
          },
          onError: () => {
            onShowStopMessage(
              "This YouTube video could not be embedded (owner disabled embedding or invalid link)."
            );
          },
        },
      });
    })
      .catch(() => {
        if (!cancelled) {
          onShowStopMessage("Could not load YouTube player script.");
        }
      });

    return () => {
      cancelled = true;
      ytPlayerRef.current?.destroy();
      ytPlayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youtubeId]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    const nextUrl = URL.createObjectURL(file);
    setYoutubeId(null);
    setLocalObjectUrl(nextUrl);
    onClearStopMessage();
    if (htmlVideoRef.current) {
      htmlVideoRef.current.src = nextUrl;
      htmlVideoRef.current.load();
    }
  };

  const handleLoadUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
      onShowStopMessage("Please enter a valid http:// or https:// video URL.");
      return;
    }
    applySourceUrl(trimmed);
    sendMessage({ type: "video_event", action: "source", url: trimmed });
  };

  const handlePlay = () => {
    if (isRemoteUpdateRef.current) return;
    const video = htmlVideoRef.current;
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
    onLocalPlay();
    sendMessage({
      type: "video_event",
      action: "play",
      currentTime: video.currentTime,
    });
  };

  const handlePause = () => {
    if (isRemoteUpdateRef.current) return;
    const video = htmlVideoRef.current;
    if (!video) return;
    sendMessage({
      type: "video_event",
      action: "pause",
      currentTime: video.currentTime,
    });
  };

  const handleBuffering = () => {
    if (isRemoteUpdateRef.current) return;
    const video = htmlVideoRef.current;
    if (!video || video.paused) return;
    isBufferingRef.current = true;
    sendMessage({
      type: "video_event",
      action: "buffering",
      currentTime: video.currentTime,
    });
  };

  const handleCanPlay = () => {
    if (!isBufferingRef.current) return;
    isBufferingRef.current = false;
    const video = htmlVideoRef.current;
    if (!video) return;
    sendMessage({
      type: "video_event",
      action: "recovered",
      currentTime: video.currentTime,
    });
  };

  const handleSeeked = () => {
    if (isRemoteUpdateRef.current) return;
    const video = htmlVideoRef.current;
    if (!video) return;
    sendMessage({
      type: "video_event",
      action: "seek",
      currentTime: video.currentTime,
    });
  };

  const handleLoadedMetadata = () => {
    const video = htmlVideoRef.current;
    if (!video) return;
    if (pendingSeekRef.current !== null && pendingSeekRef.current > 0) {
      isRemoteUpdateRef.current = true;
      video.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
      window.setTimeout(() => {
        isRemoteUpdateRef.current = false;
      }, 600);
    }
  };

  const handleVideoError = () => {
    const video = htmlVideoRef.current;
    if (!video || !video.src || youtubeId) return;
    onShowStopMessage(
      "Could not load this video URL. Use a YouTube link, direct .mp4/.webm URL, or Load Local Movie."
    );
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
          placeholder="Paste YouTube link or direct .mp4 URL"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleLoadUrl();
            }
          }}
        />
        <button type="button" onClick={handleLoadUrl}>
          Load URL
        </button>
      </div>

      <div className="video-stage">
        {stopMessage && <div className="stop-banner">{stopMessage}</div>}
        {youtubeId ? (
          <div ref={ytContainerRef} className="youtube-frame" />
        ) : (
          <video
            ref={htmlVideoRef}
            className="movie-video"
            controls
            playsInline
            onPlay={handlePlay}
            onPause={handlePause}
            onWaiting={handleBuffering}
            onStalled={handleBuffering}
            onCanPlay={handleCanPlay}
            onLoadedMetadata={handleLoadedMetadata}
            onSeeked={handleSeeked}
            onError={handleVideoError}
          />
        )}
      </div>
    </section>
  );
}

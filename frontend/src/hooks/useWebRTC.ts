import { useCallback, useEffect, useRef, useState } from "react";
import type { IceServer } from "../types";

interface UseWebRTCOptions {
  iceServers: IceServer[];
  partnerOnline: boolean;
  sendMessage: (payload: Record<string, unknown>) => void;
}

async function acquireLocalStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera/microphone requires a secure HTTPS connection.");
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch {
    // Fallback for devices that reject constrained video or have no camera
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
    } catch {
      return await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: true,
      });
    }
  }
}

export function useWebRTC({
  iceServers,
  partnerOnline,
  sendMessage,
}: UseWebRTCOptions) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const partnerOnlineRef = useRef(partnerOnline);
  partnerOnlineRef.current = partnerOnline;
  const mediaReadyPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);

  const [micMuted, setMicMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);

  const closePeerConnection = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingIceRef.current = [];
    setNeedsTapToPlay(false);
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
  }, []);

  const createPeerConnection = useCallback(
    (preservePendingIce = false) => {
      const savedIce = preservePendingIce ? [...pendingIceRef.current] : [];
      closePeerConnection();
      if (preservePendingIce) {
        pendingIceRef.current = savedIce;
      }

      const pc = new RTCPeerConnection({
        iceServers,
        iceCandidatePoolSize: 10,
      });
      pcRef.current = pc;

      const stream = localStreamRef.current;
      const hasVideo = (stream?.getVideoTracks().length ?? 0) > 0;
      const hasAudio = (stream?.getAudioTracks().length ?? 0) > 0;

      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }
      if (!hasVideo) {
        pc.addTransceiver("video", { direction: "recvonly" });
      }
      if (!hasAudio) {
        pc.addTransceiver("audio", { direction: "recvonly" });
      }

      remoteStreamRef.current = new MediaStream();
      pc.ontrack = (event) => {
        const videoEl = remoteVideoRef.current;
        const targetStream = event.streams[0] ?? remoteStreamRef.current;
        if (!event.streams[0] && remoteStreamRef.current) {
          remoteStreamRef.current.addTrack(event.track);
        }
        if (videoEl && targetStream) {
          if (videoEl.srcObject !== targetStream) {
            videoEl.srcObject = targetStream;
          }
          void videoEl
            .play()
            .then(() => setNeedsTapToPlay(false))
            .catch(() => setNeedsTapToPlay(true));
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendMessage({
            type: "webrtc_signal",
            signalType: "ice_candidate",
            data: event.candidate.toJSON(),
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === "failed") {
          setMediaError(
            "Video call blocked by network/NAT. Add a TURN server to ICE_SERVERS_JSON on Render for cross-network mobile calls."
          );
        } else if (pc.iceConnectionState === "disconnected") {
          setMediaError("Video call connection interrupted. Reconnecting...");
        } else if (
          pc.iceConnectionState === "connected" ||
          pc.iceConnectionState === "completed"
        ) {
          setMediaError(null);
        }
      };

      return pc;
    },
    [closePeerConnection, iceServers, sendMessage]
  );

  useEffect(() => {
    let active = true;
    const readyPromise = acquireLocalStream()
      .then((stream) => {
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
          void localVideoRef.current.play().catch(() => {});
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setMediaError(
            err instanceof Error
              ? err.message
              : "Camera/microphone permission denied or unavailable."
          );
        }
      });

    mediaReadyPromiseRef.current = readyPromise;

    return () => {
      active = false;
      closePeerConnection();
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    };
  }, [closePeerConnection]);

  useEffect(() => {
    if (!partnerOnline) {
      closePeerConnection();
    }
  }, [partnerOnline, closePeerConnection]);

  const startCallOffer = useCallback(async () => {
    await mediaReadyPromiseRef.current;
    if (!partnerOnlineRef.current) return;
    const pc = createPeerConnection();
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: true,
    });
    await pc.setLocalDescription(offer);
    sendMessage({
      type: "webrtc_signal",
      signalType: "offer",
      data: offer,
    });
  }, [createPeerConnection, sendMessage]);

  const handleSignal = useCallback(
    async (signalType: "offer" | "answer" | "ice_candidate", data: unknown) => {
      if (signalType === "offer") {
        await mediaReadyPromiseRef.current;
        const pc = createPeerConnection(true);
        await pc.setRemoteDescription(
          new RTCSessionDescription(data as RTCSessionDescriptionInit)
        );
        for (const cand of pendingIceRef.current) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
        pendingIceRef.current = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendMessage({
          type: "webrtc_signal",
          signalType: "answer",
          data: answer,
        });
        return;
      }

      if (signalType === "answer") {
        const pc = pcRef.current;
        if (pc) {
          await pc.setRemoteDescription(
            new RTCSessionDescription(data as RTCSessionDescriptionInit)
          );
          for (const cand of pendingIceRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          }
          pendingIceRef.current = [];
        }
        return;
      }

      if (signalType === "ice_candidate" && data) {
        const cand = data as RTCIceCandidateInit;
        const pc = pcRef.current;
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        } else {
          pendingIceRef.current.push(cand);
        }
      }
    },
    [createPeerConnection, sendMessage]
  );

  const resumeRemotePlayback = useCallback(() => {
    const videoEl = remoteVideoRef.current;
    if (!videoEl) return;
    void videoEl
      .play()
      .then(() => setNeedsTapToPlay(false))
      .catch(() => {});
  }, []);

  const toggleMic = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !micMuted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  }, [micMuted]);

  const toggleVideo = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !videoMuted;
    stream.getVideoTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setVideoMuted(nextMuted);
  }, [videoMuted]);

  return {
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
  };
}

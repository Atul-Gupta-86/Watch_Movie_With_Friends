import { useCallback, useEffect, useRef, useState } from "react";
import type { IceServer } from "../types";

interface UseWebRTCOptions {
  iceServers: IceServer[];
  partnerOnline: boolean;
  sendMessage: (payload: Record<string, unknown>) => void;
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

  const closePeerConnection = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingIceRef.current = [];
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
  }, []);

  const createPeerConnection = useCallback((preservePendingIce = false) => {
    const savedIce = preservePendingIce ? [...pendingIceRef.current] : [];
    closePeerConnection();
    if (preservePendingIce) {
      pendingIceRef.current = savedIce;
    }
    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        pc.addTrack(track, localStreamRef.current);
      }
    } else {
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    remoteStreamRef.current = new MediaStream();
    pc.ontrack = (event) => {
      const videoEl = remoteVideoRef.current;
      const stream = event.streams[0] ?? remoteStreamRef.current;
      if (!event.streams[0] && remoteStreamRef.current) {
        remoteStreamRef.current.addTrack(event.track);
      }
      if (videoEl && stream) {
        if (videoEl.srcObject !== stream) {
          videoEl.srcObject = stream;
        }
        void videoEl.play().catch(() => {});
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
          "Video call connection failed (mobile NAT/firewall). Add a TURN server to ICE_SERVERS_JSON on Render."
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
  }, [closePeerConnection, iceServers, sendMessage]);

  useEffect(() => {
    let active = true;
    const readyPromise = navigator.mediaDevices
      .getUserMedia({ video: true, audio: true })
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
      .catch(() => {
        if (active) {
          setMediaError("Camera/microphone permission denied or unavailable.");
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
    toggleMic,
    toggleVideo,
    startCallOffer,
    handleSignal,
  };
}

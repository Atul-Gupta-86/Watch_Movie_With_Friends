export type StopReason =
  | "pause"
  | "buffering"
  | "network_offline"
  | "connection_lost";

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface AuthUser {
  username: string;
  iceServers: IceServer[];
}

export interface VideoState {
  playing: boolean;
  currentTime: number;
  sourceUrl: string;
  stoppedBy: string | null;
  stopReason: StopReason | null;
}

export interface PlayerHandle {
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  getCurrentTime: () => number;
}

export type ServerWsMessage =
  | {
      type: "room_state";
      partnerOnline: boolean;
      videoState: VideoState;
      shouldAutoRecover?: boolean;
    }
  | {
      type: "partner_status";
      online: boolean;
    }
  | {
      type: "partner_stopped";
      reason: StopReason;
      currentTime: number;
    }
  | {
      type: "catch_up";
      targetTime: number;
    }
  | {
      type: "partner_catching_up";
      targetTime: number;
    }
  | {
      type: "video_sync";
      action: "play" | "seek" | "source";
      currentTime?: number;
      url?: string;
    }
  | {
      type: "webrtc_signal";
      signalType: "offer" | "answer" | "ice_candidate";
      data: unknown;
    }
  | {
      type: "heartbeat_ack";
    };

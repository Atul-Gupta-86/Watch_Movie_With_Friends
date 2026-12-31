import { WebSocket } from "ws";

export type StopReason =
  | "pause"
  | "buffering"
  | "network_offline"
  | "connection_lost";

export interface VideoState {
  playing: boolean;
  currentTime: number;
  sourceUrl: string;
  stoppedBy: string | null;
  stopReason: StopReason | null;
}

interface IncomingMessage {
  type?: unknown;
  action?: unknown;
  currentTime?: unknown;
  url?: unknown;
  signalType?: unknown;
  data?: unknown;
}

export class RoomManager {
  private readonly connections = new Map<string, WebSocket>();
  private readonly lastSeen = new Map<string, number>();
  private readonly userTimes = new Map<string, number>();
  private wasPlayingBeforeInterruption = false;
  private readonly videoState: VideoState = {
    playing: false,
    currentTime: 0,
    sourceUrl: "",
    stoppedBy: null,
    stopReason: null,
  };
  private monitorTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly allowedUsers: Set<string>,
    private readonly heartbeatTimeoutMs = 4000
  ) {}

  startHeartbeatMonitor(): void {
    if (this.monitorTimer) return;
    this.monitorTimer = setInterval(() => {
      const now = Date.now();
      for (const [username, last] of this.lastSeen.entries()) {
        if (now - last > this.heartbeatTimeoutMs) {
          const ws = this.connections.get(username);
          if (ws) {
            try {
              ws.close(1001, "Heartbeat timeout");
            } catch {
              // Ignore close errors on dead socket
            }
          }
          this.handleDisconnect(username, "connection_lost");
        }
      }
    }, 1000);
  }

  stopHeartbeatMonitor(): void {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
  }

  private getPartner(username: string): string | null {
    for (const user of this.allowedUsers) {
      if (user !== username) return user;
    }
    return null;
  }

  private sendSafe(username: string, payload: Record<string, unknown>): void {
    const ws = this.connections.get(username);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Handled by socket close/heartbeat timeout
    }
  }

  handleConnection(username: string, ws: WebSocket): void {
    const existing = this.connections.get(username);
    if (existing && existing !== ws) {
      try {
        existing.close(1000, "Replaced by new session");
      } catch {
        // Ignore
      }
    }

    this.connections.set(username, ws);
    this.lastSeen.set(username, Date.now());

    const partner = this.getPartner(username);
    const partnerOnline = partner !== null && this.connections.has(partner);
    const latestTime =
      partner !== null
        ? (this.userTimes.get(partner) ?? this.videoState.currentTime)
        : this.videoState.currentTime;
    this.videoState.currentTime = latestTime;

    this.sendSafe(username, {
      type: "room_state",
      partnerOnline,
      videoState: { ...this.videoState, currentTime: latestTime },
      shouldAutoRecover:
        partnerOnline &&
        this.wasPlayingBeforeInterruption &&
        this.videoState.stopReason !== "pause",
    });

    if (partner && partnerOnline) {
      this.sendSafe(partner, {
        type: "partner_status",
        online: true,
        stopReason: this.videoState.stopReason,
      });
    }

    ws.on("message", (raw) => {
      this.handleMessage(username, raw.toString());
    });

    ws.on("close", () => {
      if (this.connections.get(username) === ws) {
        this.handleDisconnect(username, "connection_lost");
      }
    });

    ws.on("error", () => {
      if (this.connections.get(username) === ws) {
        this.handleDisconnect(username, "connection_lost");
      }
    });
  }

  private handleDisconnect(username: string, reason: StopReason): void {
    if (!this.connections.has(username)) return;
    this.connections.delete(username);
    this.lastSeen.delete(username);

    if (this.videoState.playing) {
      this.wasPlayingBeforeInterruption = true;
    }
    this.videoState.playing = false;
    this.videoState.stoppedBy = username;
    this.videoState.stopReason = reason;

    const partner = this.getPartner(username);
    if (partner && this.connections.has(partner)) {
      this.sendSafe(partner, {
        type: "partner_stopped",
        reason,
        currentTime: this.videoState.currentTime,
      });
      this.sendSafe(partner, {
        type: "partner_status",
        online: false,
      });
    }
  }

  private handleMessage(username: string, rawText: string): void {
    let msg: IncomingMessage;
    try {
      msg = JSON.parse(rawText) as IncomingMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    this.lastSeen.set(username, Date.now());
    if (
      typeof msg.currentTime === "number" &&
      Number.isFinite(msg.currentTime) &&
      msg.currentTime >= 0
    ) {
      this.userTimes.set(username, msg.currentTime);
    }

    const partner = this.getPartner(username);
    const partnerOnline = partner !== null && this.connections.has(partner);

    if (msg.type === "heartbeat") {
      this.sendSafe(username, { type: "heartbeat_ack" });
      return;
    }

    if (msg.type === "video_event") {
      this.handleVideoEvent(username, partner, partnerOnline, msg);
      return;
    }

    if (
      msg.type === "webrtc_signal" &&
      partner &&
      partnerOnline &&
      (msg.signalType === "offer" ||
        msg.signalType === "answer" ||
        msg.signalType === "ice_candidate")
    ) {
      this.sendSafe(partner, {
        type: "webrtc_signal",
        signalType: msg.signalType,
        data: msg.data,
      });
    }
  }

  private handleVideoEvent(
    username: string,
    partner: string | null,
    partnerOnline: boolOrNever,
    msg: IncomingMessage
  ): void {
    if (
      typeof msg.currentTime === "number" &&
      Number.isFinite(msg.currentTime) &&
      msg.currentTime >= 0
    ) {
      this.videoState.currentTime = msg.currentTime;
      this.userTimes.set(username, msg.currentTime);
    }

    if (msg.action === "pause") {
      this.wasPlayingBeforeInterruption = false;
      this.videoState.playing = false;
      this.videoState.stoppedBy = username;
      this.videoState.stopReason = "pause";
      if (partner && partnerOnline) {
        this.sendSafe(partner, {
          type: "partner_stopped",
          reason: "pause",
          currentTime: this.videoState.currentTime,
        });
      }
      return;
    }

    if (msg.action === "buffering" || msg.action === "network_offline") {
      if (this.videoState.playing) {
        this.wasPlayingBeforeInterruption = true;
      }
      this.videoState.playing = false;
      this.videoState.stoppedBy = username;
      this.videoState.stopReason = msg.action;
      if (partner && partnerOnline) {
        this.sendSafe(partner, {
          type: "partner_stopped",
          reason: msg.action,
          currentTime: this.videoState.currentTime,
        });
      }
      return;
    }

    if (msg.action === "recovered") {
      if (!partner || !partnerOnline) return;
      if (!this.wasPlayingBeforeInterruption || this.videoState.stopReason === "pause") {
        return;
      }

      const myTime = this.userTimes.get(username) ?? this.videoState.currentTime;
      const partnerTime = this.userTimes.get(partner) ?? this.videoState.currentTime;
      const diff = partnerTime - myTime;

      if (diff > 0.75) {
        // Current user is behind -> auto-play behind user until targetTime
        this.sendSafe(username, {
          type: "catch_up",
          targetTime: partnerTime,
        });
        this.sendSafe(partner, {
          type: "partner_catching_up",
          targetTime: partnerTime,
        });
      } else if (diff < -0.75) {
        // Partner is behind -> auto-play partner until myTime
        this.sendSafe(partner, {
          type: "catch_up",
          targetTime: myTime,
        });
        this.sendSafe(username, {
          type: "partner_catching_up",
          targetTime: myTime,
        });
      } else {
        // Already at the same point -> play both immediately
        const syncTime = Math.max(myTime, partnerTime);
        this.videoState.playing = true;
        this.videoState.stoppedBy = null;
        this.videoState.stopReason = null;
        this.videoState.currentTime = syncTime;
        this.sendSafe(username, {
          type: "video_sync",
          action: "play",
          currentTime: syncTime,
        });
        this.sendSafe(partner, {
          type: "video_sync",
          action: "play",
          currentTime: syncTime,
        });
      }
      return;
    }

    if (msg.action === "caught_up") {
      if (!partner || !partnerOnline) return;
      const syncTime = this.videoState.currentTime;
      this.videoState.playing = true;
      this.videoState.stoppedBy = null;
      this.videoState.stopReason = null;
      this.sendSafe(username, {
        type: "video_sync",
        action: "play",
        currentTime: syncTime,
      });
      this.sendSafe(partner, {
        type: "video_sync",
        action: "play",
        currentTime: syncTime,
      });
      return;
    }

    if (msg.action === "play") {
      if (!partnerOnline) {
        this.videoState.playing = false;
        this.sendSafe(username, {
          type: "partner_stopped",
          reason: "connection_lost",
          currentTime: this.videoState.currentTime,
        });
        return;
      }

      this.wasPlayingBeforeInterruption = true;
      this.videoState.playing = true;
      this.videoState.stoppedBy = null;
      this.videoState.stopReason = null;
      if (partner) {
        this.sendSafe(partner, {
          type: "video_sync",
          action: "play",
          currentTime: this.videoState.currentTime,
        });
      }
      return;
    }

    if (msg.action === "seek") {
      if (partner && partnerOnline) {
        this.sendSafe(partner, {
          type: "video_sync",
          action: "seek",
          currentTime: this.videoState.currentTime,
        });
      }
      return;
    }

    if (msg.action === "source" && typeof msg.url === "string") {
      const trimmed = msg.url.trim();
      if (
        trimmed === "" ||
        trimmed.startsWith("https://") ||
        trimmed.startsWith("http://")
      ) {
        this.videoState.sourceUrl = trimmed;
        this.videoState.playing = false;
        this.wasPlayingBeforeInterruption = false;
        this.videoState.currentTime = 0;
        this.userTimes.clear();
        if (partner && partnerOnline) {
          this.sendSafe(partner, {
            type: "video_sync",
            action: "source",
            url: trimmed,
          });
        }
      }
    }
  }
}

type boolOrNever = boolean;

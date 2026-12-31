import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface AppConfig {
  port: number;
  sessionSecret: string;
  users: Record<string, string>;
  cookieSecure: boolean;
  allowedOrigins: string[];
  iceServers: IceServerConfig[];
  sessionTtlSeconds: number;
  heartbeatTimeoutMs: number;
}

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function loadConfig(): AppConfig {
  const sessionSecret = (process.env.SESSION_SECRET ?? "").trim();
  if (sessionSecret.length < 32 || sessionSecret.startsWith("replace-with")) {
    throw new Error(
      "SESSION_SECRET must be set to a random string of at least 32 characters."
    );
  }

  const u1 = (process.env.USER1_USERNAME ?? "").trim();
  const h1 = (process.env.USER1_PASSWORD_HASH ?? "").trim();
  const u2 = (process.env.USER2_USERNAME ?? "").trim();
  const h2 = (process.env.USER2_PASSWORD_HASH ?? "").trim();

  if (!u1 || !h1 || !u2 || !h2) {
    throw new Error(
      "USER1_USERNAME, USER1_PASSWORD_HASH, USER2_USERNAME, and USER2_PASSWORD_HASH must all be set."
    );
  }
  if (u1 === u2) {
    throw new Error("USER1_USERNAME and USER2_USERNAME must be distinct.");
  }

  const rawPort = (process.env.PORT ?? "").trim();
  const port = rawPort ? Number(rawPort) : 8000;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("PORT must be a valid TCP port number.");
  }

  const cookieSecure = parseBool(process.env.COOKIE_SECURE, true);

  const rawOrigins =
    process.env.ALLOWED_ORIGINS ?? "http://localhost:8000,http://localhost:5173";
  const allowedOrigins = rawOrigins
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  let iceServers = DEFAULT_ICE_SERVERS;
  const rawIce = (process.env.ICE_SERVERS_JSON ?? "").trim();
  if (rawIce) {
    const parsed = JSON.parse(rawIce);
    if (!Array.isArray(parsed)) {
      throw new Error("ICE_SERVERS_JSON must be a JSON array.");
    }
    iceServers = parsed as IceServerConfig[];
  }

  return {
    port,
    sessionSecret,
    users: { [u1]: h1, [u2]: h2 },
    cookieSecure,
    allowedOrigins,
    iceServers,
    sessionTtlSeconds: 86400,
    heartbeatTimeoutMs: 5000,
  };
}

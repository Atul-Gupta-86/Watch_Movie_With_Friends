import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import express, { Request, Response } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { WebSocketServer } from "ws";
import {
  LoginRateLimiter,
  authenticateUser,
  createSessionToken,
  verifySessionToken,
} from "./auth.js";
import { loadConfig } from "./config.js";
import { RoomManager } from "./wsRoom.js";

const SESSION_COOKIE_NAME = "watch_session";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIST = path.resolve(__dirname, "../../frontend/dist");

const config = loadConfig();
const rateLimiter = new LoginRateLimiter(5, 15 * 60 * 1000);
const roomManager = new RoomManager(
  new Set(Object.keys(config.users)),
  config.heartbeatTimeoutMs
);

const app = express();
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://www.youtube.com", "https://s.ytimg.com"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:", "https://i.ytimg.com"],
        mediaSrc: ["'self'", "blob:", "https:", "http:"],
        frameSrc: ["'self'", "https://www.youtube.com", "https://www.youtube-nocookie.com"],
        connectSrc: ["'self'", "ws:", "wss:"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    frameguard: { action: "deny" },
    hsts: config.cookieSecure
      ? { maxAge: 31536000, includeSubDomains: true }
      : false,
  })
);

app.use((_, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  next();
});

app.use("/api", (_, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

app.use(express.json({ limit: "16kb" }));
app.use(cookieParser());

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function getAuthenticatedUser(req: Request): string | null {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof token !== "string" || !token) return null;
  const username = verifySessionToken(token, config.sessionSecret);
  if (!username || !Object.prototype.hasOwnProperty.call(config.users, username)) {
    return null;
  }
  return username;
}

function parseCookiesHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) result[key] = val;
  }
  return result;
}

app.get("/api/health", (_req: Request, res: Response) => {
  res.json({ status: "ok" });
});

app.post("/api/auth/login", (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (rateLimiter.isBlocked(ip)) {
    res.status(429).json({
      detail: "Too many failed login attempts. Try again later.",
    });
    return;
  }

  const username = typeof req.body?.username === "string" ? req.body.username : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  const authenticated = authenticateUser(username, password, config.users);
  if (!authenticated) {
    rateLimiter.recordFailure(ip);
    res.status(401).json({ detail: "Invalid credentials" });
    return;
  }

  rateLimiter.reset(ip);
  const token = createSessionToken(
    authenticated,
    config.sessionSecret,
    config.sessionTtlSeconds
  );
  res.cookie(SESSION_COOKIE_NAME, token, {
    maxAge: config.sessionTtlSeconds * 1000,
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "strict",
    path: "/",
  });
  res.json({ username: authenticated });
});

app.post("/api/auth/logout", (_req: Request, res: Response) => {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "strict",
    path: "/",
  });
  res.json({ status: "logged_out" });
});

app.get("/api/auth/me", (req: Request, res: Response) => {
  const username = getAuthenticatedUser(req);
  if (!username) {
    res.status(401).json({ detail: "Not authenticated" });
    return;
  }
  res.json({
    username,
    iceServers: config.iceServers,
  });
});

if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get("*", (req: Request, res: Response) => {
    if (req.path.startsWith("/api/") || req.path === "/ws") {
      res.status(404).json({ detail: "Not found" });
      return;
    }
    res.sendFile(path.join(FRONTEND_DIST, "index.html"));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (reqUrl.pathname !== "/ws") {
    socket.destroy();
    return;
  }

  const origin = (req.headers.origin ?? "").replace(/\/+$/, "");
  let originAllowed = !origin || config.allowedOrigins.length === 0;
  if (!originAllowed && origin) {
    if (config.allowedOrigins.includes(origin)) {
      originAllowed = true;
    } else {
      try {
        if (req.headers.host && new URL(origin).host === req.headers.host) {
          originAllowed = true;
        }
      } catch {
        originAllowed = false;
      }
    }
  }
  if (!originAllowed) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }

  const cookies = parseCookiesHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME] ?? "";
  const username = verifySessionToken(token, config.sessionSecret);
  if (!username || !Object.prototype.hasOwnProperty.call(config.users, username)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    roomManager.handleConnection(username, ws);
  });
});

roomManager.startHeartbeatMonitor();

server.listen(config.port, () => {
  console.log(`Server listening on port ${config.port}`);
});

process.on("SIGTERM", () => {
  roomManager.stopHeartbeatMonitor();
  server.close(() => process.exit(0));
});

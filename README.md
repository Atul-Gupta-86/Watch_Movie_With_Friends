# Private Watch Room

Minimal, deployable two-person movie watch room with synchronized playback, mandatory partner-stop tracking, and peer-to-peer WebRTC video calling.

## Features (Strictly Minimal)
- **Strict 2-User Authentication**: Only the two configured users in `.env` can sign in. No registration, no user directory, no extra endpoints.
- **Synchronized Movie Player**: Load a local video file or paste a direct movie URL.
- **Mandatory Partner-Stop Tracking**:
  - If either person pauses, buffers/stalls, or loses their internet connection (detected via browser `offline` event, WebSocket close, or 5-second server heartbeat timeout), the other person's video immediately stops and displays:
    - `Your partner's video is stopped (Partner paused the video)`
    - `Your partner's video is stopped (Partner is buffering / connection slow)`
    - `Your partner's video is stopped (Partner's internet connection stopped)`
- **WebRTC Video Call**: Peer-to-peer video & audio with **Mute/Unmute Mic** and **Mute/Unmute Video** controls.

## Security Model
- **Zero credentials in source code or frontend**: Usernames and salted `scrypt` password hashes live exclusively in server-side environment variables (`.env`, gitignored).
- **HttpOnly, SameSite=Strict, Secure cookies**: Session tokens are signed with HMAC-SHA256 (`SESSION_SECRET`) and cannot be read by client-side JavaScript.
- **Brute-force & CSWSH protection**: IP rate limiting on `/api/auth/login`, constant-time password verification, `Origin` validation on WebSocket upgrades, `Helmet` security headers (CSP, HSTS, `X-Frame-Options: DENY`), and `Cache-Control: no-store` on `/api/*`.

## Folder Structure
```
Movie_Online/
├── .env.example
├── .gitignore
├── Dockerfile
├── docker-compose.yml
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── scripts/hash-password.ts
│   ├── src/
│   │   ├── auth.ts
│   │   ├── config.ts
│   │   ├── server.ts
│   │   └── wsRoom.ts
│   └── tests/auth.test.ts
└── frontend/
    ├── index.html
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    └── src/
        ├── App.tsx
        ├── main.tsx
        ├── styles.css
        ├── types.ts
        ├── components/
        │   ├── LoginForm.tsx
        │   ├── VideoCallPanel.tsx
        │   └── VideoPlayer.tsx
        └── hooks/
            ├── useRoomSocket.ts
            └── useWebRTC.ts
```

## Setup & Deployment

1. **Create `.env` from `.env.example`**:
   ```bash
   cp .env.example .env
   ```

2. **Generate `SESSION_SECRET`**:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. **Generate salted `scrypt` password hashes for both users**:
   ```bash
   cd backend
   npm install
   npm run hash-password
   ```
   Put the outputs into `USER1_USERNAME`, `USER1_PASSWORD_HASH`, `USER2_USERNAME`, and `USER2_PASSWORD_HASH` in `.env`.

4. **Run with Docker (Production)**:
   Put the app behind an HTTPS reverse proxy (Caddy, Nginx, Cloudflare, Render, Railway, or Fly.io) so WebRTC camera/mic permissions and `COOKIE_SECURE=true` work across the internet.
   ```bash
   docker compose up --build -d
   ```

5. **Run Locally (Development)**:
   Set `COOKIE_SECURE=false` in `.env` for local `http://localhost` testing.
   ```bash
   # Terminal 1 (Backend)
   cd backend && npm install && npm run dev

   # Terminal 2 (Frontend)
   cd frontend && npm install && npm run dev
   ```

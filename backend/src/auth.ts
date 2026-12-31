import crypto from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const DUMMY_HASH =
  "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

export function hashPassword(password: string): string {
  if (!password) {
    throw new Error("Password must not be empty.");
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      return false;
    }
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], "base64url");
    const expected = Buffer.from(parts[5], "base64url");
    if (!n || !r || !p || salt.length === 0 || expected.length === 0) {
      return false;
    }
    const computed = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
    return (
      computed.length === expected.length && crypto.timingSafeEqual(computed, expected)
    );
  } catch {
    return false;
  }
}

export function authenticateUser(
  username: string,
  password: string,
  users: Record<string, string>
): string | null {
  if (!username || !password) return null;

  const hasUser = Object.prototype.hasOwnProperty.call(users, username);
  if (!hasUser) {
    // Constant-time mitigation: run scrypt even when username does not exist
    verifyPassword(password, DUMMY_HASH);
    return null;
  }

  return verifyPassword(password, users[username]) ? username : null;
}

export function createSessionToken(
  username: string,
  secret: string,
  ttlSeconds = 86400
): string {
  const payload = {
    sub: username,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    jti: crypto.randomBytes(16).toString("hex"),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string, secret: string): string | null {
  if (!token || !token.includes(".")) return null;
  const [payloadB64, sigB64] = token.split(".", 2);
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(payloadB64)
      .digest();
    const actualSig = Buffer.from(sigB64, "base64url");
    if (
      expectedSig.length !== actualSig.length ||
      !crypto.timingSafeEqual(expectedSig, actualSig)
    ) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as { sub?: unknown; exp?: unknown };

    if (
      typeof payload.sub !== "string" ||
      !payload.sub ||
      typeof payload.exp !== "number" ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return payload.sub;
  } catch {
    return null;
  }
}

export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 15 * 60 * 1000
  ) {}

  private prune(key: string, now: number): number[] {
    const list = (this.failures.get(key) ?? []).filter((ts) => now - ts < this.windowMs);
    if (list.length === 0) {
      this.failures.delete(key);
    } else {
      this.failures.set(key, list);
    }
    return list;
  }

  isBlocked(key: string): boolean {
    return this.prune(key, Date.now()).length >= this.maxAttempts;
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const list = this.prune(key, now);
    list.push(now);
    this.failures.set(key, list);
  }

  reset(key: string): void {
    this.failures.delete(key);
  }
}

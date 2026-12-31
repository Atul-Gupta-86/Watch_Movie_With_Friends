import test from "node:test";
import assert from "node:assert/strict";
import {
  LoginRateLimiter,
  authenticateUser,
  createSessionToken,
  hashPassword,
  verifyPassword,
  verifySessionToken,
} from "../src/auth.js";

test("password hashing and constant-time verification", () => {
  const hash = hashPassword("SuperSecret!2026");
  assert.ok(hash.startsWith("scrypt$"));
  assert.equal(verifyPassword("SuperSecret!2026", hash), true);
  assert.equal(verifyPassword("WrongPassword", hash), false);
  assert.equal(verifyPassword("SuperSecret!2026", "malformed-hash"), false);
});

test("authenticateUser only allows the two configured users", () => {
  const users = {
    partner1: hashPassword("pass1"),
    partner2: hashPassword("pass2"),
  };

  assert.equal(authenticateUser("partner1", "pass1", users), "partner1");
  assert.equal(authenticateUser("partner2", "pass2", users), "partner2");
  assert.equal(authenticateUser("partner1", "pass2", users), null);
  assert.equal(authenticateUser("thirdperson", "pass1", users), null);
});

test("session tokens verify valid signatures and reject tampering or expiry", () => {
  const secret = "a".repeat(64);
  const token = createSessionToken("partner1", secret, 60);
  assert.equal(verifySessionToken(token, secret), "partner1");

  const tampered = `${token.slice(0, -1)}X`;
  assert.equal(verifySessionToken(tampered, secret), null);

  const expired = createSessionToken("partner1", secret, -10);
  assert.equal(verifySessionToken(expired, secret), null);
});

test("LoginRateLimiter blocks after max failed attempts and resets on success", () => {
  const limiter = new LoginRateLimiter(3, 60_000);
  assert.equal(limiter.isBlocked("1.2.3.4"), false);
  limiter.recordFailure("1.2.3.4");
  limiter.recordFailure("1.2.3.4");
  assert.equal(limiter.isBlocked("1.2.3.4"), false);
  limiter.recordFailure("1.2.3.4");
  assert.equal(limiter.isBlocked("1.2.3.4"), true);
  limiter.reset("1.2.3.4");
  assert.equal(limiter.isBlocked("1.2.3.4"), false);
});

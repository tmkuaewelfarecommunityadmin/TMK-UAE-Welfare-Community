import { describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import {
  checkRateLimit,
  generateRandomToken,
  generateSecureResetToken,
  getSessionSecret,
  hashPassword,
  SESSION_ALG,
  SESSION_AUDIENCE,
  SESSION_ISSUER,
  sha256Hex,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../../src/server/crypto.ts';

describe('crypto utilities', () => {
  it('hashes and verifies matching passwords with scrypt and rejects mismatches', () => {
    const hash = hashPassword('Village@2026');
    expect(hash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(verifyPassword('Village@2026', hash)).toBe(true);
    expect(verifyPassword('WrongPassword', hash)).toBe(false);
    expect(verifyPassword('Village@2026', 'malformed-hash')).toBe(false);
    expect(verifyPassword('Village@2026', ':deadbeef')).toBe(false);
  });

  it('produces deterministic SHA-256 hex digests and prefixed uppercase tokens', () => {
    expect(sha256Hex('hello')).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    );
    const token = generateRandomToken('TRK');
    expect(token).toMatch(/^TRK-[A-F0-9]{24}$/);
    expect(generateRandomToken()).toMatch(/^[A-F0-9]{24}$/);
    const resetToken = generateSecureResetToken('RST');
    expect(resetToken).toMatch(/^RST-[A-F0-9]{64}$/);
    expect(generateSecureResetToken('')).toMatch(/^[A-F0-9]{64}$/);
  });

  it('signs and verifies session tokens with explicit alg/iss/aud/jti and rejects tampered or mismatched claims', () => {
    const token = signSessionToken('user-123', 'vault_owner', 3600);
    const payload = verifySessionToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.alg).toBe(SESSION_ALG);
    expect(payload?.iss).toBe(SESSION_ISSUER);
    expect(payload?.aud).toBe(SESSION_AUDIENCE);
    expect(payload?.jti).toBeTruthy();
    expect(payload?.userId).toBe('user-123');
    expect(payload?.username).toBe('vault_owner');

    // Tamper with payload segment
    const parts = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ userId: 'attacker', username: 'vault_owner', exp: payload!.exp }),
      'utf8'
    ).toString('base64url');
    expect(verifySessionToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`)).toBeNull();
    expect(verifySessionToken('invalid.token')).toBeNull();

    // Valid signature on forbidden alg/iss/aud must still be rejected
    const badClaims = Buffer.from(
      JSON.stringify({
        alg: 'none',
        iss: SESSION_ISSUER,
        aud: SESSION_AUDIENCE,
        jti: 'jti-1',
        userId: 'user-123',
        username: 'vault_owner',
        ver: 1,
        iat: payload!.iat,
        exp: payload!.exp,
      }),
      'utf8'
    ).toString('base64url');
    const validSigForBadClaims = crypto
      .createHmac('sha256', getSessionSecret())
      .update(badClaims)
      .digest('base64url');
    expect(verifySessionToken(`vwcf.${badClaims}.${validSigForBadClaims}`)).toBeNull();

    const wrongAud = Buffer.from(
      JSON.stringify({
        alg: SESSION_ALG,
        iss: 'wrong-issuer',
        aud: 'wrong-audience',
        jti: 'jti-2',
        userId: 'user-123',
        username: 'vault_owner',
        ver: 1,
        iat: payload!.iat,
        exp: payload!.exp,
      }),
      'utf8'
    ).toString('base64url');
    const validSigForWrongAud = crypto
      .createHmac('sha256', getSessionSecret())
      .update(wrongAud)
      .digest('base64url');
    expect(verifySessionToken(`vwcf.${wrongAud}.${validSigForWrongAud}`)).toBeNull();

    // Expired token
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
      const shortToken = signSessionToken('user-123', 'vault_owner', 10);
      expect(verifySessionToken(shortToken)?.userId).toBe('user-123');
      vi.advanceTimersByTime(15_000);
      expect(verifySessionToken(shortToken)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces sliding-window rate limits per key', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
      const key = `rate-test-${Math.random()}`;
      expect(checkRateLimit(key, 2, 1000)).toBe(true);
      expect(checkRateLimit(key, 2, 1000)).toBe(true);
      expect(checkRateLimit(key, 2, 1000)).toBe(false);

      vi.advanceTimersByTime(1100);
      expect(checkRateLimit(key, 2, 1000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

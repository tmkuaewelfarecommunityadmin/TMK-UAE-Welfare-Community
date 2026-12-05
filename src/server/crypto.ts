import crypto from 'crypto';

// Runtime-ephemeral 256-bit fallback key when SESSION_SECRET is not configured in env.
const RUNTIME_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

export function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim() || '';
  if (configured.length >= 32) {
    return configured;
  }
  if (process.env.REQUIRE_SESSION_SECRET === 'true') {
    throw new Error(
      'SESSION_SECRET environment variable (minimum 32 characters) is required when REQUIRE_SESSION_SECRET=true.'
    );
  }
  if (process.env.NODE_ENV !== 'production' && configured.length >= 16) {
    return configured;
  }
  return RUNTIME_SESSION_SECRET;
}

export function validateSessionSecretForStartup(): void {
  const configured = process.env.SESSION_SECRET?.trim() || '';
  if (process.env.REQUIRE_SESSION_SECRET === 'true' && configured.length < 32) {
    throw new Error(
      'SESSION_SECRET environment variable (minimum 32 characters) is required when REQUIRE_SESSION_SECRET=true.'
    );
  }
  if (process.env.NODE_ENV === 'production' && configured.length < 32) {
    console.warn(
      'SESSION_SECRET is not set (or under 32 chars); using an ephemeral per-instance signing key. Configure SESSION_SECRET (>= 32 chars) for multi-instance persistence.'
    );
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const expectedBuf = Buffer.from(keyHex, 'hex');
  const actualBuf = crypto.scryptSync(password, salt, 64);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateRandomToken(prefix = ''): string {
  const random = crypto.randomBytes(12).toString('hex').toUpperCase();
  return prefix ? `${prefix}-${random}` : random;
}

export interface SessionTokenPayload {
  userId: string;
  username: string;
  ver: number;
  iat: number;
  exp: number;
}

export function signSessionToken(
  userId: string,
  username: string,
  ttlSeconds = 60 * 60 * 12,
  tokenVersion = 1
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    userId,
    username,
    ver: tokenVersion,
    iat: now,
    exp: now + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `vwcf.${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  if (!token.startsWith('vwcf.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  let expectedSig: string;
  try {
    expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(encoded)
      .digest('base64url');
  } catch {
    return null;
  }

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as Partial<SessionTokenPayload>;
    if (!parsed.userId || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      userId: parsed.userId,
      username: String(parsed.username || ''),
      ver: typeof parsed.ver === 'number' ? parsed.ver : 1,
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

// Bounded sliding-window in-memory rate limiter (used by unit tests & non-DB fallback)
const rateBuckets = new Map<string, { timestamps: number[]; windowMs: number }>();
const MAX_RATE_BUCKET_KEYS = 5000;

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;

  if (rateBuckets.size >= MAX_RATE_BUCKET_KEYS) {
    for (const [k, entry] of rateBuckets.entries()) {
      const active = entry.timestamps.filter((ts) => ts > now - entry.windowMs);
      if (active.length === 0) {
        rateBuckets.delete(k);
      }
      if (rateBuckets.size < MAX_RATE_BUCKET_KEYS) break;
    }
    if (rateBuckets.size >= MAX_RATE_BUCKET_KEYS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
    }
  }

  const existing = rateBuckets.get(key);
  const timestamps = (existing?.timestamps || []).filter((ts) => ts > cutoff);
  if (timestamps.length >= maxRequests) {
    rateBuckets.set(key, { timestamps, windowMs });
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(key, { timestamps, windowMs });
  return true;
}

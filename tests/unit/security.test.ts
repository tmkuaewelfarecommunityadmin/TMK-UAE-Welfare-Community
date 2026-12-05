import { afterEach, describe, expect, it } from 'vitest';
import {
  getSessionSecret,
  signSessionToken,
  timingSafeEqualHex,
  validateSessionSecretForStartup,
  verifySessionToken,
} from '../../src/server/crypto.ts';
import { validateSafeOutboundWebhookUrl } from '../../src/server/rateLimit.ts';
import {
  detectBinaryMimeType,
  sanitizeUploadFileName,
  validateAttachmentPayload,
  validateAvatarDataUrl,
  validateSlideImageUrl,
} from '../../src/server/upload.ts';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_SESSION_SECRET = process.env.SESSION_SECRET;
const ORIGINAL_REQUIRE_SESSION_SECRET = process.env.REQUIRE_SESSION_SECRET;

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  if (ORIGINAL_SESSION_SECRET === undefined) {
    delete process.env.SESSION_SECRET;
  } else {
    process.env.SESSION_SECRET = ORIGINAL_SESSION_SECRET;
  }
  if (ORIGINAL_REQUIRE_SESSION_SECRET === undefined) {
    delete process.env.REQUIRE_SESSION_SECRET;
  } else {
    process.env.REQUIRE_SESSION_SECRET = ORIGINAL_REQUIRE_SESSION_SECRET;
  }
});

describe('security hardening controls', () => {
  it('uses a 256-bit runtime key fallback when SESSION_SECRET is unset and fails closed when REQUIRE_SESSION_SECRET=true', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_SECRET;
    delete process.env.REQUIRE_SESSION_SECRET;
    expect(() => validateSessionSecretForStartup()).not.toThrow();
    expect(getSessionSecret()).toMatch(/^[a-f0-9]{64}$/);

    process.env.REQUIRE_SESSION_SECRET = 'true';
    expect(() => validateSessionSecretForStartup()).toThrow(/SESSION_SECRET/i);
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/i);

    process.env.SESSION_SECRET = 'too-short-secret';
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/i);

    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    expect(() => validateSessionSecretForStartup()).not.toThrow();
    expect(getSessionSecret()).toBe('0123456789abcdef0123456789abcdef');
  });

  it('compares hex hashes with constant-time equality and embeds tokenVersion in session tokens', () => {
    expect(timingSafeEqualHex('abcdef1234', 'abcdef1234')).toBe(true);
    expect(timingSafeEqualHex('abcdef1234', 'abcdef1235')).toBe(false);
    expect(timingSafeEqualHex('abcdef', 'abcdef00')).toBe(false);
    expect(timingSafeEqualHex('', '')).toBe(false);

    const token = signSessionToken('u1', 'alice', 3600, 4);
    const verified = verifySessionToken(token);
    expect(verified?.ver).toBe(4);
    expect(verified?.userId).toBe('u1');
  });

  it('validates upload magic bytes and rejects MIME-spoofed files, HTML, and SVG', () => {
    // Valid minimal 1x1 PNG header + bytes
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(detectBinaryMimeType(pngBytes)).toBe('image/png');
    const validAttachment = validateAttachmentPayload({
      fileName: '../../receipt<script>.png',
      mimeType: 'image/png',
      fileDataBase64: pngBytes.toString('base64'),
    });
    expect(validAttachment?.mimeType).toBe('image/png');
    expect(validAttachment?.fileName).toBe('____receipt_script_.png');
    expect(validAttachment?.fileName).not.toContain('..');
    expect(validAttachment?.fileName).not.toContain('/');

    // Valid PDF signature
    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
    expect(detectBinaryMimeType(pdfBytes)).toBe('application/pdf');
    expect(
      validateAttachmentPayload({
        fileName: 'doc.pdf',
        mimeType: 'application/pdf',
        fileDataBase64: pdfBytes.toString('base64'),
      })?.mimeType
    ).toBe('application/pdf');

    // Spoofed HTML payload pretending to be PNG
    const htmlSpoof = Buffer.from('<script>alert(1)</script>', 'utf8').toString('base64');
    expect(() =>
      validateAttachmentPayload({
        fileName: 'evil.png',
        mimeType: 'image/png',
        fileDataBase64: htmlSpoof,
      })
    ).toThrow(/signature/i);

    // Declared JPEG containing real PNG bytes -> content mismatch
    expect(() =>
      validateAttachmentPayload({
        fileName: 'mismatch.jpg',
        mimeType: 'image/jpeg',
        fileDataBase64: pngBytes.toString('base64'),
      })
    ).toThrow(/match/i);

    // SVG avatar rejected
    expect(() =>
      validateAvatarDataUrl('data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64'))
    ).toThrow(/PNG, JPG, or WEBP/i);

    // Valid PNG avatar passes
    const validAvatar = validateAvatarDataUrl(`data:image/png;base64,${pngBytes.toString('base64')}`);
    expect(validAvatar).toMatch(/^data:image\/png;base64,/);

    // Local slide path allowed; external URL rejected
    expect(validateSlideImageUrl('/slides/village_hero.png')).toBe('/slides/village_hero.png');
    expect(() => validateSlideImageUrl('https://evil.example/img.png')).toThrow();
    expect(sanitizeUploadFileName('../a\\b/c.pdf')).toBe('__a_b_c.pdf');
  });

  it('blocks private, loopback, and metadata IP addresses for outbound webhook URLs (SSRF defense)', () => {
    expect(validateSafeOutboundWebhookUrl('https://hooks.example.org/reset')?.href).toBe(
      'https://hooks.example.org/reset'
    );
    expect(validateSafeOutboundWebhookUrl('http://127.0.0.1:8080/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('http://localhost:3000/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://10.0.0.5/internal')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://192.168.1.25/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://172.16.0.10/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('ftp://hooks.example.org/file')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('not-a-url')).toBeNull();
  });
});

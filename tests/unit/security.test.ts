import { afterEach, describe, expect, it } from 'vitest';
import {
  getSessionSecret,
  signSessionToken,
  timingSafeEqualHex,
  validateSessionSecretForStartup,
  verifySessionToken,
} from '../../src/server/crypto.ts';
import {
  getTrustedClientIp,
  validateSafeOutboundWebhookUrl,
} from '../../src/server/rateLimit.ts';
import { validatePushSubscriptionPayload } from '../../src/server/push.ts';
import {
  detectBinaryMimeType,
  MAX_ATTACHMENT_BYTES,
  sanitizeUploadFileName,
  validateAttachmentPayload,
  validateAvatarDataUrl,
  validateSlideImageUrl,
  validateVoiceAttachmentPayload,
} from '../../src/server/upload.ts';
import { isGcsEnabled, validateGcsObjectKey } from '../../src/server/gcs.ts';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_APP_ENV = process.env.APP_ENV;
const ORIGINAL_SESSION_SECRET = process.env.SESSION_SECRET;
const ORIGINAL_REQUIRE_SESSION_SECRET = process.env.REQUIRE_SESSION_SECRET;
const ORIGINAL_GCS_BUCKET_NAME = process.env.GCS_BUCKET_NAME;

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  if (ORIGINAL_APP_ENV === undefined) {
    delete process.env.APP_ENV;
  } else {
    process.env.APP_ENV = ORIGINAL_APP_ENV;
  }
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
  if (ORIGINAL_GCS_BUCKET_NAME === undefined) {
    delete process.env.GCS_BUCKET_NAME;
  } else {
    process.env.GCS_BUCKET_NAME = ORIGINAL_GCS_BUCKET_NAME;
  }
});

describe('security hardening controls', () => {
  it('uses runtime fallback only in non-deployed preview and fails closed in deployed APP_ENV or REQUIRE_SESSION_SECRET=true', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.APP_ENV;
    delete process.env.SESSION_SECRET;
    delete process.env.REQUIRE_SESSION_SECRET;
    expect(() => validateSessionSecretForStartup()).not.toThrow();
    expect(getSessionSecret()).toMatch(/^[a-f0-9]{64}$/);

    // Deployed environments must fail closed without a strong SESSION_SECRET
    for (const deployedEnv of ['dev', 'stage', 'prod']) {
      process.env.APP_ENV = deployedEnv;
      delete process.env.SESSION_SECRET;
      expect(() => validateSessionSecretForStartup()).toThrow(/SESSION_SECRET/i);
      expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/i);
    }

    delete process.env.APP_ENV;
    process.env.REQUIRE_SESSION_SECRET = 'true';
    expect(() => validateSessionSecretForStartup()).toThrow(/SESSION_SECRET/i);
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/i);

    process.env.SESSION_SECRET = 'too-short-secret';
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/i);

    process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef';
    process.env.APP_ENV = 'prod';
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

  it('validates upload extension, declared MIME, binary magic bytes, and size limits', () => {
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

    // Extension mismatch (.html filename with PNG MIME + PNG bytes) rejected
    expect(() =>
      validateAttachmentPayload({
        fileName: 'polyglot.html',
        mimeType: 'image/png',
        fileDataBase64: pngBytes.toString('base64'),
      })
    ).toThrow(/extension/i);

    // Valid JPEG signatures (JFIF, EXIF, DQT) + image/jpg alias + empty/octet-stream MIME fallback
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66]);
    expect(detectBinaryMimeType(jpgBytes)).toBe('image/jpeg');
    expect(
      validateAttachmentPayload({
        fileName: 'Receipt.JPG',
        mimeType: 'image/jpg',
        fileDataBase64: jpgBytes.toString('base64'),
      })?.mimeType
    ).toBe('image/jpeg');
    expect(
      validateAttachmentPayload({
        fileName: 'photo.jpeg',
        mimeType: '',
        fileDataBase64: `data:application/octet-stream;base64,${jpgBytes.toString('base64')}`,
      })?.mimeType
    ).toBe('image/jpeg');

    // Valid PDF signature (standard, BOM/whitespace-prefixed, and x-pdf/empty MIME)
    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
    const bomPdfBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf, 0x0a, 0x20]), pdfBytes]);
    expect(detectBinaryMimeType(pdfBytes)).toBe('application/pdf');
    expect(detectBinaryMimeType(bomPdfBytes)).toBe('application/pdf');
    expect(
      validateAttachmentPayload({
        fileName: 'doc.pdf',
        mimeType: 'application/pdf',
        fileDataBase64: pdfBytes.toString('base64'),
      })?.mimeType
    ).toBe('application/pdf');
    expect(
      validateAttachmentPayload({
        fileName: 'bank_statement.PDF',
        mimeType: 'application/x-pdf',
        fileDataBase64: bomPdfBytes.toString('base64'),
      })?.mimeType
    ).toBe('application/pdf');

    // Polyglot HTML disguised before %PDF- header rejected
    const htmlBeforePdf = Buffer.from('<script>alert(1)</script>%PDF-1.7\n', 'ascii');
    expect(detectBinaryMimeType(htmlBeforePdf)).toBeNull();

    // Malformed PDF version (%PDF-9.x) rejected
    const badPdfBytes = Buffer.from('%PDF-9.0\n1 0 obj\n', 'ascii');
    expect(detectBinaryMimeType(badPdfBytes)).toBeNull();
    expect(() =>
      validateAttachmentPayload({
        fileName: 'bad.pdf',
        mimeType: 'application/pdf',
        fileDataBase64: badPdfBytes.toString('base64'),
      })
    ).toThrow(/signature/i);

    // Oversized base64 rejected pre-allocation
    const oversizedBase64 = 'A'.repeat(Math.ceil(((MAX_ATTACHMENT_BYTES + 1024) * 4) / 3) + 4);
    expect(() =>
      validateAttachmentPayload({
        fileName: 'huge.png',
        mimeType: 'image/png',
        fileDataBase64: oversizedBase64,
      })
    ).toThrow(/2 MB/i);

    // Spoofed HTML payload pretending to be PNG
    const htmlSpoof = Buffer.from('<script>alert(1)</script>', 'utf8').toString('base64');
    expect(() =>
      validateAttachmentPayload({
        fileName: 'evil.png',
        mimeType: 'image/png',
        fileDataBase64: htmlSpoof,
      })
    ).toThrow(/signature/i);

    // Real PNG/WEBP bytes saved under .jpg extension (common on WhatsApp/mobile downloads) normalized to detected image MIME
    const normalizedJpgName = validateAttachmentPayload({
      fileName: 'whatsapp_receipt.jpg',
      mimeType: 'image/jpeg',
      fileDataBase64: pngBytes.toString('base64'),
    });
    expect(normalizedJpgName?.mimeType).toBe('image/png');

    // Cross-category spoofs (PDF disguised as JPG or PNG disguised as PDF) strictly rejected
    expect(() =>
      validateAttachmentPayload({
        fileName: 'fake.pdf',
        mimeType: 'application/pdf',
        fileDataBase64: pngBytes.toString('base64'),
      })
    ).toThrow(/match/i);
    expect(() =>
      validateAttachmentPayload({
        fileName: 'fake.jpg',
        mimeType: 'image/jpeg',
        fileDataBase64: pdfBytes.toString('base64'),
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

  it('blocks SSRF targets, embedded credentials, and non-HTTPS webhooks in production', () => {
    expect(validateSafeOutboundWebhookUrl('https://hooks.example.org/reset')?.href).toBe(
      'https://hooks.example.org/reset'
    );
    expect(validateSafeOutboundWebhookUrl('https://user:pass@hooks.example.org/reset')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('http://127.0.0.1:8080/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('http://localhost:3000/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://10.0.0.5/internal')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://192.168.1.25/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://172.16.0.10/hook')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('ftp://hooks.example.org/file')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('not-a-url')).toBeNull();

    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'prod';
    expect(validateSafeOutboundWebhookUrl('http://hooks.example.org/reset')).toBeNull();
    expect(validateSafeOutboundWebhookUrl('https://hooks.example.org/reset')?.href).toBe(
      'https://hooks.example.org/reset'
    );
  });

  it('extracts client IP from trusted req.ip rather than spoofable headers', () => {
    const req = {
      ip: '203.0.113.50',
      socket: { remoteAddress: '10.0.0.1' } as any,
    };
    expect(getTrustedClientIp(req)).toBe('203.0.113.50');
  });

  it('validates committee voice note audio magic bytes and rejects forged audio payloads', () => {
    const webmBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00]);
    const oggBytes = Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00', 'latin1');
    const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1');
    const mp3Bytes = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1');

    expect(detectBinaryMimeType(webmBytes)).toBe('audio/webm');
    expect(detectBinaryMimeType(oggBytes)).toBe('audio/ogg');
    expect(detectBinaryMimeType(wavBytes)).toBe('audio/wav');
    expect(detectBinaryMimeType(mp3Bytes)).toBe('audio/mpeg');

    const validWebm = validateVoiceAttachmentPayload({
      fileName: 'review.webm',
      mimeType: 'audio/webm;codecs=opus',
      fileDataBase64: webmBytes.toString('base64'),
    });
    expect(validWebm?.mimeType).toBe('audio/webm');

    const validOgg = validateVoiceAttachmentPayload({
      fileName: 'review.ogg',
      mimeType: 'audio/ogg',
      fileDataBase64: oggBytes.toString('base64'),
    });
    expect(validOgg?.mimeType).toBe('audio/ogg');

    // Standard attachment uploader must still reject audio files
    expect(() =>
      validateAttachmentPayload({
        fileName: 'review.webm',
        mimeType: 'audio/webm',
        fileDataBase64: webmBytes.toString('base64'),
      })
    ).toThrow(/PNG, JPG, WEBP, PDF/i);

    // Forged executable disguised as .webm rejected by magic bytes
    const exeSpoof = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00', 'latin1');
    expect(() =>
      validateVoiceAttachmentPayload({
        fileName: 'fake-voice.webm',
        mimeType: 'audio/webm',
        fileDataBase64: exeSpoof.toString('base64'),
      })
    ).toThrow(/signature/i);

    // Mismatched audio extension rejected
    expect(() =>
      validateVoiceAttachmentPayload({
        fileName: 'voice.wav',
        mimeType: 'audio/webm',
        fileDataBase64: webmBytes.toString('base64'),
      })
    ).toThrow(/extension/i);
  });

  it('validates Web Push subscription endpoints and encryption keys safely', () => {
    const valid = validatePushSubscriptionPayload({
      endpoint: 'https://fcm.googleapis.com/fcm/send/sample-token-123',
      keys: {
        p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456',
        auth: 'SampleAuthSecretBase64Url1234',
      },
    });
    expect(valid).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/sample-token-123',
      p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456',
      auth: 'SampleAuthSecretBase64Url1234',
    });

    // Rejects arbitrary non-allowlisted hosts, private/metadata IPs, HTTP non-localhost, short keys, credentials, or malformed URLs
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'https://evil.example.org/push',
        keys: { p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456', auth: 'SampleAuthSecretBase64Url1234' },
      })
    ).toBeNull();
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'https://169.254.169.254/latest/meta-data',
        keys: { p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456', auth: 'SampleAuthSecretBase64Url1234' },
      })
    ).toBeNull();
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'https://user:pass@fcm.googleapis.com/fcm/send/sample',
        keys: { p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456', auth: 'SampleAuthSecretBase64Url1234' },
      })
    ).toBeNull();
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/sample',
        keys: { p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456', auth: 'SampleAuthSecretBase64Url1234' },
      })
    )?.not.toBeNull();
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'http://push.example.org/sub',
        keys: { p256dh: 'BOr7fSamplePublicKeyBase64UrlEncodedString123456', auth: 'SampleAuthSecretBase64Url1234' },
      })
    ).toBeNull();
    expect(
      validatePushSubscriptionPayload({
        endpoint: 'https://fcm.googleapis.com/fcm/send/sample',
        keys: { p256dh: 'short', auth: 'short' },
      })
    ).toBeNull();
    expect(validatePushSubscriptionPayload(null)).toBeNull();
  });

  it('validates Cloud Storage object keys against traversal and disallowed characters', () => {
    expect(validateGcsObjectKey('assistance/2026/receipt-123.pdf')).toBe('assistance/2026/receipt-123.pdf');
    expect(() => validateGcsObjectKey('')).toThrow(/empty/i);
    expect(() => validateGcsObjectKey('/leading/slash.pdf')).toThrow(/disallowed/i);
    expect(() => validateGcsObjectKey('folder\\backslash.pdf')).toThrow(/disallowed/i);
    expect(() => validateGcsObjectKey('folder/has\0null.pdf')).toThrow(/disallowed/i);
    expect(() => validateGcsObjectKey('../secret/key.pdf')).toThrow(/traversal/i);
    expect(() => validateGcsObjectKey('assistance/../other/file.pdf')).toThrow(/traversal/i);
    expect(() => validateGcsObjectKey('assistance//double.pdf')).toThrow(/empty segment/i);
  });

  it('enables Cloud Storage only when GCS_BUCKET_NAME is configured', () => {
    delete process.env.GCS_BUCKET_NAME;
    expect(isGcsEnabled()).toBe(false);

    process.env.GCS_BUCKET_NAME = '';
    expect(isGcsEnabled()).toBe(false);

    process.env.GCS_BUCKET_NAME = 'tmk-welfare-dev-attachments';
    expect(isGcsEnabled()).toBe(true);
  });
});

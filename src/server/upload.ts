import path from 'path';

export const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);

const EXTENSION_TO_ALLOWED_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export const ALLOWED_VOICE_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
]);

const EXTENSION_TO_VOICE_MIMES: Record<string, string> = {
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.mp4': 'audio/mp4',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_AVATAR_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_SLIDE_BYTES = 1536 * 1024; // 1.5 MB

const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const MP4_AUDIO_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ', 'mp42', 'isom', 'iso2', 'qt  ', '3gp4', '3gp5']);

function isAsciiWhitespaceByte(byte: number): boolean {
  return byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;
}

export function detectBinaryMimeType(buf: Buffer): string | null {
  if (buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // WEBP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PDF: optional UTF-8 BOM + leading ASCII whitespace (max 64 bytes) then %PDF-1.x or %PDF-2.x
  let pdfOffset = 0;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    pdfOffset = 3;
  }
  while (pdfOffset < buf.length && pdfOffset < 64 && isAsciiWhitespaceByte(buf[pdfOffset])) {
    pdfOffset++;
  }
  if (
    buf.length >= pdfOffset + 8 &&
    buf.subarray(pdfOffset, pdfOffset + 5).toString('ascii') === '%PDF-' &&
    (buf[pdfOffset + 5] === 0x31 || buf[pdfOffset + 5] === 0x32)
  ) {
    return 'application/pdf';
  }

  // WebM audio/container: EBML header 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'audio/webm';
  }

  // Ogg audio: OggS
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'audio/ogg';
  }

  // WAV audio: RIFF....WAVE
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return 'audio/wav';
  }

  // MP4 / M4A audio container: ....ftyp<audio-brand>
  if (
    buf.length >= 12 &&
    buf.subarray(4, 8).toString('ascii') === 'ftyp' &&
    MP4_AUDIO_BRANDS.has(buf.subarray(8, 12).toString('ascii'))
  ) {
    return 'audio/mp4';
  }

  // MP3 audio: ID3 tag or MPEG frame sync
  if (
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }

  return null;
}

export function sanitizeUploadFileName(rawName: unknown): string {
  const base = String(rawName || 'proof')
    .replace(/[/\\]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim()
    .slice(0, 140);
  return base || 'proof';
}

function decodeStrictBase64(rawBase64: string, maxBytes: number, errorMessage: string): Buffer {
  const normalized = rawBase64.replace(/\s+/g, '');
  if (!normalized || normalized.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(normalized)) {
    throw new Error('Uploaded file data is malformed base64.');
  }
  const estimatedDecodedBytes = Math.ceil((normalized.length * 3) / 4);
  if (estimatedDecodedBytes > maxBytes + 3) {
    throw new Error(errorMessage);
  }
  const buf = Buffer.from(normalized, 'base64');
  if (buf.length === 0 || buf.length > maxBytes) {
    throw new Error(errorMessage);
  }
  return buf;
}

function normalizeDeclaredAttachmentMime(rawMime: string, ext: string): string {
  const base = rawMime.split(';')[0]?.trim().toLowerCase() || '';
  if (base === 'image/jpg' || base === 'image/pjpeg') return 'image/jpeg';
  if (base === 'image/x-png') return 'image/png';
  if (
    base === 'application/x-pdf' ||
    base === 'application/acrobat' ||
    base === 'applications/vnd.pdf' ||
    base === 'text/pdf'
  ) {
    return 'application/pdf';
  }
  if (!base || base === 'application/octet-stream' || base === 'binary/octet-stream') {
    return EXTENSION_TO_ALLOWED_MIMES[ext] || base;
  }
  return base;
}

function appendExtensionForMime(fileName: string, mimeType: string): string {
  const extByMime: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  const suffix = extByMime[mimeType];
  if (!suffix) return fileName;
  const maxBaseLen = Math.max(1, 140 - suffix.length);
  return `${fileName.slice(0, maxBaseLen)}${suffix}`;
}

export function validateAttachmentPayload(att: unknown): {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileDataBase64: string;
} | null {
  if (!att || typeof att !== 'object') return null;
  const obj = att as Record<string, unknown>;
  const rawFileName = sanitizeUploadFileName(obj.fileName);
  const ext = path.posix.extname(rawFileName).toLowerCase();
  const declaredMime = normalizeDeclaredAttachmentMime(String(obj.mimeType || ''), ext);
  const rawBase64 = String(obj.fileDataBase64 || '');
  const cleanBase64 = rawBase64.includes(',') ? rawBase64.split(',')[1] : rawBase64;

  if (!ALLOWED_ATTACHMENT_MIME_TYPES.has(declaredMime)) {
    throw new Error('Unsupported attachment type. Allowed: PNG, JPG, WEBP, PDF.');
  }

  const expectedMimeForExt = ext ? EXTENSION_TO_ALLOWED_MIMES[ext] : declaredMime;
  if (!expectedMimeForExt) {
    throw new Error('Uploaded file extension does not match its declared file type.');
  }
  const declaredIsImage = RASTER_IMAGE_MIME_TYPES.has(declaredMime);
  const extIsImage = RASTER_IMAGE_MIME_TYPES.has(expectedMimeForExt);
  if (declaredMime !== expectedMimeForExt && !(declaredIsImage && extIsImage)) {
    throw new Error('Uploaded file extension does not match its declared file type.');
  }

  const buf = decodeStrictBase64(
    cleanBase64,
    MAX_ATTACHMENT_BYTES,
    'Attachment must be non-empty and under 2 MB.'
  );

  const detectedMime = detectBinaryMimeType(buf);
  if (!detectedMime || !ALLOWED_ATTACHMENT_MIME_TYPES.has(detectedMime)) {
    throw new Error('Uploaded file signature does not match a valid PNG, JPG, WEBP, or PDF.');
  }

  const detectedIsImage = RASTER_IMAGE_MIME_TYPES.has(detectedMime);
  const matchesExact = detectedMime === declaredMime && detectedMime === expectedMimeForExt;
  const matchesSafeImageFamily = detectedIsImage && declaredIsImage && extIsImage;
  if (!matchesExact && !matchesSafeImageFamily) {
    throw new Error('Uploaded file content does not match its declared file type.');
  }

  const finalFileName = ext ? rawFileName : appendExtensionForMime(rawFileName, detectedMime);

  return {
    fileName: finalFileName,
    mimeType: detectedMime,
    sizeBytes: buf.length,
    fileDataBase64: buf.toString('base64'),
  };
}

function normalizeDeclaredAudioMime(rawMime: string): string {
  const base = rawMime.split(';')[0]?.trim().toLowerCase() || '';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base;
}

export function validateVoiceAttachmentPayload(att: unknown): {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  fileDataBase64: string;
} | null {
  if (!att || typeof att !== 'object') return null;
  const obj = att as Record<string, unknown>;
  const fileName = sanitizeUploadFileName(obj.fileName || 'voice-note.webm');
  const declaredMime = normalizeDeclaredAudioMime(String(obj.mimeType || ''));
  const rawBase64 = String(obj.fileDataBase64 || '');
  const cleanBase64 = rawBase64.includes(',') ? rawBase64.split(',')[1] : rawBase64;

  if (!ALLOWED_VOICE_MIME_TYPES.has(declaredMime)) {
    throw new Error('Unsupported voice recording format. Allowed: WEBM, OGG, MP4/M4A, MP3, WAV.');
  }

  const ext = path.posix.extname(fileName).toLowerCase();
  const expectedMimeForExt = EXTENSION_TO_VOICE_MIMES[ext];
  if (!expectedMimeForExt || expectedMimeForExt !== declaredMime) {
    throw new Error('Voice file extension does not match its declared audio format.');
  }

  const buf = decodeStrictBase64(
    cleanBase64,
    MAX_ATTACHMENT_BYTES,
    'Voice recording must be non-empty and under 2 MB.'
  );

  const detectedMime = detectBinaryMimeType(buf);
  if (!detectedMime || !ALLOWED_VOICE_MIME_TYPES.has(detectedMime)) {
    throw new Error('Voice recording file signature does not match a valid audio file.');
  }
  if (detectedMime !== declaredMime || detectedMime !== expectedMimeForExt) {
    throw new Error('Voice recording content does not match its declared audio format.');
  }

  return {
    fileName,
    mimeType: detectedMime,
    sizeBytes: buf.length,
    fileDataBase64: buf.toString('base64'),
  };
}

export function validateAvatarDataUrl(raw: unknown): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new Error('Invalid avatar payload.');
  }
  const match = raw.trim().match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('Avatar photo must be a valid PNG, JPG, or WEBP image.');
  }
  const buf = decodeStrictBase64(
    match[2],
    MAX_AVATAR_BYTES,
    'Avatar photo must be non-empty and under 1 MB.'
  );
  const detectedMime = detectBinaryMimeType(buf);
  if (!detectedMime || !RASTER_IMAGE_MIME_TYPES.has(detectedMime)) {
    throw new Error('Avatar photo binary signature does not match PNG, JPG, or WEBP.');
  }
  return `data:${detectedMime};base64,${buf.toString('base64')}`;
}

export function validateSlideImageUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Slide image is required.');
  }
  const trimmed = raw.trim();
  if (/^\/slides\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(trimmed)) {
    return trimmed;
  }
  const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('Slide images must be valid PNG, JPG, or WEBP files.');
  }
  const buf = decodeStrictBase64(
    match[2],
    MAX_SLIDE_BYTES,
    'Each slider photo must be under 1.5 MB.'
  );
  const detectedMime = detectBinaryMimeType(buf);
  if (!detectedMime || !RASTER_IMAGE_MIME_TYPES.has(detectedMime)) {
    throw new Error('Slide image binary signature does not match PNG, JPG, or WEBP.');
  }
  return `data:${detectedMime};base64,${buf.toString('base64')}`;
}

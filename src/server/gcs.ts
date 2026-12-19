import { Storage } from '@google-cloud/storage';

let storageClient: Storage | null = null;

function getStorageClient(): Storage | null {
  if (!storageClient) {
    const bucketName = process.env.GCS_BUCKET_NAME;
    if (bucketName) {
      try {
        storageClient = new Storage();
      } catch (err) {
        console.warn('Failed to initialize Google Cloud Storage client:', err);
      }
    }
  }
  return storageClient;
}

export function validateGcsObjectKey(objectKey: string): string {
  const key = typeof objectKey === 'string' ? objectKey.trim() : '';
  if (!key) {
    throw new Error('Invalid GCS object key: key must not be empty.');
  }
  if (key.includes('\0') || key.includes('\\') || key.startsWith('/')) {
    throw new Error('Invalid GCS object key: disallowed path character.');
  }
  if (key.length > 1024) {
    throw new Error('Invalid GCS object key: exceeds maximum length.');
  }
  const segments = key.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error('Invalid GCS object key: path traversal or empty segment disallowed.');
  }
  return key;
}

export function isGcsEnabled(): boolean {
  return Boolean(process.env.GCS_BUCKET_NAME);
}

export async function uploadBufferToGcs(params: {
  buffer: Buffer;
  destinationPath: string;
  contentType: string;
}): Promise<string> {
  const bucketName = process.env.GCS_BUCKET_NAME;
  if (!bucketName) {
    throw new Error('GCS_BUCKET_NAME is not configured.');
  }
  const safeKey = validateGcsObjectKey(params.destinationPath);
  const storage = getStorageClient();
  if (!storage) {
    throw new Error('Google Cloud Storage client is not initialized.');
  }

  const bucket = storage.bucket(bucketName);
  const file = bucket.file(safeKey);

  await file.save(params.buffer, {
    contentType: params.contentType,
    resumable: false,
    metadata: {
      cacheControl: 'private, max-age=0, no-transform',
    },
  });

  return safeKey;
}

export async function downloadBufferFromGcs(objectKey: string): Promise<Buffer> {
  const bucketName = process.env.GCS_BUCKET_NAME;
  if (!bucketName) {
    throw new Error('GCS_BUCKET_NAME is not configured.');
  }
  const safeKey = validateGcsObjectKey(objectKey);
  const storage = getStorageClient();
  if (!storage) {
    throw new Error('Google Cloud Storage client is not initialized.');
  }

  const bucket = storage.bucket(bucketName);
  const file = bucket.file(safeKey);
  const [exists] = await file.exists();
  if (!exists) {
    throw new Error('Object not found in Cloud Storage.');
  }

  const [contents] = await file.download();
  return contents;
}

export async function deleteObjectFromGcs(objectKey: string): Promise<void> {
  const bucketName = process.env.GCS_BUCKET_NAME;
  if (!bucketName || !objectKey) return;
  const safeKey = validateGcsObjectKey(objectKey);
  const storage = getStorageClient();
  if (!storage) return;

  try {
    const bucket = storage.bucket(bucketName);
    await bucket.file(safeKey).delete({ ignoreNotFound: true });
  } catch (err) {
    console.warn('Failed to delete GCS object:', err);
  }
}

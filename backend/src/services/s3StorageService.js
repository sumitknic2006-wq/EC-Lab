import crypto from 'crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * AWS S3 Private Storage Service
 * Handles secure encrypted uploads, presigned temporary downloads,
 * safe deletion, and simulation/fallback for test/mock environments.
 */

// Dynamic Configuration Helpers
export function getS3BucketName() {
  return process.env.AWS_S3_BUCKET_NAME || '';
}

export function getS3Region() {
  return process.env.AWS_REGION || 'ap-southeast-2';
}

export function getPresignedExpirationSeconds() {
  const parsed = parseInt(process.env.AWS_S3_PRESIGNED_EXPIRATION_SECONDS || '300', 10);
  return Math.min(Math.max(1, isNaN(parsed) ? 300 : parsed), 300);
}

// In-memory mock storage for local testing when AWS credentials are not configured
const mockS3Store = new Map();

let s3ClientInstance = null;

/**
 * Returns whether real AWS S3 credentials and bucket are fully configured
 */
export function isS3Configured() {
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID &&
    process.env.AWS_SECRET_ACCESS_KEY &&
    process.env.AWS_S3_BUCKET_NAME &&
    process.env.AWS_S3_MOCK !== 'true'
  );
}

/**
 * Validates the storage configuration.
 * Returns mode ('s3' | 'mock') or throws/returns clear error on misconfiguration.
 */
export function validateStorageConfig() {
  const isProduction = process.env.NODE_ENV === 'production';

  // In production, mock storage is strictly prohibited
  if (isProduction && process.env.AWS_S3_MOCK === 'true') {
    return {
      valid: false,
      mode: 'mock_prohibited_in_production',
      error: 'AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.',
    };
  }

  if (isS3Configured()) {
    return { valid: true, mode: 's3' };
  }

  // Detect partial or broken AWS credentials configuration
  const hasPartialConfig = Boolean(
    process.env.AWS_ACCESS_KEY_ID ||
    process.env.AWS_SECRET_ACCESS_KEY ||
    process.env.AWS_S3_BUCKET_NAME
  );

  if (hasPartialConfig && process.env.AWS_S3_MOCK !== 'true') {
    return {
      valid: false,
      mode: 'misconfigured',
      error: 'Incomplete AWS S3 configuration: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_S3_BUCKET_NAME must all be provided.',
    };
  }

  if (isProduction) {
    return {
      valid: false,
      mode: 'unconfigured_production',
      error: 'AWS S3 storage is not configured for production environment.',
    };
  }

  return { valid: true, mode: 'mock' };
}

/**
 * Returns the initialized S3 client instance or null if in mock mode.
 * Throws a clear error if configuration is incomplete or invalid.
 */
export function getS3Client() {
  const config = validateStorageConfig();
  if (!config.valid) {
    throw new Error(`[AWS Configuration Error] ${config.error}`);
  }

  if (config.mode === 'mock') {
    return null;
  }

  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client({
      region: getS3Region(),
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3ClientInstance;
}

/**
 * Resets cached S3 client instance (used for test configuration updates)
 */
export function _resetS3Client() {
  s3ClientInstance = null;
}

/**
 * Safely encodes filename for Content-Disposition header conforming to RFC 6266 / RFC 5987.
 * Prevents header injection and guarantees the browser initiates a download.
 */
export function formatContentDisposition(originalFileName) {
  const safeAscii = (originalFileName || 'download.bin')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 100);
  const encodedName = encodeURIComponent(originalFileName || 'download.bin');
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodedName}`;
}

/**
 * Generates an unpredictable server-side storage key.
 * Pattern: projects/${projectId}/${uuid}.${extension}
 */
export function generateStorageKey(projectId, extension = 'bin') {
  const safeExt = extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  const uniqueId = crypto.randomUUID();
  return `projects/${String(projectId)}/${uniqueId}.${safeExt}`;
}

/**
 * Uploads a file buffer to private S3 bucket.
 * Enforces Server-Side Encryption (AES256) and safe Content-Disposition.
 *
 * @param {Object} options
 * @param {Buffer} options.buffer - File binary content
 * @param {string} options.storageKey - Server-generated key
 * @param {string} options.mimeType - Verified MIME type
 * @param {string} options.originalFileName - User's original file name
 * @returns {Promise<{ storageKey: string, eTag?: string }>}
 */
export async function uploadFileToS3({ buffer, storageKey, mimeType, originalFileName }) {
  if (!buffer || !storageKey) {
    throw new Error('S3 upload requires valid buffer and storageKey');
  }

  const client = getS3Client();
  const bucketName = getS3BucketName();

  if (client) {
    // Real AWS S3 Upload
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: storageKey,
      Body: buffer,
      ContentType: mimeType || 'application/octet-stream',
      ContentDisposition: formatContentDisposition(originalFileName),
      ServerSideEncryption: 'AES256',
    });

    const response = await client.send(command);
    return {
      storageKey,
      eTag: response.ETag,
    };
  }

  // Simulated / Mock storage for local test environments
  mockS3Store.set(storageKey, {
    buffer,
    mimeType: mimeType || 'application/octet-stream',
    originalFileName,
    uploadedAt: new Date(),
  });

  return {
    storageKey,
    eTag: `"mock-${crypto.createHash('md5').update(buffer).digest('hex')}"`,
  };
}

/**
 * Generates a short-lived presigned download URL for authorized users.
 * Enforces attachment disposition, short lifetime (max 300s), and safe headers.
 *
 * @param {Object} options
 * @param {string} options.storageKey - S3 object key
 * @param {string} options.originalFileName - Original file name for download
 * @param {string} options.mimeType - Expected MIME type
 * @param {number} [options.expiresIn=300] - Expiry in seconds (capped strictly at 300)
 * @returns {Promise<{ downloadUrl: string, expiresInSeconds: number }>}
 */
export async function generatePresignedDownloadUrl({
  storageKey,
  originalFileName,
  mimeType,
  expiresIn,
}) {
  if (!storageKey) {
    throw new Error('Presigned download requires a valid storageKey');
  }

  const client = getS3Client();
  const bucketName = getS3BucketName();
  const region = getS3Region();
  const safeDisposition = formatContentDisposition(originalFileName);
  const safeExpiresIn = Math.min(
    Math.max(1, parseInt(expiresIn ?? getPresignedExpirationSeconds(), 10) || 300),
    300
  );

  if (client) {
    // Real AWS S3 Presigned URL
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: storageKey,
      ResponseContentDisposition: safeDisposition,
      ResponseContentType: mimeType || 'application/octet-stream',
    });

    const downloadUrl = await getSignedUrl(client, command, {
      expiresIn: safeExpiresIn,
    });

    return {
      downloadUrl,
      expiresInSeconds: safeExpiresIn,
    };
  }

  // Mock Presigned URL generation for testing
  const mockToken = crypto.randomBytes(16).toString('hex');
  const mockUrl = `https://${bucketName || 'ec-lab-mock-storage'}.s3.${region}.amazonaws.com/${storageKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${safeExpiresIn}&X-Amz-Signature=${mockToken}`;

  return {
    downloadUrl: mockUrl,
    expiresInSeconds: safeExpiresIn,
  };
}

/**
 * Deletes an object from private S3 storage.
 * Used for file removal and compensation rollback if database registration fails.
 *
 * @param {string} storageKey
 * @returns {Promise<boolean>}
 */
export async function deleteFileFromS3(storageKey) {
  if (!storageKey) return false;

  const client = getS3Client();
  const bucketName = getS3BucketName();

  if (client) {
    try {
      const command = new DeleteObjectCommand({
        Bucket: bucketName,
        Key: storageKey,
      });
      await client.send(command);
      return true;
    } catch (err) {
      console.error(`[S3 Deletion Failure] Failed to delete object "${storageKey}":`, err.message);
      return false;
    }
  }

  mockS3Store.delete(storageKey);
  return true;
}

/**
 * Test helper to inspect mock storage state
 */
export function _getMockStorage() {
  return mockS3Store;
}

export default {
  uploadFileToS3,
  generatePresignedDownloadUrl,
  deleteFileFromS3,
  generateStorageKey,
  formatContentDisposition,
  isS3Configured,
  validateStorageConfig,
  getS3Client,
  getS3BucketName,
  getS3Region,
  _resetS3Client,
  _getMockStorage,
};

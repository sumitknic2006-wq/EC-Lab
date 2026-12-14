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

// Version-aware in-memory mock storage for local/isolated testing
const mockS3Store = new Map();
let mockVersioningEnabled = true;

let s3ClientInstance = null;
let s3ClientOverride = null;

export const PRODUCTION_S3_BUCKET = 'ec-lab-private-storage-2026';

/**
 * Determines whether permanent deletion requires an explicit S3 VersionId.
 * Always true in production or against the versioned production bucket.
 * Supports unversioned test buckets or explicit unversioned mock compatibility in non-production.
 */
export function isBucketVersioningRequired({
  bucketName = getS3BucketName(),
  isMock = false,
} = {}) {
  if (process.env.NODE_ENV === 'production') {
    return true;
  }

  const normalizedBucket = typeof bucketName === 'string' ? bucketName.trim() : '';
  if (normalizedBucket === PRODUCTION_S3_BUCKET) {
    return true;
  }

  if (process.env.AWS_S3_VERSIONING_ENABLED === 'true') {
    return true;
  }

  if (process.env.AWS_S3_VERSIONING_ENABLED === 'false') {
    return false;
  }

  return isMock ? mockVersioningEnabled : false;
}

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
  if (s3ClientOverride && process.env.NODE_ENV !== 'production') {
    return s3ClientOverride;
  }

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
  s3ClientOverride = null;
}

/**
 * Test-only hook to inject a mock S3Client implementing .send() cleanly in non-production suites.
 */
export function _setS3ClientForTesting(mockClient) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Test S3 client override is prohibited in production.');
  }
  s3ClientOverride = mockClient || null;
}

/**
 * Test-only toggle for mock storage versioning behavior (defaults to versioned).
 */
export function _setMockVersioning(enabled) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Mock versioning toggle is prohibited in production.');
  }
  mockVersioningEnabled = Boolean(enabled);
}

/**
 * Test-only helper to clear mock storage between isolated test scenarios.
 */
export function _resetMockStorage() {
  mockS3Store.clear();
  mockVersioningEnabled = true;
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
 * @returns {Promise<{ storageKey: string, eTag?: string, versionId: string | null }>}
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
    const versionId =
      typeof response?.VersionId === 'string' && response.VersionId.trim()
        ? response.VersionId.trim()
        : null;

    return {
      storageKey,
      eTag: response?.ETag,
      versionId,
    };
  }

  // Simulated / Mock version-aware storage for local test environments
  const useVersioning = isBucketVersioningRequired({ bucketName, isMock: true });
  const versionId = useVersioning ? `mock-ver-${crypto.randomUUID()}` : null;
  const eTag = `"mock-${crypto.createHash('md5').update(buffer).digest('hex')}"`;

  let entry = mockS3Store.get(storageKey);
  if (!entry) {
    entry = {
      versions: new Map(),
      deleteMarkers: new Set(),
      latestVersionId: null,
    };
    mockS3Store.set(storageKey, entry);
  }

  const storeKey = versionId || '__unversioned__';
  entry.versions.set(storeKey, {
    buffer,
    mimeType: mimeType || 'application/octet-stream',
    originalFileName,
    eTag,
    versionId,
    uploadedAt: new Date(),
  });
  entry.latestVersionId = storeKey;

  return {
    storageKey,
    eTag,
    versionId,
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
 * Permanently deletes a specific object version from private S3 storage, or deletes an object
 * directly only when targeting genuinely unversioned test storage.
 * Fails closed without creating delete markers when versioned storage receives a null/missing versionId.
 *
 * @param {string} storageKey
 * @param {string|null} [versionId=null]
 * @returns {Promise<{ deleted: boolean, permanent: boolean, reason: string, statusCode?: number, error?: string, versionId?: string|null }>}
 */
export async function deleteFileFromS3(storageKey, versionId = null) {
  const cleanKey = typeof storageKey === 'string' && storageKey.trim() ? storageKey.trim() : null;
  if (!cleanKey) {
    return {
      deleted: false,
      permanent: false,
      reason: 'invalid_storage_key',
      statusCode: 400,
      error: 'Storage key is required for object deletion.',
    };
  }

  const cleanVersionId =
    typeof versionId === 'string' && versionId.trim() ? versionId.trim() : null;

  const client = getS3Client();
  const bucketName = getS3BucketName();
  const versioningRequired = isBucketVersioningRequired({
    bucketName,
    isMock: !client,
  });

  // Fail closed on versioned storage when no VersionId is available (prevents delete-marker-only illusions)
  if (versioningRequired && !cleanVersionId) {
    return {
      deleted: false,
      permanent: false,
      reason: 'legacy_version_id_required',
      statusCode: 409,
      error:
        'Permanent deletion blocked: this legacy document does not track an S3 VersionId and requires version identification/remediation.',
    };
  }

  if (client) {
    try {
      const commandInput = {
        Bucket: bucketName,
        Key: cleanKey,
        ...(cleanVersionId ? { VersionId: cleanVersionId } : {}),
      };
      const command = new DeleteObjectCommand(commandInput);
      const response = await client.send(command);

      const httpStatus = response?.$metadata?.httpStatusCode;
      if (!Number.isInteger(httpStatus) || httpStatus < 200 || httpStatus >= 300) {
        return {
          deleted: false,
          permanent: false,
          reason: 's3_unconfirmed_delete',
          statusCode: 502,
          error: 'Storage service did not confirm permanent object deletion.',
        };
      }

      if (cleanVersionId) {
        const confirmedVersion =
          typeof response?.VersionId === 'string' && response.VersionId.trim()
            ? response.VersionId.trim()
            : null;
        if (!confirmedVersion || confirmedVersion !== cleanVersionId) {
          return {
            deleted: false,
            permanent: false,
            reason: 's3_version_mismatch',
            statusCode: 502,
            error: 'Storage deletion response did not confirm the expected object version.',
          };
        }
        if (response?.DeleteMarker === true) {
          return {
            deleted: false,
            permanent: false,
            reason: 'delete_marker_unexpected',
            statusCode: 502,
            error: 'Storage deletion created a delete marker instead of removing the target version.',
          };
        }
      }

      return {
        deleted: true,
        permanent: true,
        reason: cleanVersionId ? 'version_deleted' : 'unversioned_deleted',
        storageKey: cleanKey,
        versionId: cleanVersionId,
      };
    } catch (err) {
      const safeName =
        err && typeof err.name === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(err.name)
          ? err.name
          : 'S3Error';
      const errCode = typeof err?.Code === 'string' ? err.Code : err?.code;
      const httpStatus = Number.isInteger(err?.$metadata?.httpStatusCode)
        ? err.$metadata.httpStatusCode
        : null;
      const isAccessDenied =
        safeName === 'AccessDenied' || errCode === 'AccessDenied' || httpStatus === 403;

      const reason = isAccessDenied ? 's3_access_denied' : 's3_delete_error';
      console.error(
        `[S3 Deletion Failure] reason=${reason} errorName=${safeName} httpStatus=${httpStatus ?? 'unknown'}`
      );

      return {
        deleted: false,
        permanent: false,
        reason,
        statusCode: isAccessDenied ? 500 : 502,
        error: isAccessDenied
          ? 'Storage service denied permission to permanently delete this object version.'
          : 'Storage service failed to permanently delete the private document.',
      };
    }
  }

  // Mock version-aware deletion
  const entry = mockS3Store.get(cleanKey);
  if (!versioningRequired) {
    mockS3Store.delete(cleanKey);
    return {
      deleted: true,
      permanent: true,
      reason: 'unversioned_deleted',
      storageKey: cleanKey,
      versionId: null,
    };
  }

  if (entry) {
    entry.versions.delete(cleanVersionId);
    entry.deleteMarkers.delete(cleanVersionId);
    if (entry.latestVersionId === cleanVersionId) {
      const remainingKeys = Array.from(entry.versions.keys());
      entry.latestVersionId =
        remainingKeys.length > 0 ? remainingKeys[remainingKeys.length - 1] : null;
    }
    if (entry.versions.size === 0 && entry.deleteMarkers.size === 0) {
      mockS3Store.delete(cleanKey);
    }
  }

  return {
    deleted: true,
    permanent: true,
    reason: 'version_deleted',
    storageKey: cleanKey,
    versionId: cleanVersionId,
  };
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
  isBucketVersioningRequired,
  getS3Client,
  getS3BucketName,
  getS3Region,
  _resetS3Client,
  _setS3ClientForTesting,
  _setMockVersioning,
  _resetMockStorage,
  _getMockStorage,
};

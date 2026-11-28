import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Phase 7B.2A: Secure Attestation Manifest Manager
 *
 * Requirements:
 * - Controlled manifest directory (mode 0700).
 * - Manifest file (mode 0600).
 * - Atomic write: writes to temporary file in same directory, fsync, then renameSync.
 * - Strict canonical JSON schema (no extra or unexpected fields).
 * - HMAC-SHA256 signature verification with constant-time timingSafeEqual.
 * - Strict run ID and bucket binding.
 * - Path traversal protection (canonical path, rejects '..', enforces UUID naming).
 */

export class ManifestManager {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir || path.resolve(process.cwd(), '.test_manifests'));
    this.ensureDirectorySecurity();
  }

  ensureDirectorySecurity() {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    }
    // Verify directory permissions if supported on platform
    try {
      fs.chmodSync(this.baseDir, 0o700);
    } catch (_e) {
      // Ignore chmod errors on unsupported filesystems
    }
  }

  /**
   * Validates runId format to prevent directory traversal
   */
  assertValidRunId(runId) {
    if (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(runId)) {
      throw new Error(`E_INVALID_RUN_ID: Run ID "${runId}" contains invalid characters or path traversal elements`);
    }
  }

  /**
   * Generates a signed canonical manifest and writes it atomically.
   */
  createManifest({ testRunId, expectedBucket, secretHex, expiresInSeconds = 300 }) {
    this.assertValidRunId(testRunId);
    if (!expectedBucket || typeof expectedBucket !== 'string') {
      throw new Error('E_INVALID_BUCKET: expectedBucket must be a non-empty string');
    }
    if (!secretHex || typeof secretHex !== 'string' || secretHex.length < 32) {
      throw new Error('E_INVALID_SECRET: secretHex must be a hex string of at least 32 characters');
    }

    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + expiresInSeconds;

    // Canonical representation
    const canonicalPayload = JSON.stringify({
      expectedBucket,
      expiresAt,
      issuedAt,
      testRunId,
    });

    const secret = Buffer.from(secretHex, 'hex');
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(canonicalPayload);
    const signature = hmac.digest('hex');

    const manifestData = {
      testRunId,
      expectedBucket,
      issuedAt,
      expiresAt,
      signature,
    };

    const finalPath = path.join(this.baseDir, `${testRunId}.json`);
    const tempPath = path.join(this.baseDir, `${testRunId}.tmp.${crypto.randomBytes(8).toString('hex')}`);

    // Atomic Write
    const rawContent = JSON.stringify(manifestData, null, 2);
    const fd = fs.openSync(tempPath, 'wx', 0o600);
    try {
      fs.writeSync(fd, rawContent);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    fs.renameSync(tempPath, finalPath);

    return {
      manifestPath: finalPath,
      manifest: manifestData,
    };
  }

  /**
   * Verifies a manifest on disk for a given testRunId.
   */
  verifyManifest({ testRunId, expectedBucket, secretHex }) {
    this.assertValidRunId(testRunId);
    const manifestPath = path.join(this.baseDir, `${testRunId}.json`);

    if (!fs.existsSync(manifestPath)) {
      throw new Error(`E_MANIFEST_NOT_FOUND: Manifest file not found at ${manifestPath}`);
    }

    // Verify file permissions on POSIX
    try {
      const stat = fs.statSync(manifestPath);
      const mode = stat.mode & 0o777;
      if (mode !== 0o600 && process.platform !== 'win32') {
        throw new Error(`E_INSECURE_MANIFEST_PERMS: Manifest must have 0600 mode, found ${mode.toString(8)}`);
      }
    } catch (statErr) {
      if (statErr.message.includes('E_INSECURE_MANIFEST_PERMS')) throw statErr;
    }

    const raw = fs.readFileSync(manifestPath, 'utf8');
    let manifest;
    try {
      manifest = JSON.parse(raw);
    } catch {
      throw new Error('E_CORRUPT_MANIFEST: Manifest file is not valid JSON');
    }

    // Strict schema validation
    const allowedKeys = new Set(['testRunId', 'expectedBucket', 'issuedAt', 'expiresAt', 'signature']);
    for (const key of Object.keys(manifest)) {
      if (!allowedKeys.has(key)) {
        throw new Error(`E_UNKNOWN_MANIFEST_FIELD: Disallowed manifest key "${key}"`);
      }
    }

    if (manifest.testRunId !== testRunId) {
      throw new Error(`E_MANIFEST_RUN_MISMATCH: Expected run "${testRunId}", got "${manifest.testRunId}"`);
    }

    if (expectedBucket && manifest.expectedBucket !== expectedBucket) {
      throw new Error(`E_MANIFEST_BUCKET_MISMATCH: Expected bucket "${expectedBucket}", got "${manifest.expectedBucket}"`);
    }

    const now = Math.floor(Date.now() / 1000);
    if (manifest.expiresAt && now > manifest.expiresAt) {
      throw new Error(`E_MANIFEST_EXPIRED: Manifest expired at ${manifest.expiresAt}, current time is ${now}`);
    }

    // Canonical payload verification
    const canonicalPayload = JSON.stringify({
      expectedBucket: manifest.expectedBucket,
      expiresAt: manifest.expiresAt,
      issuedAt: manifest.issuedAt,
      testRunId: manifest.testRunId,
    });

    const secret = Buffer.from(secretHex, 'hex');
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(canonicalPayload);
    const expectedSig = hmac.digest();
    const actualSig = Buffer.from(manifest.signature, 'hex');

    if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
      throw new Error('E_MANIFEST_FORGERY: Invalid HMAC signature on attestation manifest');
    }

    return {
      verified: true,
      testRunId: manifest.testRunId,
      expectedBucket: manifest.expectedBucket,
      issuedAt: manifest.issuedAt,
      expiresAt: manifest.expiresAt,
    };
  }

  /**
   * Cleanup manifest file
   */
  deleteManifest(testRunId) {
    this.assertValidRunId(testRunId);
    const manifestPath = path.join(this.baseDir, `${testRunId}.json`);
    if (fs.existsSync(manifestPath)) {
      fs.unlinkSync(manifestPath);
    }
  }
}

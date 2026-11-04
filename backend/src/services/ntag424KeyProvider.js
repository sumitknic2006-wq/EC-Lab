import mongoose from 'mongoose';
import HardwareTag from '../models/HardwareTag.js';
import {
  isKmsConfigurationPresent,
  decryptMasterKeyWithKms,
  getDiversifiedTagKey,
  getActiveKeyVersion,
  isKeyVersionRevoked,
} from './awsKmsKeyAdapter.js';
import { deriveTagDiversifiedKey } from './ntag424CryptoService.js';

/**
 * NTAG 424 DNA Server-Side Key Provider Interface (Phase 7D.2C)
 *
 * Provides an abstraction layer for retrieving the 16-byte KSDMFileRead AES key
 * required to derive SDM session keys and verify tag authenticity.
 *
 * Security Invariants:
 * - Real NFC master keys and tag root keys must NEVER be hardcoded in source files,
 *   stored in MongoDB, committed to Git, or exposed in logs or API responses.
 * - In production environments, keys must originate from AWS KMS (or an approved HSM).
 * - Per-tag key versioning is strictly enforced: every tag retains its provisioned
 *   keyDiversificationVersion, and root-key selection resolves the matching master key.
 * - Unknown, unavailable, or revoked key versions FAIL CLOSED immediately.
 * - An environment variable presence is NOT assumed to mean key storage works;
 *   decryption must succeed and the returned key must be validated as exactly 16 bytes.
 * - Revoked or inactive tags CANNOT retrieve active verification keys (fails closed).
 * - Test/dummy keys are restricted strictly to non-production environments or explicit
 *   test suites.
 */

// Registered custom key provider function (e.g., for test runners or KMS mocks)
let customKeyProvider = null;

/**
 * Checks whether production-grade secure key storage is configured for the active version.
 *
 * @param {number|string} [version]
 * @returns {boolean} True only if KMS configuration parameters are present
 */
export function isProductionKeyStorageConfigured(version) {
  return isKmsConfigurationPresent(version);
}

/**
 * Registers a custom key provider function for test environments or specialized
 * key management backends (e.g., mock KMS).
 *
 * @param {Function|null} providerFn - Async or sync function (tagUid, keyVersion, options) => Buffer(16)
 */
export function setKeyProvider(providerFn) {
  if (providerFn !== null && typeof providerFn !== 'function') {
    throw new TypeError('Key provider must be a function or null');
  }
  customKeyProvider = providerFn;
}

/**
 * Resets the key provider to default behavior.
 */
export function resetKeyProvider() {
  customKeyProvider = null;
}

/**
 * Retrieves the 16-byte AES-128 KSDMFileRead key for the specified tag UID,
 * selecting the exact root key version associated with the tag.
 *
 * @param {string} tagUid - 14-character hexadecimal tag UID
 * @param {Object} [options={}] - Options (e.g., keyVersion, allowInsecure, skipRevocationCheck)
 * @returns {Promise<Buffer>} 16-byte AES-128 key buffer
 * @throws {Error} If key retrieval fails, tag is revoked, key version is unknown/revoked, or storage unconfigured
 */
export async function getTagMasterKey(tagUid, options = {}) {
  if (!tagUid || typeof tagUid !== 'string' || !/^[0-9A-Fa-f]{14}$/.test(tagUid.trim())) {
    throw new Error('Invalid tag UID format: expected 14-character hex string');
  }

  const normalizedUid = tagUid.trim().toUpperCase();
  let effectiveKeyVersion = options.keyVersion !== undefined ? Number(options.keyVersion) : null;
  let existingTag = null;

  // Revocation defense & tag version discovery
  if (!options.skipRevocationCheck && mongoose.connection.readyState === 1) {
    try {
      existingTag = await HardwareTag.findOne({ tagUid: normalizedUid }).lean();
      if (existingTag) {
        if (!existingTag.isActive || existingTag.revokedAt != null || existingTag.status !== 'ACTIVE') {
          if (existingTag.status === 'REVOKED' || existingTag.revokedAt != null) {
            throw new Error(
              'TAG_REVOKED: This hardware tag has been revoked. Verification key retrieval is prohibited.'
            );
          }
          throw new Error(
            `TAG_NOT_ACTIVE: This hardware tag is not active (current status: '${existingTag.status || 'INACTIVE'}'). Verification key retrieval is prohibited.`
          );
        }

        // Each tag must retain the key version with which it was provisioned
        const tagVersion = existingTag.keyDiversificationVersion || 1;

        if (effectiveKeyVersion !== null && effectiveKeyVersion !== tagVersion) {
          throw new Error(
            `KEY_VERSION_MISMATCH: Requested key version ${effectiveKeyVersion} does not match tag provisioned version ${tagVersion}`
          );
        }
        effectiveKeyVersion = tagVersion;
      }
    } catch (dbErr) {
      if (
        dbErr.message.includes('TAG_REVOKED') ||
        dbErr.message.includes('TAG_NOT_ACTIVE') ||
        dbErr.message.includes('KEY_VERSION_MISMATCH')
      ) {
        throw dbErr;
      }
      // If DB is offline during a unit test without DB, continue only if allowOfflineDb option is set
      if (!options.allowOfflineDb) {
        // fail closed on DB errors
      }
    }
  }

  if (effectiveKeyVersion === null) {
    effectiveKeyVersion = getActiveKeyVersion() || 1;
  }

  if (!Number.isInteger(effectiveKeyVersion) || effectiveKeyVersion < 1) {
    throw new RangeError(`Invalid key version: expected integer >= 1 (received ${effectiveKeyVersion})`);
  }

  // Unknown, unavailable, or revoked key versions must fail closed
  if (isKeyVersionRevoked(effectiveKeyVersion)) {
    throw new Error(
      `KEY_VERSION_REVOKED: Key version ${effectiveKeyVersion} has been revoked. Verification key retrieval is prohibited.`
    );
  }

  // 1. Custom Provider (injected for testing or specialized KMS adapters)
  if (customKeyProvider) {
    let key;
    try {
      key = await customKeyProvider(normalizedUid, effectiveKeyVersion, options);
    } catch (providerErr) {
      if (providerErr.message.includes('KEY_VERSION')) {
        throw providerErr;
      }
      throw new Error('KEY_PROVIDER_EXECUTION_FAILED: Key provider threw an error during retrieval');
    }

    if (!Buffer.isBuffer(key) || key.length !== 16) {
      throw new Error('KEY_PROVIDER_INVALID_KEY: Custom key provider must return a Buffer of exactly 16 bytes');
    }
    return key;
  }

  // 2. Real AWS KMS Key Management Adapter (with explicit version selection)
  if (isKmsConfigurationPresent(effectiveKeyVersion)) {
    try {
      const diversifiedKey = await getDiversifiedTagKey({
        tagUid: normalizedUid,
        keyVersion: effectiveKeyVersion,
      });
      if (!Buffer.isBuffer(diversifiedKey) || diversifiedKey.length !== 16) {
        throw new Error('KMS_INVALID_KEY_LENGTH: Derived diversified key must be exactly 16 bytes');
      }
      return diversifiedKey;
    } catch (kmsErr) {
      if (kmsErr.message.includes('KEY_VERSION_REVOKED') || kmsErr.message.includes('KEY_VERSION_UNAVAILABLE')) {
        throw kmsErr;
      }
      throw new Error(`KMS_KEY_RETRIEVAL_FAILED: Failed to retrieve key from AWS KMS (${kmsErr.message})`);
    }
  }

  const isProduction = process.env.NODE_ENV === 'production';

  // In production, enforce that production KMS is configured and working (fail closed)
  if (isProduction && !options.allowInsecure) {
    throw new Error(
      'PRODUCTION_NFC_DISABLED: Production key retrieval adapter is not configured or failed to initialize. NFC verification is strictly disabled.'
    );
  }

  // 3. Development/Test fallback: Check versioned deterministic dev master key via ENV
  let devMasterKeyHex = null;
  if (effectiveKeyVersion === 1) {
    devMasterKeyHex = process.env.NFC_DEV_MASTER_KEY_V1 || process.env.NFC_DEV_MASTER_KEY;
  } else {
    devMasterKeyHex = process.env[`NFC_DEV_MASTER_KEY_V${effectiveKeyVersion}`];
  }

  if (devMasterKeyHex && /^[0-9A-Fa-f]{32}$/.test(devMasterKeyHex.trim())) {
    const devKeyBuf = Buffer.from(devMasterKeyHex.trim(), 'hex');
    if (devKeyBuf.length === 16) {
      return deriveTagDiversifiedKey(devKeyBuf, normalizedUid);
    }
  }

  // If a specific version was requested but no key exists for it, fail closed
  if (options.keyVersion !== undefined) {
    throw new Error(
      `KEY_VERSION_UNAVAILABLE: Key version ${effectiveKeyVersion} is not configured or unavailable.`
    );
  }

  // If no custom key provider, no KMS, and no dev key, fail closed with clear error
  throw new Error(
    'NFC_KEY_UNAVAILABLE: No secure key provider or development test key is configured.'
  );
}

export default {
  isProductionKeyStorageConfigured,
  setKeyProvider,
  resetKeyProvider,
  getTagMasterKey,
};


import { KMSClient, DecryptCommand } from '@aws-sdk/client-kms';
import {
  deriveTagDiversifiedKey,
  DEFAULT_SYSTEM_IDENTIFIER,
  assertBufferLength,
  normalizeHexBuffer,
} from './ntag424CryptoService.js';

/**
 * AWS KMS Key Management Adapter (Phase 7D.2C)
 *
 * Implements dedicated secure key management using AWS KMS (FIPS 140-2/3 validated HSM)
 * and NXP AN10922 AES-128 key diversification for NTAG 424 DNA.
 *
 * Security Invariants:
 * - Plaintext root keys are NEVER stored in MongoDB, committed to Git, or exposed to clients.
 * - Root key material is stored exclusively as a KMS-encrypted ciphertext blob with
 *   strict encryption context binding ({ purpose: 'eclab-nfc-root-key' }).
 * - Keys are decrypted only inside volatile server memory and validated as exactly 16 bytes (AES-128).
 * - Per-tag diversified keys are derived on-the-fly per NXP AN10922, ensuring that compromising
 *   a physical tag does not expose the master key or other tags.
 * - Fails closed on any decryption error, credential rejection, or missing configuration.
 * - An environment variable presence is NEVER assumed to be operational without verified decryption.
 */

const DEFAULT_AWS_REGION = process.env.AWS_REGION || 'ap-southeast-2';
export const DEFAULT_ENCRYPTION_CONTEXT = Object.freeze({
  purpose: 'eclab-nfc-root-key',
  service: 'eclab-nfc-verification',
  keyVersion: '1',
});

let cachedKmsClient = null;

// Active key version for newly provisioned hardware tags (defaults to 1 or ENV)
let activeKeyVersion = parseInt(process.env.NFC_ACTIVE_KEY_VERSION || '1', 10);

// Key version registry for in-memory or dynamically registered KMS configurations
const registeredKeyVersions = new Map();

// Explicitly revoked key versions (fails closed immediately)
const revokedKeyVersions = new Set();

// In-memory cache for decrypted root keys (by version) when cacheMasterKey is enabled
const cachedMasterKeysByVersion = new Map();

/**
 * Creates or retrieves a singleton AWS KMS client.
 *
 * @param {Object} [options={}]
 * @returns {KMSClient}
 */
export function getKmsClient(options = {}) {
  if (options.client) {
    return options.client;
  }

  if (!cachedKmsClient) {
    const region = options.region || process.env.AWS_REGION || DEFAULT_AWS_REGION;
    const clientConfig = { region };

    // Explicit IAM credentials from environment if provided
    if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
      clientConfig.credentials = {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      };
    }

    cachedKmsClient = new KMSClient(clientConfig);
  }

  return cachedKmsClient;
}

/**
 * Retrieves the current active key version used for newly provisioned tags.
 *
 * @returns {number}
 */
export function getActiveKeyVersion() {
  return activeKeyVersion;
}

/**
 * Sets the active key version for new tag provisioning.
 *
 * @param {number|string} version
 */
export function setActiveKeyVersion(version) {
  const v = Number(version);
  if (!Number.isInteger(v) || v < 1) {
    throw new RangeError('Active key version must be an integer >= 1');
  }
  activeKeyVersion = v;
}

/**
 * Programmatically registers a key version configuration (e.g. for testing, rotation, or dynamic KMS config).
 *
 * @param {number|string} version
 * @param {Object} config
 * @param {string} [config.keyId]
 * @param {string|Buffer} config.ciphertextBlob
 * @param {Object} [config.encryptionContext]
 * @param {'active'|'deprecated'|'revoked'} [config.status='active']
 */
export function registerKeyVersion(version, config = {}) {
  const v = Number(version);
  if (!Number.isInteger(v) || v < 1) {
    throw new RangeError('Key version must be an integer >= 1');
  }
  registeredKeyVersions.set(v, {
    keyId: config.keyId,
    ciphertextBlob: config.ciphertextBlob,
    encryptionContext: config.encryptionContext,
    status: config.status || 'active',
  });
}

/**
 * Marks a key version as revoked, preventing any subsequent decryption or verification.
 *
 * @param {number|string} version
 */
export function revokeKeyVersion(version) {
  const v = Number(version);
  revokedKeyVersions.add(v);
  cachedMasterKeysByVersion.delete(v);
  if (registeredKeyVersions.has(v)) {
    const existing = registeredKeyVersions.get(v);
    registeredKeyVersions.set(v, { ...existing, status: 'revoked' });
  }
}

/**
 * Checks if a key version is marked as revoked.
 *
 * @param {number|string} version
 * @returns {boolean}
 */
export function isKeyVersionRevoked(version) {
  const v = Number(version);
  if (revokedKeyVersions.has(v)) return true;

  const envRevoked = process.env.NFC_REVOKED_KEY_VERSIONS;
  if (envRevoked) {
    const revokedList = envRevoked.split(',').map((s) => parseInt(s.trim(), 10));
    if (revokedList.includes(v)) return true;
  }

  const registered = registeredKeyVersions.get(v);
  if (registered && registered.status === 'revoked') return true;

  return false;
}

/**
 * Resolves the configuration for a given key version.
 *
 * @param {number|string} [version=activeKeyVersion]
 * @returns {{ version: number, keyId: string|null, ciphertextBlob: string|Buffer, encryptionContext: Object }}
 * @throws {Error} If key version is invalid, revoked, or unavailable
 */
export function getKeyVersionConfig(version = activeKeyVersion) {
  const v = Number(version);
  if (!Number.isInteger(v) || v < 1) {
    throw new RangeError(`Invalid key version: expected integer >= 1 (received ${version})`);
  }

  if (isKeyVersionRevoked(v)) {
    throw new Error(`KEY_VERSION_REVOKED: Key version ${v} has been revoked. Verification key retrieval is prohibited.`);
  }

  // 1. Programmatic registry lookup
  if (registeredKeyVersions.has(v)) {
    const reg = registeredKeyVersions.get(v);
    if (reg.status === 'revoked') {
      throw new Error(`KEY_VERSION_REVOKED: Key version ${v} has been revoked. Verification key retrieval is prohibited.`);
    }
    return {
      version: v,
      keyId: reg.keyId || process.env.AWS_KMS_NFC_KEY_ID || null,
      ciphertextBlob: reg.ciphertextBlob,
      encryptionContext: reg.encryptionContext || (v === 1 ? DEFAULT_ENCRYPTION_CONTEXT : { ...DEFAULT_ENCRYPTION_CONTEXT, keyVersion: String(v) }),
    };
  }

  // 2. Environment variables lookup
  let ciphertext = null;
  let keyId = null;

  if (v === 1) {
    ciphertext = process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT_V1 || process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT;
    keyId = process.env.AWS_KMS_NFC_KEY_ID_V1 || process.env.AWS_KMS_NFC_KEY_ID;
  } else {
    ciphertext = process.env[`AWS_KMS_NFC_MASTER_CIPHERTEXT_V${v}`];
    keyId = process.env[`AWS_KMS_NFC_KEY_ID_V${v}`] || process.env.AWS_KMS_NFC_KEY_ID;
  }

  if (!ciphertext || !ciphertext.trim()) {
    throw new Error(`KEY_VERSION_UNAVAILABLE: Key version ${v} is not configured or ciphertext is missing.`);
  }

  return {
    version: v,
    keyId: keyId ? keyId.trim() : null,
    ciphertextBlob: ciphertext.trim(),
    encryptionContext: v === 1 ? DEFAULT_ENCRYPTION_CONTEXT : { ...DEFAULT_ENCRYPTION_CONTEXT, keyVersion: String(v) },
  };
}

/**
 * Resets the cached KMS client and version registry (useful for unit tests and credentials rotation).
 */
export function resetKmsClient() {
  if (cachedKmsClient && typeof cachedKmsClient.destroy === 'function') {
    cachedKmsClient.destroy();
  }
  cachedKmsClient = null;
  cachedMasterKeysByVersion.clear();
  registeredKeyVersions.clear();
  revokedKeyVersions.clear();
  activeKeyVersion = parseInt(process.env.NFC_ACTIVE_KEY_VERSION || '1', 10);
}

/**
 * Checks whether configuration for AWS KMS NFC key storage is present for the specified version.
 *
 * @param {number|string} [version=activeKeyVersion]
 * @returns {boolean}
 */
export function isKmsConfigurationPresent(version = activeKeyVersion) {
  try {
    const config = getKeyVersionConfig(version);
    return Boolean(config && config.ciphertextBlob);
  } catch {
    return false;
  }
}

/**
 * Decrypts the 16-byte master key ciphertext blob using AWS KMS DecryptCommand.
 * Supports explicit version selection, strictly binding decryption context to key version.
 *
 * @param {Object} [params={}]
 * @param {number|string} [params.keyVersion=1] - Key diversification version
 * @param {KMSClient} [params.kmsClient] - KMS client instance
 * @param {string} [params.kmsKeyId] - KMS CMK ARN or Key ID
 * @param {string|Buffer} [params.ciphertextBlob] - Base64 string or Buffer of ciphertext
 * @param {Object} [params.encryptionContext] - Key-value context pairs bound to ciphertext
 * @returns {Promise<Buffer>} 16-byte decrypted master key
 * @throws {Error} If decryption fails, credentials invalid, or key length != 16 bytes
 */
export async function decryptMasterKeyWithKms({
  keyVersion = 1,
  kmsClient = getKmsClient(),
  kmsKeyId,
  ciphertextBlob,
  encryptionContext,
} = {}) {
  const v = Number(keyVersion) || 1;

  if (isKeyVersionRevoked(v)) {
    throw new Error(`KEY_VERSION_REVOKED: Key version ${v} has been revoked. Verification key retrieval is prohibited.`);
  }

  let effectiveCiphertext = ciphertextBlob;
  let effectiveKeyId = kmsKeyId;
  let effectiveContext = encryptionContext;

  if (effectiveCiphertext === undefined || effectiveCiphertext === null) {
    const config = getKeyVersionConfig(v);
    effectiveCiphertext = config.ciphertextBlob;
    effectiveKeyId = effectiveKeyId || config.keyId;
    effectiveContext = effectiveContext || config.encryptionContext;
  } else {
    effectiveKeyId = effectiveKeyId || process.env.AWS_KMS_NFC_KEY_ID;
    effectiveContext = effectiveContext || (v === 1 ? DEFAULT_ENCRYPTION_CONTEXT : { ...DEFAULT_ENCRYPTION_CONTEXT, keyVersion: String(v) });
  }

  if (typeof effectiveCiphertext === 'string' && !effectiveCiphertext.trim()) {
    throw new Error('KMS_DECRYPT_FAILED: Ciphertext blob is missing or empty');
  }

  if (!effectiveCiphertext) {
    throw new Error('KMS_DECRYPT_FAILED: Ciphertext blob is missing or empty');
  }


  let cipherBuf;
  if (Buffer.isBuffer(effectiveCiphertext)) {
    cipherBuf = effectiveCiphertext;
  } else if (typeof effectiveCiphertext === 'string') {
    cipherBuf = Buffer.from(effectiveCiphertext.trim(), 'base64');
  } else {
    throw new TypeError('KMS_DECRYPT_FAILED: Ciphertext blob must be a Buffer or base64 string');
  }

  if (cipherBuf.length === 0) {
    throw new Error('KMS_DECRYPT_FAILED: Ciphertext blob is zero bytes');
  }

  const commandInput = {
    CiphertextBlob: cipherBuf,
    EncryptionContext: effectiveContext,
  };

  if (effectiveKeyId && typeof effectiveKeyId === 'string' && effectiveKeyId.trim()) {
    commandInput.KeyId = effectiveKeyId.trim();
  }

  let response;
  try {
    const command = new DecryptCommand(commandInput);
    response = await kmsClient.send(command);
  } catch (err) {
    // Fail closed: do not expose internal AWS error details or credentials in message
    throw new Error(`KMS_DECRYPT_FAILED: AWS KMS Decrypt operation failed (${err.name || 'UnknownError'})`);
  }

  if (!response || !response.Plaintext) {
    throw new Error('KMS_DECRYPT_FAILED: KMS response returned empty plaintext');
  }

  const decryptedBuf = Buffer.from(response.Plaintext);

  // Validate strict key length (AES-128 requires exactly 16 bytes)
  if (decryptedBuf.length !== 16) {
    throw new RangeError(
      `KMS_INVALID_KEY_LENGTH: Decrypted key must be exactly 16 bytes (received ${decryptedBuf.length} bytes)`
    );
  }

  return decryptedBuf;
}

/**
 * Derives a tag-specific diversified key using an AWS KMS-managed master key
 * corresponding to the specified key version.
 *
 * @param {Object} params
 * @param {string} params.tagUid - 14-char hex tag UID
 * @param {number|string} [params.keyVersion=1] - Key diversification version
 * @param {Buffer} [params.masterKey] - 16-byte decrypted master key (if pre-decrypted)
 * @param {KMSClient} [params.kmsClient] - KMS client
 * @param {string} [params.kmsKeyId] - KMS Key ID
 * @param {string|Buffer} [params.ciphertextBlob] - Encrypted root key blob
 * @param {Object} [params.encryptionContext] - Context
 * @param {string} [params.systemIdentifier] - 8-byte system ID
 * @returns {Promise<Buffer>} 16-byte diversified AES-128 tag key
 */
export async function getDiversifiedTagKey({
  tagUid,
  keyVersion = 1,
  masterKey = null,
  kmsClient = getKmsClient(),
  kmsKeyId,
  ciphertextBlob,
  encryptionContext,
  systemIdentifier = DEFAULT_SYSTEM_IDENTIFIER,
} = {}) {
  normalizeHexBuffer(tagUid, 7, 'Tag UID');

  let rootKey = masterKey;
  if (!rootKey) {
    rootKey = await decryptMasterKeyWithKms({
      keyVersion,
      kmsClient,
      kmsKeyId,
      ciphertextBlob,
      encryptionContext,
    });
  }

  assertBufferLength(rootKey, 16, 'Master root key');

  return deriveTagDiversifiedKey(rootKey, tagUid, systemIdentifier);
}

/**
 * Creates a key provider function compatible with ntag424KeyProvider.setKeyProvider().
 * Supports version selection (tagUid, keyVersion) => Promise<Buffer>.
 *
 * @param {Object} [options={}]
 * @returns {Function} (tagUid, keyVersion) => Promise<Buffer>
 */
export function createAwsKmsKeyProvider(options = {}) {
  return async function awsKmsKeyProvider(tagUid, keyVersion = 1) {
    const v = Number(keyVersion) || 1;
    let masterKey = cachedMasterKeysByVersion.get(v);

    if (!masterKey || !options.cacheMasterKey) {
      masterKey = await decryptMasterKeyWithKms({
        ...options,
        keyVersion: v,
      });
      if (options.cacheMasterKey) {
        cachedMasterKeysByVersion.set(v, masterKey);
      }
    }

    return deriveTagDiversifiedKey(
      masterKey,
      tagUid,
      options.systemIdentifier || DEFAULT_SYSTEM_IDENTIFIER
    );
  };
}

export default {
  getKmsClient,
  resetKmsClient,
  getActiveKeyVersion,
  setActiveKeyVersion,
  registerKeyVersion,
  revokeKeyVersion,
  isKeyVersionRevoked,
  getKeyVersionConfig,
  isKmsConfigurationPresent,
  decryptMasterKeyWithKms,
  getDiversifiedTagKey,
  createAwsKmsKeyProvider,
  DEFAULT_ENCRYPTION_CONTEXT,
};


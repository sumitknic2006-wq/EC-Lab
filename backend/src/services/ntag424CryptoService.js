import crypto from 'crypto';

/**
 * NTAG 424 DNA Cryptographic Service (Phase 7D.2B)
 *
 * Implements cryptographic primitives for NXP NTAG 424 DNA Secure Dynamic
 * Messaging (SDM) / Secure Unique NFC (SUN) authentication.
 *
 * Specification Reference:
 * NXP Application Note AN12196: "NTAG 424 DNA and NTAG 424 DNA TagTamper
 * features and hints", Rev. 2.0, 4 March 2025.
 *
 * Exact Supported SDM Configuration:
 * - Hardware: NXP NTAG 424 DNA (and TagTamper variant in standard SDM mode)
 * - Cryptographic standard: AES-128-CMAC per NIST SP 800-38B and NIST SP 800-108
 * - UID Mode: 7-byte Plaintext Mirrored UID (ASCII hexadecimal in URL, 14 hex chars)
 * - Counter Mode: 3-byte (24-bit) Mirrored SDMReadCtr (0 to 16,777,215, encoded LSB-first in SV)
 * - Session Vector Headers: SV1 ('C33C00010080' for ENC), SV2 ('3CC300010080' for MAC)
 * - MAC Truncation: 8-byte (16 hex chars) truncated MAC using alternating odd byte array indices
 *   (indices 1, 3, 5, 7, 9, 11, 13, 15, representing NXP notation S14 || S12 || S10 || S8 || S6 || S4 || S2 || S0)
 * - MAC Input: Dynamic ASCII NDEF URL bytes up to SDMMACOffset or empty buffer (presence proof)
 *
 * Unsupported Configurations (Safely Rejected):
 * - Encrypted UID mirroring (AES-128-CBC or LRP encrypted UID)
 * - TagTamper (TT) loop status wire-breakage cryptographic verification
 * - LRP (Leakage Resilient Primitive) cryptographic mode
 * - Non-AES ciphers (e.g. 2TDEA, 3TDEA, or proprietary ciphers)
 * - Non-7-byte UIDs (e.g., 4-byte or 10-byte UIDs)
 * - Counter values outside the 24-bit unsigned integer range (0 to 16,777,215)
 *
 * Security Invariants:
 * - Keys and derived session keys are NEVER logged, printed, or exported in API responses.
 * - All MAC comparisons use crypto.timingSafeEqual to prevent side-channel timing attacks.
 * - Strict length, hex encoding, and byte-boundary validations on all inputs.
 */

const CONSTANT_R128 = 0x87; // Polynomial constant for AES-128 block size (128 bits)

// Fixed session vector header constants from AN12196 Section 3.3 Table 1
export const SV1_HEADER = Buffer.from('C33C00010080', 'hex'); // For KSesSDMFileReadENC
export const SV2_HEADER = Buffer.from('3CC300010080', 'hex'); // For KSesSDMFileReadMAC

/**
 * Validates that an input is a valid Buffer of the exact expected byte length.
 *
 * @param {any} input
 * @param {number} expectedLength - Required byte length
 * @param {string} paramName - Name for descriptive error messages
 * @returns {Buffer}
 * @throws {TypeError|RangeError} If validation fails
 */
export function assertBufferLength(input, expectedLength, paramName = 'Input') {
  if (!Buffer.isBuffer(input)) {
    throw new TypeError(`${paramName} must be a Buffer`);
  }
  if (input.length !== expectedLength) {
    throw new RangeError(
      `${paramName} must be exactly ${expectedLength} bytes (received ${input.length} bytes)`
    );
  }
  return input;
}

/**
 * Converts a hex string or Buffer into a normalized Buffer of exact byte length.
 *
 * @param {string|Buffer} input - Hex string or Buffer
 * @param {number} expectedLength - Required byte length
 * @param {string} paramName - Name for error messages
 * @returns {Buffer}
 */
export function normalizeHexBuffer(input, expectedLength, paramName = 'Input') {
  if (Buffer.isBuffer(input)) {
    return assertBufferLength(input, expectedLength, paramName);
  }

  if (typeof input !== 'string') {
    throw new TypeError(`${paramName} must be a hexadecimal string or Buffer`);
  }

  const cleanHex = input.trim();
  if (cleanHex.length !== expectedLength * 2 || !/^[0-9a-fA-F]+$/.test(cleanHex)) {
    throw new RangeError(
      `${paramName} must be a valid ${expectedLength * 2}-character hexadecimal string`
    );
  }

  return Buffer.from(cleanHex, 'hex');
}

/**
 * Performs a 1-bit left shift on a 16-byte Buffer (NIST SP 800-38B).
 *
 * @param {Buffer} input - 16-byte buffer
 * @returns {{ out: Buffer, overflow: number }} Shifted buffer and MSB overflow bit
 */
function shiftLeft128(input) {
  const out = Buffer.alloc(16);
  let overflow = 0;

  for (let i = 15; i >= 0; i--) {
    out[i] = ((input[i] << 1) | overflow) & 0xff;
    overflow = (input[i] & 0x80) !== 0 ? 1 : 0;
  }

  return { out, overflow };
}

/**
 * Derives subkeys K1 and K2 for AES-128-CMAC according to NIST SP 800-38B.
 *
 * @param {Buffer} key - 16-byte AES-128 key
 * @returns {{ K1: Buffer, K2: Buffer }}
 */
export function generateCmacSubkeys(key) {
  assertBufferLength(key, 16, 'AES key');

  // Step 1: L = AES-128-ECB(key, 0^128)
  const zeroBlock = Buffer.alloc(16, 0);
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(false);
  const L = cipher.update(zeroBlock);

  // Step 2: If MSB(L) == 0 then K1 = L << 1 else K1 = (L << 1) ^ R128
  const { out: out1, overflow: ov1 } = shiftLeft128(L);
  if (ov1) {
    out1[15] ^= CONSTANT_R128;
  }
  const K1 = out1;

  // Step 3: If MSB(K1) == 0 then K2 = K1 << 1 else K2 = (K1 << 1) ^ R128
  const { out: out2, overflow: ov2 } = shiftLeft128(K1);
  if (ov2) {
    out2[15] ^= CONSTANT_R128;
  }
  const K2 = out2;

  return { K1, K2 };
}

/**
 * Computes standard AES-128-CMAC over an arbitrary message buffer (NIST SP 800-38B).
 *
 * @param {Buffer|string} key - 16-byte AES key
 * @param {Buffer|string} message - Message buffer or UTF-8 / hex string
 * @returns {Buffer} 16-byte CMAC output
 */
export function aes128Cmac(key, message = Buffer.alloc(0)) {
  const keyBuf = normalizeHexBuffer(key, 16, 'AES-128 key');
  const msgBuf = Buffer.isBuffer(message) ? message : Buffer.from(message, 'utf8');

  const { K1, K2 } = generateCmacSubkeys(keyBuf);

  const n = Math.ceil(msgBuf.length / 16) || 1;
  const isComplete = msgBuf.length > 0 && msgBuf.length % 16 === 0;

  let lastBlock = Buffer.alloc(16, 0);

  if (isComplete) {
    const start = (n - 1) * 16;
    for (let i = 0; i < 16; i++) {
      lastBlock[i] = msgBuf[start + i] ^ K1[i];
    }
  } else {
    const start = (n - 1) * 16;
    const rem = msgBuf.length - start;
    for (let i = 0; i < rem; i++) {
      lastBlock[i] = msgBuf[start + i];
    }
    lastBlock[rem] = 0x80; // Padding bit '1' followed by zeroes
    for (let i = 0; i < 16; i++) {
      lastBlock[i] ^= K2[i];
    }
  }

  let X = Buffer.alloc(16, 0);

  for (let i = 0; i < n - 1; i++) {
    const block = Buffer.alloc(16);
    for (let j = 0; j < 16; j++) {
      block[j] = X[j] ^ msgBuf[i * 16 + j];
    }
    const blockCipher = crypto.createCipheriv('aes-128-ecb', keyBuf, null);
    blockCipher.setAutoPadding(false);
    X = blockCipher.update(block);
  }

  const finalBlock = Buffer.alloc(16);
  for (let j = 0; j < 16; j++) {
    finalBlock[j] = X[j] ^ lastBlock[j];
  }

  const finalCipher = crypto.createCipheriv('aes-128-ecb', keyBuf, null);
  finalCipher.setAutoPadding(false);
  return finalCipher.update(finalBlock);
}

/**
 * Encodes a 24-bit integer counter into 3 bytes in little-endian (LSB-first) format
 * as specified by NXP AN12196 Section 3.3.
 *
 * @param {number} counter - Integer between 0 and 16,777,215 (2^24 - 1)
 * @returns {Buffer} 3-byte little-endian counter buffer
 */
export function encodeSdmReadCounter(counter) {
  if (
    typeof counter !== 'number' ||
    !Number.isInteger(counter) ||
    counter < 0 ||
    counter > 16777215
  ) {
    throw new RangeError(
      'SDM interaction counter must be an integer between 0 and 16,777,215 (24-bit)'
    );
  }

  return Buffer.from([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);
}

/**
 * Decodes a 3-byte little-endian counter buffer or 6-char hex string into an integer.
 *
 * @param {Buffer|string} input - 3-byte buffer or 6-char hex string (LSB first)
 * @returns {number} Decoded integer counter
 */
export function decodeSdmReadCounter(input) {
  const buf = normalizeHexBuffer(input, 3, 'SDM counter');
  return buf[0] | (buf[1] << 8) | (buf[2] << 16);
}

/**
 * Constructs the 16-byte Session Vector (SV1 or SV2) according to AN12196 Section 3.3.
 *
 * Layout:
 * [Header (6 bytes: C33C00010080 or 3CC300010080)]
 * || [UID (7 bytes)]
 * || [SDMReadCtr (3 bytes, LSB first)]
 * Total = 16 bytes.
 *
 * @param {'ENC'|'MAC'} type - 'ENC' for SV1 (encryption), 'MAC' for SV2 (authentication)
 * @param {string|Buffer} uid - 7-byte hardware UID (14 hex characters)
 * @param {number|Buffer} counter - Integer or 3-byte little-endian counter buffer
 * @returns {Buffer} 16-byte session vector
 */
export function buildSessionVector(type, uid, counter) {
  let header;
  const normalizedType = String(type || '').toUpperCase().trim();

  if (normalizedType === 'ENC' || normalizedType === 'SV1') {
    header = SV1_HEADER;
  } else if (normalizedType === 'MAC' || normalizedType === 'SV2') {
    header = SV2_HEADER;
  } else {
    throw new Error(
      `Unsupported session vector type '${type}'. Supported types: 'ENC' (SV1), 'MAC' (SV2)`
    );
  }

  const uidBuf = normalizeHexBuffer(uid, 7, 'Tag UID');

  let ctrBuf;
  if (typeof counter === 'number') {
    ctrBuf = encodeSdmReadCounter(counter);
  } else {
    ctrBuf = normalizeHexBuffer(counter, 3, 'SDM counter');
  }

  return Buffer.concat([header, uidBuf, ctrBuf], 16);
}

/**
 * Derives a session key from the master file key and session vector.
 * KSes = AES-128-CMAC(KSDMFileRead, SV)
 *
 * @param {string|Buffer} masterKey - 16-byte master file read key
 * @param {Buffer} sessionVector - 16-byte session vector (SV1 or SV2)
 * @returns {Buffer} 16-byte derived session key
 */
export function deriveSessionKey(masterKey, sessionVector) {
  const keyBuf = normalizeHexBuffer(masterKey, 16, 'Master file key');
  assertBufferLength(sessionVector, 16, 'Session vector');
  return aes128Cmac(keyBuf, sessionVector);
}

/**
 * Derives both SDM session keys (KSesSDMFileReadENC and KSesSDMFileReadMAC)
 * according to NXP AN12196 Section 3.3 Table 1.
 *
 * @param {string|Buffer} masterKey - 16-byte master file key (KSDMFileRead)
 * @param {string|Buffer} uid - 7-byte tag UID
 * @param {number|Buffer} counter - SDM read counter (number or 3-byte LSB buffer)
 * @returns {{ sv1: Buffer, sv2: Buffer, kSesEnc: Buffer, kSesMac: Buffer }}
 */
export function deriveSdmSessionKeys(masterKey, uid, counter) {
  const sv1 = buildSessionVector('ENC', uid, counter);
  const sv2 = buildSessionVector('MAC', uid, counter);

  const kSesEnc = deriveSessionKey(masterKey, sv1);
  const kSesMac = deriveSessionKey(masterKey, sv2);

  return {
    sv1,
    sv2,
    kSesEnc,
    kSesMac,
  };
}

/**
 * Truncates a 16-byte AES-CMAC to 8 bytes by extracting odd-indexed bytes
 * (bytes at index 1, 3, 5, 7, 9, 11, 13, 15) as required by NXP AN12196.
 *
 * @param {Buffer} fullCmac - 16-byte CMAC buffer
 * @returns {Buffer} 8-byte truncated MAC buffer
 */
export function truncateCmac(fullCmac) {
  assertBufferLength(fullCmac, 16, 'Full CMAC');
  const truncated = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) {
    truncated[i] = fullCmac[2 * i + 1];
  }
  return truncated;
}

/**
 * Computes the 8-byte SDMMAC using the derived KSesSDMFileReadMAC session key.
 *
 * @param {string|Buffer} kSesMac - 16-byte MAC session key
 * @param {Buffer|string} [macInput=Buffer.alloc(0)] - Optional MAC data payload
 * @returns {{ fullCmac: Buffer, truncatedMac: Buffer, truncatedMacHex: string }}
 */
export function calculateSdmMac(kSesMac, macInput = Buffer.alloc(0)) {
  const macKeyBuf = normalizeHexBuffer(kSesMac, 16, 'MAC session key');
  const inputBuf = Buffer.isBuffer(macInput) ? macInput : Buffer.from(macInput, 'utf8');

  const fullCmac = aes128Cmac(macKeyBuf, inputBuf);
  const truncatedMac = truncateCmac(fullCmac);

  return {
    fullCmac,
    truncatedMac,
    truncatedMacHex: truncatedMac.toString('hex').toUpperCase(),
  };
}

/**
 * Verifies an incoming NTAG 424 DNA SDMMAC using constant-time comparison.
 *
 * @param {Object} params
 * @param {string|Buffer} params.masterKey - 16-byte KSDMFileRead master key
 * @param {string|Buffer} params.uid - 7-byte tag UID
 * @param {number|Buffer} params.counter - SDM interaction counter
 * @param {string|Buffer} params.receivedMac - 8-byte received MAC (16 hex chars or 8-byte Buffer)
 * @param {Buffer|string} [params.macInput=Buffer.alloc(0)] - Optional dynamic data covered by MAC
 * @returns {{ isValid: boolean, expectedMacHex: string }}
 */
export function verifySdmMac({ masterKey, uid, counter, receivedMac, macInput = Buffer.alloc(0) }) {
  // Validate received MAC length (must be 8 bytes / 16 hex chars)
  let receivedMacBuf;
  try {
    receivedMacBuf = normalizeHexBuffer(receivedMac, 8, 'Received MAC');
  } catch {
    return {
      isValid: false,
      expectedMacHex: null,
      error: 'Invalid MAC format: expected 8 bytes (16 hexadecimal characters)',
    };
  }

  // Derive session keys using AN12196 Section 3.3
  const { kSesMac } = deriveSdmSessionKeys(masterKey, uid, counter);

  // Calculate expected truncated MAC
  const { truncatedMac, truncatedMacHex } = calculateSdmMac(kSesMac, macInput);

  // Constant-time comparison to prevent timing attacks
  const isValid = crypto.timingSafeEqual(receivedMacBuf, truncatedMac);

  return {
    isValid,
    expectedMacHex: truncatedMacHex,
  };
}

export const DEFAULT_SYSTEM_IDENTIFIER = Buffer.from('ECLABNFC', 'ascii'); // 8 bytes

/**
 * Derives a tag-specific 16-byte diversified AES-128 key per NXP Application Note AN10922
 * ("Symmetric key diversifications") Section 2.2.
 *
 * Diversification input layout (16 bytes):
 * [0x01 (1 byte)] || [UID (7 bytes)] || [System Identifier / Padding (8 bytes)]
 * Total = 16 bytes (one complete AES block).
 *
 * K_div = AES-128-CMAC(K_master, divInput)
 *
 * @param {string|Buffer} masterKey - 16-byte master root key
 * @param {string|Buffer} uid - 7-byte tag UID (14 hex chars or Buffer)
 * @param {string|Buffer} [systemIdentifier=DEFAULT_SYSTEM_IDENTIFIER] - 8-byte system identifier
 * @returns {Buffer} 16-byte derived per-tag diversified key
 */
export function deriveTagDiversifiedKey(masterKey, uid, systemIdentifier = DEFAULT_SYSTEM_IDENTIFIER) {
  const masterKeyBuf = normalizeHexBuffer(masterKey, 16, 'Master root key');
  const uidBuf = normalizeHexBuffer(uid, 7, 'Tag UID');

  let sysIdBuf;
  if (Buffer.isBuffer(systemIdentifier)) {
    sysIdBuf = assertBufferLength(systemIdentifier, 8, 'System identifier');
  } else if (typeof systemIdentifier === 'string') {
    if (systemIdentifier.length === 8) {
      sysIdBuf = Buffer.from(systemIdentifier, 'ascii');
    } else if (systemIdentifier.length === 16 && /^[0-9a-fA-F]+$/.test(systemIdentifier)) {
      sysIdBuf = Buffer.from(systemIdentifier, 'hex');
    } else {
      throw new RangeError(
        'System identifier must be an 8-byte ASCII string, 16-char hex string, or 8-byte Buffer'
      );
    }
  } else {
    throw new TypeError('System identifier must be an 8-byte Buffer or string');
  }

  const divInput = Buffer.concat([Buffer.from([0x01]), uidBuf, sysIdBuf], 16);
  return aes128Cmac(masterKeyBuf, divInput);
}

/**
 * Computes AES-128 key diversification according to official NXP Application Note
 * AN10922 ("Symmetric key diversifications"), Section 2.2 ("AES-128 key diversification").
 *
 * Allows arbitrary diversification input M (1 to 31 bytes) per AN10922 specification.
 * CMAC Input = divConstant (0x01) || M (1 to 31 bytes).
 *
 * Official NXP AN10922 Published Test Vector:
 * - Master Key: 00112233445566778899AABBCCDDEEFF
 * - Diversification Input M: 04782E21801D803042F54E585020416275 (17 bytes)
 *   (UID: 04782E21801D80, AID: 3042F5, System ID: 4E585020416275 / "NXP Abu")
 * - Constant: 0x01 (1 byte)
 * - Diversified Key Output: A8DD63A3B89D54B37CA802473FDA9175 (16 bytes)
 *
 * @param {string|Buffer} masterKey - 16-byte master root key
 * @param {string|Buffer} diversificationInput - 1 to 31 byte diversification input buffer or hex string
 * @param {number} [divConstant=0x01] - 1-byte diversification constant (0x01 for AES-128)
 * @returns {Buffer} 16-byte diversified AES-128 key
 */
export function diversifyKeyAn10922(masterKey, diversificationInput, divConstant = 0x01) {
  const masterKeyBuf = normalizeHexBuffer(masterKey, 16, 'Master root key');

  let inputBuf;
  if (Buffer.isBuffer(diversificationInput)) {
    inputBuf = diversificationInput;
  } else if (typeof diversificationInput === 'string') {
    inputBuf = Buffer.from(diversificationInput.trim(), 'hex');
  } else {
    throw new TypeError('Diversification input must be a Buffer or hexadecimal string');
  }

  if (inputBuf.length < 1 || inputBuf.length > 31) {
    throw new RangeError(
      `AN10922 diversification input must be between 1 and 31 bytes (received ${inputBuf.length} bytes)`
    );
  }

  const constantBuf = Buffer.from([divConstant & 0xff]);
  const cmacInput = Buffer.concat([constantBuf, inputBuf]);
  return aes128Cmac(masterKeyBuf, cmacInput);
}

export default {
  SV1_HEADER,
  SV2_HEADER,
  DEFAULT_SYSTEM_IDENTIFIER,
  assertBufferLength,
  normalizeHexBuffer,
  generateCmacSubkeys,
  aes128Cmac,
  encodeSdmReadCounter,
  decodeSdmReadCounter,
  buildSessionVector,
  deriveSessionKey,
  deriveSdmSessionKeys,
  truncateCmac,
  calculateSdmMac,
  verifySdmMac,
  deriveTagDiversifiedKey,
  diversifyKeyAn10922,
};


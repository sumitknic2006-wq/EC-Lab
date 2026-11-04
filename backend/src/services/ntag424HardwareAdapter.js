import crypto from 'crypto';

/**
 * NXP NTAG 424 DNA Trusted Hardware Verification Adapter Architecture (Phase 7D.2D — Step 2.1.2)
 *
 * Provides the trusted server-side hardware verification boundary for physical NFC tag
 * programming and genuine readback verification.
 *
 * Security Invariants:
 * 1. Physical programming and readback evidence must originate directly from a
 *    server-connected hardware reader via this trusted adapter.
 * 2. Client-submitted UIDs, booleans (`readbackVerified: true`), or arbitrary request
 *    parameters are NEVER trusted as proof of physical hardware programming.
 * 3. A plain SHA-256 hash of client data is NOT hardware attestation and CANNOT
 *    authorize tag activation.
 * 4. Production environments can ONLY load the trusted, built-in server-side PC/SC adapter.
 *    No runtime registration, admin API request, or mock adapter is permitted in production.
 * 5. Hardware availability requires both a connected physical reader and an active
 *    smart-card session; loading a module or driver alone does NOT report availability.
 * 6. Fails closed: if the reader, card, or readback verification is unavailable or fails,
 *    tags remain strictly inactive in PENDING_PROGRAMMING / UNVERIFIED.
 */

/**
 * Built-in Production PC/SC Hardware Reader Adapter.
 *
 * Interfaces directly with server-connected CCID/PC/SC NFC smart-card readers (e.g. ACR122U).
 * In production, this is the SOLE hardware adapter permitted to execute or verify tag programming.
 */
export class BuiltinPcscHardwareAdapter {
  constructor() {
    this.adapterType = 'BUILTIN_PCSC';
    // Internal hardware probe states
    this._driverLoaded = false;
    this._connectedReader = null;
    this._cardPresent = false;
  }

  /**
   * Diagnostic probe of the server smart-card subsystem.
   *
   * Accurately distinguishes driver loading, reader attachment, and card presence.
   *
   * @returns {{ driverLoaded: boolean, readerConnected: boolean, readerName: string|null, cardPresent: boolean, isAvailable: boolean, reason: string }}
   */
  getHardwareStatus() {
    // Both driver initialization, connected USB reader, and active card presence
    // are required for genuine hardware availability.
    const isAvailable = Boolean(this._driverLoaded && this._connectedReader && this._cardPresent);

    let reason = 'READY';
    if (!this._driverLoaded) {
      reason = 'DRIVER_NOT_LOADED';
    } else if (!this._connectedReader) {
      reason = 'NO_PHYSICAL_READER_ATTACHED';
    } else if (!this._cardPresent) {
      reason = 'NO_CARD_IN_READER_FIELD';
    }

    return {
      driverLoaded: this._driverLoaded,
      readerConnected: Boolean(this._connectedReader),
      readerName: this._connectedReader,
      cardPresent: this._cardPresent,
      isAvailable,
      reason,
    };
  }

  /**
   * Checks whether the physical hardware reader is connected and available.
   *
   * @returns {boolean} True ONLY if driver is loaded, physical reader is connected, and card is detected
   */
  isAvailable() {
    return this.getHardwareStatus().isAvailable;
  }

  /**
   * Updates driver and reader connection state (internal hardware probe interface).
   *
   * @param {Object} state
   * @param {boolean} [state.driverLoaded]
   * @param {string|null} [state.connectedReader]
   * @param {boolean} [state.cardPresent]
   */
  _setProbeState({ driverLoaded, connectedReader, cardPresent }) {
    if (driverLoaded !== undefined) this._driverLoaded = Boolean(driverLoaded);
    if (connectedReader !== undefined) this._connectedReader = connectedReader ? String(connectedReader).trim() : null;
    if (cardPresent !== undefined) this._cardPresent = Boolean(cardPresent);
  }

  /**
   * Executes physical programming and readback via the attached smart-card reader.
   *
   * Security Invariants (Phase 7D.2D — Step 2.1.4):
   * 1. Reader attachment and card presence in the RF field alone CANNOT prove that
   *    NTAG 424 DNA security configuration or keys were programmed.
   * 2. Simulated or hardcoded `VERIFIED_SUCCESS` responses are strictly prohibited.
   * 3. Until genuine ISO/IEC 7816-4 APDU commands (AuthenticateEV2First 0x71, ChangeKey 0xC4,
   *    ChangeFileSettings 0x5F, and dynamic SDMMAC readback) are implemented and executed
   *    against physical silicon, this operation strictly fails closed with HTTP 501.
   * 4. Never returns `verifiedByAdapter: true`, `readbackVerified: true`, or
   *    `readbackStatus: 'VERIFIED_SUCCESS'` based on driver/reader/card detection or audit digests.
   *
   * @param {Object} params
   * @param {string} params.expectedTagUid - Registered tag UID
   * @param {number} params.keyVersion - Key version to program
   * @throws {Error} HARDWARE_ADAPTER_UNAVAILABLE (503) if reader/card not ready, or
   *                 PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED (501)
   */
  async executePhysicalVerification({ expectedTagUid, keyVersion }) {
    const status = this.getHardwareStatus();
    if (!status.isAvailable) {
      const error = new Error(
        `HARDWARE_ADAPTER_UNAVAILABLE: Physical NFC reader unavailable (${status.reason}). Physical tag programming cannot be verified.`
      );
      error.statusCode = 503;
      error.hardwareStatus = status;
      throw error;
    }

    // Fail closed: Hardware probe confirmed driver, reader, and card presence,
    // but actual APDU transceiver routines (AuthenticateEV2First 0x71, ChangeKey 0xC4,
    // ChangeFileSettings 0x5F, and physical SDMMAC readback) are not yet implemented.
    // False success responses are strictly forbidden.
    const error = new Error(
      'PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED: Built-in PC/SC adapter detected reader and card presence, but APDU programming and readback verification are not yet implemented. Physical programming cannot be confirmed and tag activation remains strictly blocked.'
    );
    error.statusCode = 501;
    error.hardwareStatus = status;
    throw error;
  }
}

// Singleton built-in production adapter instance
export const builtinPcscAdapter = new BuiltinPcscHardwareAdapter();

// Test-only mock adapter (strictly restricted to non-production environments)
let testMockAdapter = null;

/**
 * Returns the currently active trusted hardware adapter.
 *
 * In production (`NODE_ENV === 'production'`), this ALWAYS returns builtinPcscAdapter.
 * In non-production test environments, returns testMockAdapter if registered, or builtinPcscAdapter.
 *
 * @returns {BuiltinPcscHardwareAdapter|Object}
 */
export function getActiveHardwareAdapter() {
  if (process.env.NODE_ENV === 'production') {
    return builtinPcscAdapter;
  }
  return testMockAdapter || builtinPcscAdapter;
}

/**
 * Checks whether an authentic server-side physical NFC hardware reader is connected and ready.
 *
 * Evaluates the active hardware adapter probe.
 *
 * @returns {boolean} True ONLY when reader is connected and ready
 */
export function isHardwareReaderAvailable() {
  const adapter = getActiveHardwareAdapter();
  if (typeof adapter.isAvailable === 'function') {
    return adapter.isAvailable();
  }
  return false;
}

/**
 * Returns the detailed hardware diagnostic status from the active adapter.
 *
 * @returns {Object}
 */
export function getHardwareStatus() {
  const adapter = getActiveHardwareAdapter();
  if (typeof adapter.getHardwareStatus === 'function') {
    return adapter.getHardwareStatus();
  }
  return {
    driverLoaded: false,
    readerConnected: false,
    readerName: null,
    cardPresent: false,
    isAvailable: false,
    reason: 'NO_ADAPTER_PROBE',
  };
}

/**
 * Registers a mock or custom hardware adapter function for automated testing.
 *
 * Strictly prohibited in production environments.
 *
 * @param {Function|null} adapterFn - Async or sync function (tagUid, keyVersion, evidenceInput, options)
 * @throws {Error} If called in production
 */
export function setTestHardwareAdapter(adapterFn) {
  if (process.env.NODE_ENV === 'production') {
    const error = new Error(
      'FORBIDDEN_IN_PRODUCTION: Custom hardware verification adapters cannot be registered in production'
    );
    error.statusCode = 403;
    throw error;
  }

  if (adapterFn !== null && typeof adapterFn !== 'function') {
    throw new TypeError('Test hardware adapter must be a function or null');
  }

  testMockAdapter = adapterFn;
}

/**
 * Backward compatibility alias for test adapter registration.
 */
export const setCustomHardwareAdapter = setTestHardwareAdapter;

/**
 * Resets the test hardware adapter to default behavior.
 */
export function resetTestHardwareAdapter() {
  testMockAdapter = null;
}

/**
 * Backward compatibility alias for resetting test adapter.
 */
export const resetCustomHardwareAdapter = resetTestHardwareAdapter;

/**
 * Validates that an evidence input does not contain secret keys or excessively large payloads.
 *
 * @param {Object} evidenceInput
 * @throws {Error} If evidence input contains secret material or violates boundaries
 */
function sanitizeEvidenceInput(evidenceInput) {
  if (!evidenceInput || typeof evidenceInput !== 'object') {
    const error = new Error('INVALID_PROGRAMMING_EVIDENCE: Programming evidence object is required');
    error.statusCode = 400;
    throw error;
  }

  // Check payload size
  const serialized = JSON.stringify(evidenceInput);
  if (serialized.length > 4096) {
    const error = new Error(
      'INVALID_PROGRAMMING_EVIDENCE: Programming evidence payload exceeds maximum allowed size of 4KB'
    );
    error.statusCode = 400;
    throw error;
  }

  // Strict forbidden fields check: NEVER accept or store secret key material
  const forbiddenFields = [
    'masterKey',
    'key',
    'diversifiedKey',
    'secret',
    'privateKey',
    'plainKey',
    'rootKey',
    'kSesAuthEnc',
    'kSesAuthMac',
  ];

  for (const field of forbiddenFields) {
    if (Object.prototype.hasOwnProperty.call(evidenceInput, field)) {
      const error = new Error(
        `SECURITY_VIOLATION: Programming evidence must not contain key material ('${field}')`
      );
      error.statusCode = 400;
      throw error;
    }
  }
}

/**
 * Verifies physical programming evidence through the trusted server-side hardware boundary.
 *
 * Critical Requirements (Phase 7D.2D — Step 2.1.2):
 * 1. Client-submitted UIDs or `readbackVerified: true` are NEVER accepted as proof of programming.
 * 2. In production, ONLY the built-in PC/SC adapter is loaded; fails closed if physical reader is not attached.
 * 3. A plain SHA-256 hash of client data is NOT hardware attestation and cannot authorize activation.
 * 4. In test environments, mock evidence is permitted ONLY via explicit test harness options or registered test adapters.
 *
 * @param {Object} params
 * @param {string} params.tagUid - 14-character hexadecimal tag UID
 * @param {number} params.keyVersion - Provisioned key diversification version
 * @param {Object} params.evidenceInput - Evidence parameters passed from programming ceremony
 * @param {Object} [params.options={}] - Options (e.g. allowTestMock)
 * @returns {Promise<{ success: boolean, verifiedEvidence: Object }>}
 */
export async function verifyPhysicalProgrammingEvidence({
  tagUid,
  keyVersion,
  evidenceInput,
  options = {},
}) {
  const isProduction = process.env.NODE_ENV === 'production';

  // 1. Sanitize payload and enforce zero secret keys
  sanitizeEvidenceInput(evidenceInput);

  // 2. Normalize and validate Tag UID format
  if (!tagUid || typeof tagUid !== 'string' || !/^[0-9A-Fa-f]{14}$/.test(tagUid.trim())) {
    const error = new Error('INVALID_TAG_UID: 14-character hexadecimal tag UID is required');
    error.statusCode = 400;
    throw error;
  }
  const normalizedUid = tagUid.trim().toUpperCase();

  // 3. In production: Only built-in PC/SC adapter is loaded; mocks strictly forbidden
  if (isProduction) {
    if (options.allowTestMock || testMockAdapter) {
      const error = new Error(
        'FORBIDDEN_IN_PRODUCTION: Mock hardware verification is prohibited in production'
      );
      error.statusCode = 403;
      throw error;
    }

    const hardwareStatus = builtinPcscAdapter.getHardwareStatus();
    if (!hardwareStatus.isAvailable) {
      const error = new Error(
        `HARDWARE_ADAPTER_UNAVAILABLE: Physical NFC hardware reader is not connected (${hardwareStatus.reason}). Tag programming verification is strictly disabled in production until certified hardware is attached.`
      );
      error.statusCode = 503;
      error.hardwareStatus = hardwareStatus;
      throw error;
    }

    // When real physical hardware is attached in production, execute direct verification
    const verifiedHardwareResult = await builtinPcscAdapter.executePhysicalVerification({
      expectedTagUid: normalizedUid,
      keyVersion,
    });

    return {
      success: true,
      verifiedEvidence: verifiedHardwareResult,
    };
  }

  // 4. Test Adapter Registration Path (Non-production ONLY)
  if (testMockAdapter) {
    let result;
    try {
      result = await testMockAdapter(normalizedUid, keyVersion, evidenceInput, options);
    } catch (adapterErr) {
      const error = new Error(
        `HARDWARE_VERIFICATION_FAILED: Custom hardware adapter threw: ${adapterErr.message}`
      );
      error.statusCode = adapterErr.statusCode || 500;
      throw error;
    }

    if (!result || result.readbackVerified !== true) {
      const error = new Error(
        'HARDWARE_VERIFICATION_FAILED: Custom hardware adapter did not confirm readback verification'
      );
      error.statusCode = 400;
      throw error;
    }

    return {
      success: true,
      verifiedEvidence: {
        verifiedByAdapter: true,
        adapterType: result.adapterType || 'CUSTOM_TEST_ADAPTER',
        readerName: String(result.readerId || result.readerName || 'TEST_READER').slice(0, 64),
        hardwareUid: normalizedUid,
        readbackStatus: 'VERIFIED_SUCCESS',
        readbackVerified: true,
        ceremonyId: String(result.ceremonyId || crypto.randomUUID()).slice(0, 64),
        ceremonyTimestamp: result.ceremonyTimestamp ? new Date(result.ceremonyTimestamp) : new Date(),
        auditDigest: String(
          result.attestationHash ||
          result.auditDigest ||
          crypto.createHash('sha256').update(`${normalizedUid}:${keyVersion}`).digest('hex')
        ).slice(0, 128),
      },
    };
  }

  // 5. Automated test-harness path (non-production with explicit allowTestMock flag)
  if (options.allowTestMock && !isProduction) {
    const readerId =
      typeof evidenceInput.readerId === 'string' && evidenceInput.readerId.trim()
        ? evidenceInput.readerId.trim().slice(0, 64)
        : null;

    if (!readerId) {
      const error = new Error(
        'INVALID_PROGRAMMING_EVIDENCE: Hardware reader ID (readerId) is required'
      );
      error.statusCode = 400;
      throw error;
    }

    const ceremonyDate = new Date(evidenceInput.ceremonyTimestamp);
    if (isNaN(ceremonyDate.getTime())) {
      const error = new Error(
        'INVALID_PROGRAMMING_EVIDENCE: Valid ceremony timestamp is required'
      );
      error.statusCode = 400;
      throw error;
    }

    // If test explicitly indicated readback failed, fail closed
    if (evidenceInput.readbackVerified === false) {
      const error = new Error(
        'PROGRAMMING_VERIFICATION_FAILED: Physical tag readback verification failed'
      );
      error.statusCode = 400;
      throw error;
    }

    // Verify chip UID if provided in evidence matches the tag
    if (evidenceInput.chipUidVerified) {
      const normalizedEvidenceUid = String(evidenceInput.chipUidVerified).trim().toUpperCase();
      if (normalizedEvidenceUid !== normalizedUid) {
        const error = new Error(
          `TAG_UID_MISMATCH: Chip UID in evidence '${normalizedEvidenceUid}' does not match registered tag UID '${normalizedUid}'`
        );
        error.statusCode = 400;
        throw error;
      }
    }

    const ceremonyId =
      typeof evidenceInput.ceremonyId === 'string' && evidenceInput.ceremonyId.trim()
        ? evidenceInput.ceremonyId.trim().slice(0, 64)
        : `CEREMONY-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

    // Internal audit digest of the test ceremony transcript (NOT hardware attestation proof)
    const transcript = `${readerId}:${ceremonyId}:${normalizedUid}:${keyVersion}:${ceremonyDate.toISOString()}`;
    const auditDigest = crypto.createHash('sha256').update(transcript).digest('hex');

    return {
      success: true,
      verifiedEvidence: {
        verifiedByAdapter: true,
        adapterType: 'TEST_MOCK_ADAPTER',
        readerName: readerId,
        hardwareUid: normalizedUid,
        readbackStatus: 'VERIFIED_SUCCESS',
        readbackVerified: true,
        ceremonyId,
        ceremonyTimestamp: ceremonyDate,
        auditDigest,
      },
    };
  }

  // 6. Default Fallback (Fail Closed)
  // When no real hardware is attached and no test mock adapter is explicitly configured, fail closed!
  const error = new Error(
    'HARDWARE_ADAPTER_UNAVAILABLE: Physical NFC hardware reader is not connected. Client-submitted claims cannot prove physical programming.'
  );
  error.statusCode = 503;
  throw error;
}

export default {
  BuiltinPcscHardwareAdapter,
  builtinPcscAdapter,
  getActiveHardwareAdapter,
  isHardwareReaderAvailable,
  getHardwareStatus,
  setTestHardwareAdapter,
  resetTestHardwareAdapter,
  setCustomHardwareAdapter,
  resetCustomHardwareAdapter,
  verifyPhysicalProgrammingEvidence,
};

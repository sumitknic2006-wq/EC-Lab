import mongoose from 'mongoose';
import crypto from 'crypto';
import HardwareTag from '../models/HardwareTag.js';
import Project from '../models/Project.js';
import { getTagMasterKey } from './ntag424KeyProvider.js';
import { getActiveKeyVersion, isKeyVersionRevoked } from './awsKmsKeyAdapter.js';
import {
  isHardwareReaderAvailable,
  getHardwareStatus,
  verifyPhysicalProgrammingEvidence,
} from './ntag424HardwareAdapter.js';

/**
 * Controlled Hardware Tag Provisioning & Lifecycle Service (Phase 7D.2D)
 *
 * Provides internal administrative provisioning, validation, and lifecycle management
 * for NTAG 424 DNA hardware authentication tags.
 *
 * Safe Tag Lifecycle:
 *   REGISTERED -> PENDING_PROGRAMMING -> PROGRAMMING_VERIFICATION_PENDING -> ACTIVE -> REVOKED
 *
 * Security Invariants:
 * - Only authorized administrators (role === 'admin') can initiate provisioning,
 *   confirm physical programming, activate, or revoke hardware tags.
 * - Students and unauthorized accounts are strictly rejected.
 * - Hardware tags can ONLY be bound to approved academic projects (status === 'approved').
 * - Successful server-side key derivation does NOT mark the physical tag as programmed or active.
 * - Physical programming confirmation requires explicit evidence and readback verification.
 * - Activation is protected: only unrevoked tags in PROGRAMMING_VERIFICATION_PENDING bound to
 *   approved projects can be activated.
 * - Fails closed: unverified, inactive, or revoked tags cannot pass public cryptographic verification.
 * - Plaintext keys are NEVER stored in MongoDB, returned in DTOs, or logged.
 * - Hardware tags can be revoked by administrators at any lifecycle stage with mandatory justification.
 */

export const TAG_LIFECYCLE_STATUS = Object.freeze({
  REGISTERED: 'REGISTERED',
  PENDING_PROGRAMMING: 'PENDING_PROGRAMMING',
  PROGRAMMING_VERIFICATION_PENDING: 'PROGRAMMING_VERIFICATION_PENDING',
  ACTIVE: 'ACTIVE',
  REVOKED: 'REVOKED',
});

/**
 * Validates that an actor has administrative authority to provision or manage hardware tags.
 *
 * @param {Object} user - User document or session user object
 * @throws {Error} If user is unauthorized, inactive, or not an administrator
 */
export function assertAdminAuthorization(user) {
  if (!user || user.isActive === false) {
    const error = new Error('PROVISIONING_UNAUTHORIZED: Authentication required');
    error.statusCode = 401;
    throw error;
  }

  if (user.role !== 'admin') {
    const error = new Error(
      'PROVISIONING_FORBIDDEN: Only institutional laboratory administrators can manage hardware tags'
    );
    error.statusCode = 403;
    throw error;
  }
}

/**
 * Registers an NTAG 424 DNA hardware tag in the REGISTERED state before key preparation.
 *
 * @param {Object} params
 * @param {Object} params.adminUser - Authenticated administrator
 * @param {string|mongoose.Types.ObjectId} params.projectId - Target approved project ObjectId
 * @param {string} params.tagUid - 14-character hexadecimal hardware UID (7 bytes)
 * @param {string} [params.tagIdentifier] - Optional custom internal tag identifier
 * @param {string} [params.tagType='NTAG_424_DNA'] - Hardware chip generation
 * @returns {Promise<{ success: boolean, tag: Object }>}
 */
export async function registerHardwareTag({
  adminUser,
  projectId,
  tagUid,
  tagIdentifier,
  tagType = 'NTAG_424_DNA',
}) {
  assertAdminAuthorization(adminUser);

  if (!projectId || !mongoose.isValidObjectId(projectId)) {
    const error = new Error('INVALID_PROJECT_ID: Valid project ObjectId is required');
    error.statusCode = 400;
    throw error;
  }

  if (!tagUid || typeof tagUid !== 'string' || !/^[0-9A-Fa-f]{14}$/.test(tagUid.trim())) {
    const error = new Error(
      'INVALID_TAG_UID: Tag UID must be a valid 14-character (7-byte) hexadecimal string'
    );
    error.statusCode = 400;
    throw error;
  }
  const normalizedUid = tagUid.trim().toUpperCase();

  const project = await Project.findById(projectId).lean();
  if (!project) {
    const error = new Error('PROJECT_NOT_FOUND: The specified academic project does not exist');
    error.statusCode = 404;
    throw error;
  }

  if (project.status !== 'approved') {
    const error = new Error(
      `PROJECT_NOT_APPROVED: Hardware tags can only be bound to approved projects. Current status is '${project.status}'`
    );
    error.statusCode = 400;
    throw error;
  }

  const existingByUid = await HardwareTag.findOne({ tagUid: normalizedUid }).lean();
  if (existingByUid) {
    const error = new Error(
      `TAG_ALREADY_REGISTERED: A hardware tag with UID '${normalizedUid}' is already registered`
    );
    error.statusCode = 409;
    throw error;
  }

  let cleanIdentifier = tagIdentifier ? tagIdentifier.trim().toUpperCase() : null;
  if (!cleanIdentifier) {
    const year = new Date().getFullYear();
    const randomHex = crypto.randomBytes(4).toString('hex').toUpperCase();
    cleanIdentifier = `ECLAB-TAG-${year}-${randomHex}`;
  } else {
    if (!/^[A-Z0-9_-]{5,64}$/.test(cleanIdentifier)) {
      const error = new Error(
        'INVALID_TAG_IDENTIFIER: Tag identifier must be between 5 and 64 alphanumeric characters, hyphens, or underscores'
      );
      error.statusCode = 400;
      throw error;
    }
    const existingByIdentifier = await HardwareTag.findOne({ tagIdentifier: cleanIdentifier }).lean();
    if (existingByIdentifier) {
      const error = new Error(
        `IDENTIFIER_ALREADY_EXISTS: Tag identifier '${cleanIdentifier}' is already registered`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  const createdTag = await HardwareTag.create({
    tagIdentifier: cleanIdentifier,
    project: project._id,
    tagUid: normalizedUid,
    tagType: tagType || 'NTAG_424_DNA',
    keyDiversificationVersion: getActiveKeyVersion() || 1,
    lastCounter: 0,
    totalTaps: 0,
    status: TAG_LIFECYCLE_STATUS.REGISTERED,
    isActive: false,
    provisionedAt: null,
    programmedAt: null,
    activatedAt: null,
    createdBy: adminUser._id,
  });

  return {
    success: true,
    tag: {
      id: String(createdTag._id),
      tagIdentifier: createdTag.tagIdentifier,
      tagUid: createdTag.tagUid,
      tagType: createdTag.tagType,
      project: String(createdTag.project),
      status: createdTag.status,
      isActive: createdTag.isActive,
      keyDiversificationVersion: createdTag.keyDiversificationVersion,
      lastCounter: createdTag.lastCounter,
      totalTaps: createdTag.totalTaps,
      provisionedAt: createdTag.provisionedAt,
      createdAt: createdTag.createdAt,
    },
  };
}

/**
 * Initiates server-side provisioning and key derivation readiness for an NTAG 424 DNA tag.
 *
 * IMPORTANT (Phase 7D.2D):
 * Successful server-side key derivation prepares the cryptographic parameters but does NOT
 * mark the physical tag as programmed or active. The tag remains in PENDING_PROGRAMMING with
 * isActive: false until explicit physical programming and verification take place.
 *
 * @param {Object} params
 * @param {Object} params.adminUser - Authenticated administrator performing the action
 * @param {string|mongoose.Types.ObjectId} params.projectId - Target project ObjectId
 * @param {string} params.tagUid - 14-character hexadecimal hardware UID (7 bytes)
 * @param {string} [params.tagIdentifier] - Optional custom internal tag identifier
 * @param {string} [params.tagType='NTAG_424_DNA'] - Tag hardware variant
 * @param {number} [params.keyVersion] - Root key version for this tag (defaults to active version)
 * @param {Object} [params.options={}] - Optional key-provider derivation options
 * @returns {Promise<{ success: boolean, tag: Object }>}
 */
export async function provisionHardwareTag({
  adminUser,
  projectId,
  tagUid,
  tagIdentifier,
  tagType = 'NTAG_424_DNA',
  keyVersion,
  options = {},
}) {
  // 1. Authorize: Only administrators can provision
  assertAdminAuthorization(adminUser);

  // 2. Validate Project ID format
  if (!projectId || !mongoose.isValidObjectId(projectId)) {
    const error = new Error('INVALID_PROJECT_ID: Valid project ObjectId is required');
    error.statusCode = 400;
    throw error;
  }

  // 3. Validate Tag UID format (14 hex chars = 7 bytes)
  if (!tagUid || typeof tagUid !== 'string' || !/^[0-9A-Fa-f]{14}$/.test(tagUid.trim())) {
    const error = new Error(
      'INVALID_TAG_UID: Tag UID must be a valid 14-character (7-byte) hexadecimal string'
    );
    error.statusCode = 400;
    throw error;
  }
  const normalizedUid = tagUid.trim().toUpperCase();

  // 4. Validate and resolve key version (Fail Closed on invalid or revoked version)
  const effectiveKeyVersion = keyVersion !== undefined ? Number(keyVersion) : getActiveKeyVersion();
  if (!Number.isInteger(effectiveKeyVersion) || effectiveKeyVersion < 1) {
    const error = new Error(
      `INVALID_KEY_VERSION: Key diversification version must be an integer >= 1 (received ${keyVersion})`
    );
    error.statusCode = 400;
    throw error;
  }

  if (isKeyVersionRevoked(effectiveKeyVersion)) {
    const error = new Error(
      `KEY_VERSION_REVOKED: Cannot provision tag with revoked key version ${effectiveKeyVersion}`
    );
    error.statusCode = 400;
    throw error;
  }

  // 5. Verify Project exists and is in APPROVED status
  const project = await Project.findById(projectId).lean();
  if (!project) {
    const error = new Error('PROJECT_NOT_FOUND: The specified academic project does not exist');
    error.statusCode = 404;
    throw error;
  }

  if (project.status !== 'approved') {
    const error = new Error(
      `PROJECT_NOT_APPROVED: Hardware tags can only be bound to approved projects. Current status is '${project.status}'`
    );
    error.statusCode = 400;
    throw error;
  }

  // 6. Check for duplicate UID or duplicate tag identifier
  const existingByUid = await HardwareTag.findOne({ tagUid: normalizedUid }).lean();
  if (existingByUid) {
    const error = new Error(
      `TAG_ALREADY_REGISTERED: A hardware tag with UID '${normalizedUid}' is already registered`
    );
    error.statusCode = 409;
    throw error;
  }

  // Generate internal identifier if not provided
  let cleanIdentifier = tagIdentifier ? tagIdentifier.trim().toUpperCase() : null;
  if (!cleanIdentifier) {
    const year = new Date().getFullYear();
    const randomHex = crypto.randomBytes(4).toString('hex').toUpperCase();
    cleanIdentifier = `ECLAB-TAG-${year}-${randomHex}`;
  } else {
    if (!/^[A-Z0-9_-]{5,64}$/.test(cleanIdentifier)) {
      const error = new Error(
        'INVALID_TAG_IDENTIFIER: Tag identifier must be between 5 and 64 alphanumeric characters, hyphens, or underscores'
      );
      error.statusCode = 400;
      throw error;
    }
    const existingByIdentifier = await HardwareTag.findOne({ tagIdentifier: cleanIdentifier }).lean();
    if (existingByIdentifier) {
      const error = new Error(
        `IDENTIFIER_ALREADY_EXISTS: Tag identifier '${cleanIdentifier}' is already registered`
      );
      error.statusCode = 409;
      throw error;
    }
  }

  // 7. Test key retrieval/derivation before saving document (Fail Closed)
  // Ensure that the key provider can successfully provide/derive the key for this UID under effectiveKeyVersion.
  try {
    const derivedKey = await getTagMasterKey(normalizedUid, {
      ...options,
      keyVersion: effectiveKeyVersion,
      skipRevocationCheck: true, // Tag is new, not yet in DB
    });
    if (!Buffer.isBuffer(derivedKey) || derivedKey.length !== 16) {
      throw new Error('Key provider returned an invalid key format');
    }
  } catch (keyErr) {
    const error = new Error(
      `KEY_PROVISIONING_FAILED: Key provider failed to provide or derive key for tag UID: ${keyErr.message}`
    );
    error.statusCode = keyErr.statusCode || 500;
    throw error;
  }

  // 8. Create HardwareTag document in MongoDB
  // Safe default (Phase 7D.2D):
  // Tag is created in PENDING_PROGRAMMING with isActive: false and provisionedAt: null.
  // Physical programming is confirmed via a separate operation.
  const createdTag = await HardwareTag.create({
    tagIdentifier: cleanIdentifier,
    project: project._id,
    tagUid: normalizedUid,
    tagType: tagType || 'NTAG_424_DNA',
    keyDiversificationVersion: effectiveKeyVersion,
    lastCounter: 0,
    totalTaps: 0,
    status: TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING,
    isActive: false,
    serverPreparedAt: new Date(),
    provisionedAt: null,
    programmedAt: null,
    activatedAt: null,
    createdBy: adminUser._id,
  });

  return {
    success: true,
    tag: {
      id: String(createdTag._id),
      tagIdentifier: createdTag.tagIdentifier,
      tagUid: createdTag.tagUid,
      tagType: createdTag.tagType,
      project: String(createdTag.project),
      keyDiversificationVersion: createdTag.keyDiversificationVersion,
      status: createdTag.status,
      isActive: createdTag.isActive,
      lastCounter: createdTag.lastCounter,
      totalTaps: createdTag.totalTaps,
      serverPreparedAt: createdTag.serverPreparedAt,
      provisionedAt: createdTag.provisionedAt,
      createdAt: createdTag.createdAt,
    },
  };
}

/**
 * Confirms physical programming of an NTAG 424 DNA hardware tag with verification evidence.
 *
 * IMPORTANT (Phase 7D.2D):
 * - This operation is separate and MUST NOT be called automatically during server-side provisioning.
 * - Requires explicit programming evidence and readback verification from the hardware reader.
 * - Leaves the tag in PROGRAMMING_VERIFICATION_PENDING with isActive: false until explicit activation.
 * - Fails closed if programming evidence is missing, invalid, or indicates readback verification failed.
 *
 * @param {Object} params
 * @param {Object} params.adminUser - Authenticated administrator
 * @param {string|mongoose.Types.ObjectId} params.tagIdOrUid - HardwareTag _id or 14-char tagUid
 * @param {Object} params.programmingEvidence - Evidence from physical programming ceremony
 * @param {string} params.programmingEvidence.readerId - Identifier of the programming hardware reader
 * @param {Date|string|number} params.programmingEvidence.ceremonyTimestamp - Timestamp of physical programming
 * @param {boolean} params.programmingEvidence.readbackVerified - Boolean indicating hardware readback succeeded
 * @param {string} [params.programmingEvidence.authProof] - Optional cryptographic proof from hardware reader
 * @param {*} [params.programmingEvidence.rawEvidence] - Optional vendor hardware metadata
 * @returns {Promise<{ success: boolean, tag: Object }>}
 */
export async function confirmPhysicalProgramming({
  adminUser,
  tagIdOrUid,
  programmingEvidence,
  options = {},
}) {
  // 1. Authorize: Only administrators can confirm programming
  assertAdminAuthorization(adminUser);

  // 2. Resolve tag filter
  if (!tagIdOrUid) {
    const error = new Error('TAG_IDENTIFIER_REQUIRED: Hardware tag ID or UID is required');
    error.statusCode = 400;
    throw error;
  }

  const isUid = typeof tagIdOrUid === 'string' && /^[0-9A-Fa-f]{14}$/.test(tagIdOrUid.trim());
  const filter = isUid
    ? { tagUid: tagIdOrUid.trim().toUpperCase() }
    : { _id: tagIdOrUid };

  const existingTag = await HardwareTag.findOne(filter);
  if (!existingTag) {
    const error = new Error('TAG_NOT_FOUND: The specified hardware tag does not exist');
    error.statusCode = 404;
    throw error;
  }

  // 3. Revocation check (Fail closed)
  if (existingTag.status === TAG_LIFECYCLE_STATUS.REVOKED || existingTag.revokedAt != null) {
    const error = new Error('TAG_ALREADY_REVOKED: Cannot program or confirm a revoked hardware tag');
    error.statusCode = 400;
    throw error;
  }

  // 4. State checks: Only REGISTERED or PENDING_PROGRAMMING tags can record programming
  if (existingTag.status === TAG_LIFECYCLE_STATUS.ACTIVE) {
    const error = new Error('TAG_ALREADY_ACTIVE: Hardware tag is already active');
    error.statusCode = 400;
    throw error;
  }

  if (existingTag.status === TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING) {
    const error = new Error(
      'PROGRAMMING_ALREADY_SUBMITTED: Programming evidence has already been submitted for this tag'
    );
    error.statusCode = 400;
    throw error;
  }

  if (
    existingTag.status !== TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING &&
    existingTag.status !== TAG_LIFECYCLE_STATUS.REGISTERED
  ) {
    const error = new Error(
      `INVALID_LIFECYCLE_STATE: Cannot confirm programming from status '${existingTag.status}'`
    );
    error.statusCode = 400;
    throw error;
  }

  // 5. Verify associated project is still approved
  const project = await Project.findById(existingTag.project).lean();
  if (!project || project.status !== 'approved') {
    const error = new Error('PROJECT_NOT_APPROVED: Associated project is missing or no longer approved');
    error.statusCode = 400;
    throw error;
  }

  // 6. Verify evidence through the trusted server-side hardware boundary (Phase 7D.2D — Step 2.1.1)
  // Client-submitted booleans (readbackVerified: true) are NOT trusted.
  const verificationResult = await verifyPhysicalProgrammingEvidence({
    tagUid: existingTag.tagUid,
    keyVersion: existingTag.keyDiversificationVersion,
    evidenceInput: programmingEvidence,
    options,
  });

  const verifiedEvidence = verificationResult.verifiedEvidence;

  // 7. Atomic transition to PROGRAMMING_VERIFICATION_PENDING (remains isActive: false)
  const now = new Date();
  const updatedTag = await HardwareTag.findOneAndUpdate(
    {
      _id: existingTag._id,
      status: { $in: [TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING, TAG_LIFECYCLE_STATUS.REGISTERED] },
      revokedAt: null,
    },
    {
      $set: {
        status: TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
        isActive: false, // Inactive until explicit post-verification activation
        programmedAt: now,
        provisionedAt: now, // Physical provisioning confirmed
        programmedBy: adminUser._id,
        programmingEvidence: {
          verifiedByAdapter: verifiedEvidence.verifiedByAdapter === true,
          adapterType: verifiedEvidence.adapterType,
          readerName: verifiedEvidence.readerName,
          readerId: verifiedEvidence.readerName,
          hardwareUid: verifiedEvidence.hardwareUid,
          chipUidVerified: verifiedEvidence.hardwareUid,
          readbackStatus: verifiedEvidence.readbackStatus,
          readbackVerified:
            verifiedEvidence.readbackVerified === true &&
            verifiedEvidence.readbackStatus === 'VERIFIED_SUCCESS',
          ceremonyId: verifiedEvidence.ceremonyId,
          ceremonyTimestamp: verifiedEvidence.ceremonyTimestamp,
          auditDigest: verifiedEvidence.auditDigest,
          attestationHash: verifiedEvidence.auditDigest,
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!updatedTag) {
    const error = new Error(
      'CONCURRENT_PROGRAMMING_CONFLICT: Failed to record programming evidence due to state conflict'
    );
    error.statusCode = 409;
    throw error;
  }

  return {
    success: true,
    tag: {
      id: String(updatedTag._id),
      tagIdentifier: updatedTag.tagIdentifier,
      tagUid: updatedTag.tagUid,
      tagType: updatedTag.tagType,
      project: String(updatedTag.project),
      status: updatedTag.status,
      isActive: updatedTag.isActive,
      keyDiversificationVersion: updatedTag.keyDiversificationVersion,
      programmedAt: updatedTag.programmedAt,
      provisionedAt: updatedTag.provisionedAt,
      programmingEvidence: {
        verifiedByAdapter: updatedTag.programmingEvidence.verifiedByAdapter,
        adapterType: updatedTag.programmingEvidence.adapterType,
        readerName: updatedTag.programmingEvidence.readerName,
        readerId: updatedTag.programmingEvidence.readerId,
        hardwareUid: updatedTag.programmingEvidence.hardwareUid,
        chipUidVerified: updatedTag.programmingEvidence.chipUidVerified,
        readbackStatus: updatedTag.programmingEvidence.readbackStatus,
        readbackVerified: updatedTag.programmingEvidence.readbackVerified,
        ceremonyId: updatedTag.programmingEvidence.ceremonyId,
        ceremonyTimestamp: updatedTag.programmingEvidence.ceremonyTimestamp,
        auditDigest: updatedTag.programmingEvidence.auditDigest,
        attestationHash: updatedTag.programmingEvidence.attestationHash,
      },
    },
  };
}

/**
 * Activates an NTAG 424 DNA hardware tag post-successful physical programming verification.
 *
 * Security Invariants:
 * - Only administrators can activate tags.
 * - Only tags in PROGRAMMING_VERIFICATION_PENDING status with verified hardware attestation can be activated.
 * - Fails closed if the tag is revoked, unverified, or associated project is unapproved.
 * - In production, activation strictly fails closed if test mock evidence was recorded.
 * - Uses atomic Compare-and-Set to prevent concurrent/duplicate activations.
 *
 * @param {Object} params
 * @param {Object} params.adminUser - Authenticated administrator
 * @param {string|mongoose.Types.ObjectId} params.tagIdOrUid - HardwareTag _id or 14-char tagUid
 * @returns {Promise<{ success: boolean, tag: Object }>}
 */
export async function activateHardwareTag({ adminUser, tagIdOrUid }) {
  // 1. Authorize: Only administrators can activate
  assertAdminAuthorization(adminUser);

  if (!tagIdOrUid) {
    const error = new Error('TAG_IDENTIFIER_REQUIRED: Hardware tag ID or UID is required');
    error.statusCode = 400;
    throw error;
  }

  const isUid = typeof tagIdOrUid === 'string' && /^[0-9A-Fa-f]{14}$/.test(tagIdOrUid.trim());
  const filter = isUid
    ? { tagUid: tagIdOrUid.trim().toUpperCase() }
    : { _id: tagIdOrUid };

  const existingTag = await HardwareTag.findOne(filter);
  if (!existingTag) {
    const error = new Error('TAG_NOT_FOUND: The specified hardware tag does not exist');
    error.statusCode = 404;
    throw error;
  }

  // 2. Revocation check (Fail closed)
  if (existingTag.status === TAG_LIFECYCLE_STATUS.REVOKED || existingTag.revokedAt != null) {
    const error = new Error('TAG_ALREADY_REVOKED: Cannot activate a revoked hardware tag');
    error.statusCode = 400;
    throw error;
  }

  // 3. Status checks
  if (existingTag.status === TAG_LIFECYCLE_STATUS.ACTIVE && existingTag.isActive) {
    const error = new Error('TAG_ALREADY_ACTIVE: Hardware tag is already active');
    error.statusCode = 400;
    throw error;
  }

  if (existingTag.status !== TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING) {
    const error = new Error(
      `TAG_NOT_VERIFIED: Cannot activate hardware tag in status '${existingTag.status}'. Tag must have verified programming evidence.`
    );
    error.statusCode = 400;
    throw error;
  }

  // 4. Verify physical programming evidence exists, is verified by adapter, and UID matches
  const evidence = existingTag.programmingEvidence;
  if (
    !evidence ||
    evidence.verifiedByAdapter !== true ||
    evidence.readbackStatus !== 'VERIFIED_SUCCESS' ||
    evidence.readbackVerified !== true ||
    !evidence.hardwareUid ||
    evidence.hardwareUid !== existingTag.tagUid
  ) {
    const error = new Error(
      'TAG_EVIDENCE_UNVERIFIED: Cannot activate tag without confirmed physical readback verification'
    );
    error.statusCode = 400;
    throw error;
  }

  // In production, mock verification is strictly prohibited; ONLY BUILTIN_PCSC is valid
  if (process.env.NODE_ENV === 'production') {
    if (evidence.adapterType !== 'BUILTIN_PCSC') {
      const error = new Error(
        'PRODUCTION_ACTIVATION_PROHIBITED: Tags verified using test mock adapters cannot be activated in production'
      );
      error.statusCode = 403;
      throw error;
    }
  }

  // 5. Verify associated project is approved
  const project = await Project.findById(existingTag.project).lean();
  if (!project || project.status !== 'approved') {
    const error = new Error('PROJECT_NOT_APPROVED: Associated academic project is not approved');
    error.statusCode = 400;
    throw error;
  }

  // 6. Verify key diversification version is valid and not revoked
  if (isKeyVersionRevoked(existingTag.keyDiversificationVersion)) {
    const error = new Error(
      `KEY_VERSION_REVOKED: Cannot activate tag bound to revoked key version ${existingTag.keyDiversificationVersion}`
    );
    error.statusCode = 400;
    throw error;
  }

  // 7. Atomic Compare-and-Set activation
  const now = new Date();
  const activatedTag = await HardwareTag.findOneAndUpdate(
    {
      _id: existingTag._id,
      status: TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
      isActive: false,
      revokedAt: null,
    },
    {
      $set: {
        status: TAG_LIFECYCLE_STATUS.ACTIVE,
        isActive: true,
        activatedAt: now,
        activatedBy: adminUser._id,
      },
    },
    { returnDocument: 'after' }
  );

  if (!activatedTag) {
    const error = new Error(
      'CONCURRENT_ACTIVATION_CONFLICT: Tag activation failed due to state conflict or concurrent activation'
    );
    error.statusCode = 409;
    throw error;
  }

  return {
    success: true,
    tag: {
      id: String(activatedTag._id),
      tagIdentifier: activatedTag.tagIdentifier,
      tagUid: activatedTag.tagUid,
      tagType: activatedTag.tagType,
      project: String(activatedTag.project),
      status: activatedTag.status,
      isActive: activatedTag.isActive,
      keyDiversificationVersion: activatedTag.keyDiversificationVersion,
      activatedAt: activatedTag.activatedAt,
      lastCounter: activatedTag.lastCounter,
      totalTaps: activatedTag.totalTaps,
    },
  };
}

/**
 * Revokes an existing hardware tag with mandatory administrative justification.
 *
 * Operates across any lifecycle status (REGISTERED, PENDING_PROGRAMMING,
 * PROGRAMMING_VERIFICATION_PENDING, ACTIVE).
 *
 * @param {Object} params
 * @param {Object} params.adminUser - Authenticated administrator
 * @param {string|mongoose.Types.ObjectId} params.tagIdOrUid - HardwareTag _id or 14-char tagUid
 * @param {string} params.reason - Justification for revocation (required)
 * @returns {Promise<{ success: boolean, tag: Object }>}
 */
export async function revokeHardwareTag({ adminUser, tagIdOrUid, reason }) {
  assertAdminAuthorization(adminUser);

  if (!reason || typeof reason !== 'string' || !reason.trim()) {
    const error = new Error('REVOCATION_REASON_REQUIRED: A valid revocation reason must be provided');
    error.statusCode = 400;
    throw error;
  }

  if (reason.trim().length > 500) {
    const error = new Error('REVOCATION_REASON_TOO_LONG: Reason cannot exceed 500 characters');
    error.statusCode = 400;
    throw error;
  }

  const isUid = typeof tagIdOrUid === 'string' && /^[0-9A-Fa-f]{14}$/.test(tagIdOrUid.trim());
  const filter = isUid
    ? { tagUid: tagIdOrUid.trim().toUpperCase() }
    : { _id: tagIdOrUid };

  const existingTag = await HardwareTag.findOne(filter);
  if (!existingTag) {
    const error = new Error('TAG_NOT_FOUND: The specified hardware tag does not exist');
    error.statusCode = 404;
    throw error;
  }

  if (existingTag.status === TAG_LIFECYCLE_STATUS.REVOKED || existingTag.revokedAt != null) {
    const error = new Error('TAG_ALREADY_REVOKED: This hardware tag has already been revoked');
    error.statusCode = 400;
    throw error;
  }

  const now = new Date();
  const revokedTag = await HardwareTag.findOneAndUpdate(
    {
      _id: existingTag._id,
      status: { $ne: TAG_LIFECYCLE_STATUS.REVOKED },
      revokedAt: null,
    },
    {
      $set: {
        status: TAG_LIFECYCLE_STATUS.REVOKED,
        isActive: false,
        revokedAt: now,
        revokedBy: adminUser._id,
        revocationReason: reason.trim(),
      },
    },
    { returnDocument: 'after' }
  );

  if (!revokedTag) {
    const error = new Error('TAG_ALREADY_REVOKED: Tag was already revoked by a concurrent request');
    error.statusCode = 400;
    throw error;
  }

  return {
    success: true,
    tag: {
      id: String(revokedTag._id),
      tagIdentifier: revokedTag.tagIdentifier,
      tagUid: revokedTag.tagUid,
      status: revokedTag.status,
      isActive: revokedTag.isActive,
      revokedAt: revokedTag.revokedAt,
      revocationReason: revokedTag.revocationReason,
    },
  };
}

export { isHardwareReaderAvailable, getHardwareStatus };

export default {
  TAG_LIFECYCLE_STATUS,
  assertAdminAuthorization,
  isHardwareReaderAvailable,
  getHardwareStatus,
  registerHardwareTag,
  provisionHardwareTag,
  confirmPhysicalProgramming,
  activateHardwareTag,
  revokeHardwareTag,
};

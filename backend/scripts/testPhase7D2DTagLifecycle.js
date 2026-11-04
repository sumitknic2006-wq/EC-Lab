import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import crypto from 'crypto';

import HardwareTag from '../src/models/HardwareTag.js';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';
import {
  TAG_LIFECYCLE_STATUS,
  assertAdminAuthorization,
  isHardwareReaderAvailable,
  registerHardwareTag,
  provisionHardwareTag,
  confirmPhysicalProgramming,
  activateHardwareTag,
  revokeHardwareTag,
} from '../src/services/tagProvisioningService.js';
import {
  BuiltinPcscHardwareAdapter,
  builtinPcscAdapter,
  getActiveHardwareAdapter,
  getHardwareStatus,
  verifyPhysicalProgrammingEvidence,
  setTestHardwareAdapter,
  resetTestHardwareAdapter,
  setCustomHardwareAdapter,
  resetCustomHardwareAdapter,
} from '../src/services/ntag424HardwareAdapter.js';
import {
  getTagMasterKey,
  setKeyProvider,
  resetKeyProvider,
} from '../src/services/ntag424KeyProvider.js';
import { atomicUpdateTagCounter } from '../src/services/hardwareTagService.js';
import { deriveTagDiversifiedKey } from '../src/services/ntag424CryptoService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

let totalTests = 0;
let passedTests = 0;

function assert(condition, message) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(message);
  }
  passedTests++;
  console.log(`✅ PASS: ${message}`);
}

async function runPhase7D2DTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7D.2D: Tag Lifecycle & Hardware-Independent Provisioning');
  console.log('================================================================\n');

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error('MONGODB_URI not defined in environment');
  if (mongoose.connection.readyState === 0) await mongoose.connect(mongoUri);

  const suffix = Date.now().toString(36);
  const testUids = {
    registeredOnly: '04F1A2B3C4D5E1',
    pendingOnly: '04F2A2B3C4D5E2',
    fullLifecycle: '04F3A2B3C4D5E3',
    concurrent: '04F4A2B3C4D5E4',
    revocationTest: '04F5A2B3C4D5E5',
    customAdapter: '04F6A2B3C4D5E6',
    prodTest: '04F7A2B3C4D5E7',
    plainHashTag: '04F8A2B3C4D5E8',
    failedReadbackTag: '04F9A2B3C4D5E9',
    uidOnlyTag: '04FAA2B3C4D5EA',
  };

  // Pre-cleanup in case of previous aborts
  await HardwareTag.deleteMany({ tagUid: { $in: Object.values(testUids) } });

  // Setup test users
  const adminUser = await User.create({
    name: `Admin 7D2D ${suffix}`,
    email: `admin_7d2d_${suffix}@institution.edu`,
    passwordHash: 'dummyhash123',
    role: 'admin',
    department: 'ECE',
    isActive: true,
  });

  const facultyUser = await User.create({
    name: `Faculty 7D2D ${suffix}`,
    email: `faculty_7d2d_${suffix}@institution.edu`,
    passwordHash: 'dummyhash123',
    role: 'faculty',
    department: 'ECE',
    isActive: true,
  });

  const studentUser = await User.create({
    name: `Student 7D2D ${suffix}`,
    email: `student_7d2d_${suffix}@institution.edu`,
    passwordHash: 'dummyhash123',
    role: 'student',
    department: 'ECE',
    isActive: true,
  });

  const inactiveAdmin = await User.create({
    name: `Inactive Admin 7D2D ${suffix}`,
    email: `inactive_admin_${suffix}@institution.edu`,
    passwordHash: 'dummyhash123',
    role: 'admin',
    department: 'ECE',
    isActive: false,
  });

  // Setup test projects
  const approvedProject = await Project.create({
    title: `Approved 7D2D Project ${suffix}`,
    slug: `approved-7d2d-project-${suffix}`,
    academicYear: '2025-2026',
    semester: 7,
    department: 'ECE',
    laboratory: 'Advanced Embedded Systems Laboratory',
    summary: 'Approved project summary.',
    abstract: 'Approved project abstract.',
    category: 'Embedded Systems',
    qrCodeIdentifier: `ECLAB-APP7D2D-${suffix.toUpperCase()}`,
    status: 'approved',
    submittedBy: studentUser._id,
  });

  const draftProject = await Project.create({
    title: `Draft 7D2D Project ${suffix}`,
    slug: `draft-7d2d-project-${suffix}`,
    academicYear: '2025-2026',
    semester: 7,
    department: 'ECE',
    laboratory: 'Advanced Embedded Systems Laboratory',
    summary: 'Draft project summary.',
    abstract: 'Draft project abstract.',
    category: 'Embedded Systems',
    qrCodeIdentifier: `ECLAB-DFT7D2D-${suffix.toUpperCase()}`,
    status: 'draft',
    submittedBy: studentUser._id,
  });

  // Setup mock key provider for deterministic derivation in non-KMS mode
  const testRootKey = Buffer.from('445566778899AABBCCDDEEFF00112233', 'hex');
  setKeyProvider((uid) => deriveTagDiversifiedKey(testRootKey, uid));

  try {
    // ============================================================================
    // SUITE 1: Safe Provisioning Baseline — Inactive by Default
    // ============================================================================
    console.log('\n--- 1. Safe Provisioning Baseline & Inactive Defaults ---');

    // 1.1 Tag registration starts in REGISTERED with isActive: false
    const regResult = await registerHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUids.registeredOnly,
    });

    assert(regResult.success === true, 'Admin successfully registered new tag');
    assert(regResult.tag.status === TAG_LIFECYCLE_STATUS.REGISTERED, 'Registered tag status is REGISTERED');
    assert(regResult.tag.isActive === false, 'Safe default: registered tag.isActive is strictly FALSE');
    assert(regResult.tag.provisionedAt === null, 'Safe default: registered tag.provisionedAt is strictly NULL');

    // 1.2 Server-side provisioning sets PENDING_PROGRAMMING and isActive: false
    const provResult = await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUids.pendingOnly,
      keyVersion: 1,
    });

    assert(provResult.success === true, 'Admin successfully performed server-side provisioning');
    assert(provResult.tag.status === TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING, 'Provisioned tag status is PENDING_PROGRAMMING');
    assert(provResult.tag.isActive === false, 'CRITICAL: Provisioned tag is NOT marked active');
    assert(provResult.tag.provisionedAt === null, 'CRITICAL: Provisioned tag is NOT marked physically provisioned');
    assert(provResult.tag.serverPreparedAt != null, 'serverPreparedAt timestamp is recorded');

    // 1.3 Verify zero secrets in MongoDB
    const dbPending = await HardwareTag.findById(provResult.tag.id).lean();
    assert(dbPending.masterKey == null, 'No masterKey stored in MongoDB');
    assert(dbPending.key == null, 'No key field exists in MongoDB');
    assert(dbPending.diversifiedKey == null, 'No diversifiedKey stored in MongoDB');
    assert(dbPending.status === TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING, 'Persisted status is PENDING_PROGRAMMING');
    assert(dbPending.isActive === false, 'Persisted isActive is strictly false');

    // 1.4 Pending tag cannot retrieve verification keys (Fails Closed)
    let keyRetrBlocked = false;
    try {
      await getTagMasterKey(testUids.pendingOnly);
    } catch (err) {
      keyRetrBlocked = true;
      assert(err.message.includes('TAG_NOT_ACTIVE'), 'Key retrieval error explicitly reports TAG_NOT_ACTIVE');
    }
    assert(keyRetrBlocked, 'Key retrieval strictly blocked for PENDING_PROGRAMMING tag');

    // 1.5 Pending tag cannot accept atomic counter verification (Fails Closed)
    const counterAttempt = await atomicUpdateTagCounter(testUids.pendingOnly, 1);
    assert(counterAttempt.success === false, 'Atomic counter update rejected for pending tag');
    assert(counterAttempt.reason === 'TAG_INACTIVE_OR_REVOKED', 'Atomic update reports TAG_INACTIVE_OR_REVOKED');

    // ============================================================================
    // SUITE 2: RBAC & Administrative Authorization Enforcement
    // ============================================================================
    console.log('\n--- 2. RBAC & Administrative Authorization Enforcement ---');

    // Unauthenticated caller
    let unauthThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: null,
        projectId: approvedProject._id,
        tagUid: testUids.fullLifecycle,
      });
    } catch (err) {
      unauthThrew = true;
      assert(err.statusCode === 401, 'Unauthenticated provisioning rejected with 401');
    }
    assert(unauthThrew, 'Unauthenticated actor blocked');

    // Inactive admin
    let inactiveAdminThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: inactiveAdmin,
        projectId: approvedProject._id,
        tagUid: testUids.fullLifecycle,
      });
    } catch (err) {
      inactiveAdminThrew = true;
      assert(err.statusCode === 401, 'Inactive admin rejected with 401');
    }
    assert(inactiveAdminThrew, 'Inactive admin strictly rejected');

    // Student actor rejected on all lifecycle operations
    let studentProvThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: studentUser,
        projectId: approvedProject._id,
        tagUid: testUids.fullLifecycle,
      });
    } catch (err) {
      studentProvThrew = true;
      assert(err.statusCode === 403, 'Student provisioning rejected with 403');
    }
    assert(studentProvThrew, 'Student provisioning blocked');

    let studentConfirmThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser: studentUser,
        tagIdOrUid: testUids.pendingOnly,
        programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: new Date(), readbackVerified: true },
        options: { allowTestMock: true },
      });
    } catch (err) {
      studentConfirmThrew = true;
      assert(err.statusCode === 403, 'Student confirmation rejected with 403');
    }
    assert(studentConfirmThrew, 'Student programming confirmation blocked');

    let studentActivateThrew = false;
    try {
      await activateHardwareTag({
        adminUser: studentUser,
        tagIdOrUid: testUids.pendingOnly,
      });
    } catch (err) {
      studentActivateThrew = true;
      assert(err.statusCode === 403, 'Student activation rejected with 403');
    }
    assert(studentActivateThrew, 'Student activation blocked');

    let studentRevokeThrew = false;
    try {
      await revokeHardwareTag({
        adminUser: studentUser,
        tagIdOrUid: testUids.pendingOnly,
        reason: 'Unauthorized test attempt',
      });
    } catch (err) {
      studentRevokeThrew = true;
      assert(err.statusCode === 403, 'Student revocation rejected with 403');
    }
    assert(studentRevokeThrew, 'Student revocation blocked');

    // Faculty actor rejected on all operations
    let facultyProvThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: facultyUser,
        projectId: approvedProject._id,
        tagUid: testUids.fullLifecycle,
      });
    } catch (err) {
      facultyProvThrew = true;
      assert(err.statusCode === 403, 'Faculty provisioning rejected with 403');
    }
    assert(facultyProvThrew, 'Faculty provisioning blocked');

    // ============================================================================
    // SUITE 3: Trusted Hardware Verification Boundary & Evidence Hardening (Step 2.1.1)
    // ============================================================================
    console.log('\n--- 3. Trusted Hardware Verification Boundary & Evidence Hardening ---');

    // 3.1 Provision tag for full lifecycle test
    const fullTagProv = await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUids.fullLifecycle,
      keyVersion: 1,
    });
    assert(fullTagProv.tag.status === TAG_LIFECYCLE_STATUS.PENDING_PROGRAMMING, 'Tag ready in PENDING_PROGRAMMING');

    // 3.2 Nonexistent tag rejected
    let nonexistThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: '04999999999999',
        programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: new Date(), readbackVerified: true },
        options: { allowTestMock: true },
      });
    } catch (err) {
      nonexistThrew = true;
      assert(err.statusCode === 404, 'Nonexistent tag rejected with 404');
    }
    assert(nonexistThrew, 'Nonexistent tag rejected');

    // 3.3 Client-submitted readbackVerified: true WITHOUT trusted adapter FAILS CLOSED
    let unverifiedClientThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: {
          readerId: 'CLIENT_SUPPLIED_READER',
          ceremonyTimestamp: new Date(),
          readbackVerified: true, // Arbitrary client-side claim
        },
        options: {}, // No trusted adapter, no allowTestMock
      });
    } catch (err) {
      unverifiedClientThrew = true;
      assert(err.statusCode === 503, 'Client claim rejected with 503 Hardware Adapter Unavailable');
      assert(
        err.message.includes('HARDWARE_ADAPTER_UNAVAILABLE'),
        'Fails closed with HARDWARE_ADAPTER_UNAVAILABLE'
      );
    }
    assert(unverifiedClientThrew, 'Client-submitted readbackVerified: true CANNOT confirm programming');

    // 3.4 Key material injection into programming evidence is strictly blocked
    let secretKeyThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: {
          readerId: 'MOCK_READER_01',
          ceremonyTimestamp: new Date(),
          masterKey: '00112233445566778899AABBCCDDEEFF', // Injected secret key
        },
        options: { allowTestMock: true },
      });
    } catch (err) {
      secretKeyThrew = true;
      assert(err.message.includes('SECURITY_VIOLATION'), 'Key material injection rejected with SECURITY_VIOLATION');
    }
    assert(secretKeyThrew, 'Attempt to pass secret key in evidence payload is blocked');

    // 3.5 Oversized payload (> 4KB) rejected
    let oversizeThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: {
          readerId: 'MOCK_READER_01',
          ceremonyTimestamp: new Date(),
          junk: 'X'.repeat(5000),
        },
        options: { allowTestMock: true },
      });
    } catch (err) {
      oversizeThrew = true;
      assert(err.message.includes('maximum allowed size'), 'Oversized payload rejected');
    }
    assert(oversizeThrew, 'Oversized evidence payload rejected');

    // 3.6 Mismatched chip UID in evidence rejected
    let uidMismatchThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: {
          readerId: 'MOCK_READER_01',
          ceremonyTimestamp: new Date(),
          chipUidVerified: '04999999999999', // Mismatched UID
        },
        options: { allowTestMock: true },
      });
    } catch (err) {
      uidMismatchThrew = true;
      assert(err.message.includes('TAG_UID_MISMATCH'), 'Mismatched chip UID rejected');
    }
    assert(uidMismatchThrew, 'Evidence claiming different chip UID rejected');

    // 3.7 Missing programming evidence rejected
    let missingEvThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: null,
        options: { allowTestMock: true },
      });
    } catch (err) {
      missingEvThrew = true;
      assert(err.message.includes('INVALID_PROGRAMMING_EVIDENCE'), 'Missing evidence rejected');
    }
    assert(missingEvThrew, 'Missing evidence object rejected');

    // 3.8 Missing readerId rejected
    let missingRdrThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: { ceremonyTimestamp: new Date() },
        options: { allowTestMock: true },
      });
    } catch (err) {
      missingRdrThrew = true;
      assert(err.message.includes('readerId'), 'Missing readerId rejected');
    }
    assert(missingRdrThrew, 'Missing readerId rejected');

    // 3.9 Invalid ceremony timestamp rejected
    let badDateThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: 'not-a-date' },
        options: { allowTestMock: true },
      });
    } catch (err) {
      badDateThrew = true;
      assert(err.message.includes('timestamp'), 'Invalid timestamp rejected');
    }
    assert(badDateThrew, 'Invalid ceremony timestamp rejected');

    // 3.10 readbackVerified: false from hardware reader fails closed
    let failedReadbackThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: {
          readerId: 'MOCK_ACR122U_01',
          ceremonyTimestamp: new Date(),
          readbackVerified: false, // FAILED hardware readback
        },
        options: { allowTestMock: true },
      });
    } catch (err) {
      failedReadbackThrew = true;
      assert(err.message.includes('PROGRAMMING_VERIFICATION_FAILED'), 'Failed readback verification rejected');
    }
    assert(failedReadbackThrew, 'Failed hardware readback strictly rejected (fail closed)');

    // 3.11 Valid programming verification via trusted adapter transitions tag
    console.log('  [MOCKED HARDWARE EVIDENCE]: Testing isolated test mock adapter');
    const validEvidence = {
      readerId: 'ACR122U-SAM-STATION-01',
      ceremonyTimestamp: new Date(),
      chipUidVerified: testUids.fullLifecycle,
    };

    const confirmResult = await confirmPhysicalProgramming({
      adminUser,
      tagIdOrUid: testUids.fullLifecycle,
      programmingEvidence: validEvidence,
      options: { allowTestMock: true },
    });

    assert(confirmResult.success === true, 'Physical programming successfully verified by adapter');
    assert(
      confirmResult.tag.status === TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
      'Tag status moved to PROGRAMMING_VERIFICATION_PENDING'
    );
    assert(confirmResult.tag.isActive === false, 'Tag remains strictly inactive pending explicit activation');
    assert(confirmResult.tag.programmedAt != null, 'programmedAt timestamp is set');
    assert(confirmResult.tag.provisionedAt != null, 'Physical provisionedAt timestamp is now recorded');
    assert(confirmResult.tag.programmingEvidence.adapterType === 'TEST_MOCK_ADAPTER', 'Adapter type recorded');
    assert(confirmResult.tag.programmingEvidence.attestationHash != null, 'Cryptographic attestationHash generated');
    assert(confirmResult.tag.programmingEvidence.chipUidVerified === testUids.fullLifecycle, 'chipUidVerified matches tag');

    // Verify rawEvidence does NOT exist in MongoDB document
    const dbTagEvidence = await HardwareTag.findById(confirmResult.tag.id).lean();
    assert(dbTagEvidence.programmingEvidence.rawEvidence === undefined, 'No rawEvidence field stored in MongoDB');
    assert(dbTagEvidence.programmingEvidence.attestationHash != null, 'attestationHash persisted in MongoDB');

    // 3.12 Tag in PROGRAMMING_VERIFICATION_PENDING is still NOT active
    let pendingVerificationKeyThrew = false;
    try {
      await getTagMasterKey(testUids.fullLifecycle);
    } catch (err) {
      pendingVerificationKeyThrew = true;
      assert(err.message.includes('TAG_NOT_ACTIVE'), 'Unactivated verified tag fails closed on key retrieval');
    }
    assert(pendingVerificationKeyThrew, 'Unactivated tag cannot retrieve keys even after programming confirmation');

    // 3.13 Duplicate confirmation rejected
    let dupConfirmThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
        programmingEvidence: validEvidence,
        options: { allowTestMock: true },
      });
    } catch (err) {
      dupConfirmThrew = true;
      assert(err.message.includes('PROGRAMMING_ALREADY_SUBMITTED'), 'Duplicate programming confirmation rejected');
    }
    assert(dupConfirmThrew, 'Duplicate programming confirmation rejected');

    // ============================================================================
    // SUITE 4: Safe Post-Verification Activation & Production Fail-Closed
    // ============================================================================
    console.log('\n--- 4. Safe Post-Verification Activation & Production Hardening ---');

    // 4.1 Cannot activate a tag in REGISTERED state (unverified)
    let activateRegThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.registeredOnly,
      });
    } catch (err) {
      activateRegThrew = true;
      assert(err.message.includes('TAG_NOT_VERIFIED'), 'Unverified REGISTERED tag activation rejected');
    }
    assert(activateRegThrew, 'REGISTERED tag cannot be activated');

    // 4.2 Cannot activate a tag in PENDING_PROGRAMMING state (unverified)
    let activatePendingThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.pendingOnly,
      });
    } catch (err) {
      activatePendingThrew = true;
      assert(err.message.includes('TAG_NOT_VERIFIED'), 'Unverified PENDING_PROGRAMMING tag activation rejected');
    }
    assert(activatePendingThrew, 'PENDING_PROGRAMMING tag cannot be activated without programming evidence');

    // 4.3 Production Fail-Closed Verification (NODE_ENV === 'production')
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';

      // 4.3a Setting custom mock adapter in production is strictly forbidden
      let prodSetAdapterThrew = false;
      try {
        setCustomHardwareAdapter(() => ({ readbackVerified: true }));
      } catch (err) {
        prodSetAdapterThrew = true;
        assert(err.message.includes('FORBIDDEN_IN_PRODUCTION'), 'Custom adapter registration rejected in production');
      }
      assert(prodSetAdapterThrew, 'Mock adapter registration strictly blocked in production');

      // 4.3b allowTestMock flag in production is strictly forbidden
      let prodMockConfirmThrew = false;
      try {
        await confirmPhysicalProgramming({
          adminUser,
          tagIdOrUid: testUids.pendingOnly,
          programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: new Date() },
          options: { allowTestMock: true },
        });
      } catch (err) {
        prodMockConfirmThrew = true;
        assert(err.message.includes('FORBIDDEN_IN_PRODUCTION'), 'allowTestMock rejected in production');
      }
      assert(prodMockConfirmThrew, 'Test mock options forbidden in production');

      // 4.3c Activation of a tag verified with TEST_MOCK_ADAPTER fails closed in production
      let prodActivateMockThrew = false;
      try {
        await activateHardwareTag({
          adminUser,
          tagIdOrUid: testUids.fullLifecycle,
        });
      } catch (err) {
        prodActivateMockThrew = true;
        assert(
          err.message.includes('PRODUCTION_ACTIVATION_PROHIBITED'),
          'Activation of mock-verified tag rejected in production'
        );
      }
      assert(prodActivateMockThrew, 'Tags verified with mock adapters CANNOT be activated in production');
    } finally {
      process.env.NODE_ENV = originalEnv;
    }

    // 4.4 Non-production activation with valid verified evidence succeeds
    const activateResult = await activateHardwareTag({
      adminUser,
      tagIdOrUid: testUids.fullLifecycle,
    });

    assert(activateResult.success === true, 'Hardware tag successfully activated');
    assert(activateResult.tag.status === TAG_LIFECYCLE_STATUS.ACTIVE, 'Tag status is now ACTIVE');
    assert(activateResult.tag.isActive === true, 'Tag isActive is now TRUE');
    assert(activateResult.tag.activatedAt != null, 'activatedAt timestamp is recorded');

    // 4.5 Activated tag can now retrieve verification keys
    const activeKey = await getTagMasterKey(testUids.fullLifecycle);
    const expectedDerivedKey = deriveTagDiversifiedKey(testRootKey, testUids.fullLifecycle);
    assert(activeKey.equals(expectedDerivedKey), 'Active tag successfully retrieves derived verification key');

    // 4.6 Activated tag can now accept atomic counter updates
    const firstTapResult = await atomicUpdateTagCounter(testUids.fullLifecycle, 1);
    assert(firstTapResult.success === true, 'Active tag accepts counter step 1');
    assert(firstTapResult.tag.lastCounter === 1, 'lastCounter updated to 1');
    assert(firstTapResult.tag.totalTaps === 1, 'totalTaps incremented to 1');

    // 4.7 Attempting to re-activate already active tag is rejected
    let reActivateThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.fullLifecycle,
      });
    } catch (err) {
      reActivateThrew = true;
      assert(err.message.includes('TAG_ALREADY_ACTIVE'), 'Re-activating active tag rejected');
    }
    assert(reActivateThrew, 'Already active tag activation rejected safely');

    // 4.8 A plain SHA-256 hash CANNOT independently authorize activation
    const plainHashDigest = crypto.createHash('sha256').update('untrusted-client-string').digest('hex');
    await HardwareTag.create({
      tagIdentifier: `ECLAB-HASH-TEST-${suffix.toUpperCase()}`,
      project: approvedProject._id,
      tagUid: testUids.plainHashTag,
      keyDiversificationVersion: 1,
      status: TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
      isActive: false,
      createdBy: adminUser._id,
      programmingEvidence: {
        verifiedByAdapter: false, // NOT verified by trusted adapter
        adapterType: null,
        readerName: 'CLIENT_DECLARED_READER',
        hardwareUid: testUids.plainHashTag,
        readbackStatus: 'UNVERIFIED',
        readbackVerified: false,
        auditDigest: plainHashDigest,
        attestationHash: plainHashDigest,
      },
    });

    let plainHashThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.plainHashTag,
      });
    } catch (err) {
      plainHashThrew = true;
      assert(err.message.includes('TAG_EVIDENCE_UNVERIFIED'), 'Plain SHA-256 hash rejected with TAG_EVIDENCE_UNVERIFIED');
    }
    assert(plainHashThrew, 'A plain SHA-256 hash CANNOT independently authorize activation');

    // 4.9 Reader connection without successful physical readback CANNOT activate a tag
    await HardwareTag.create({
      tagIdentifier: `ECLAB-FAIL-RDBK-${suffix.toUpperCase()}`,
      project: approvedProject._id,
      tagUid: testUids.failedReadbackTag,
      keyDiversificationVersion: 1,
      status: TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
      isActive: false,
      createdBy: adminUser._id,
      programmingEvidence: {
        verifiedByAdapter: true,
        adapterType: 'BUILTIN_PCSC',
        readerName: 'ACS ACR122U 00 00',
        hardwareUid: testUids.failedReadbackTag,
        readbackStatus: 'READBACK_FAILED',
        readbackVerified: false,
      },
    });

    let failedReadbackActiveThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.failedReadbackTag,
      });
    } catch (err) {
      failedReadbackActiveThrew = true;
      assert(err.message.includes('TAG_EVIDENCE_UNVERIFIED'), 'Failed readback rejected with TAG_EVIDENCE_UNVERIFIED');
    }
    assert(failedReadbackActiveThrew, 'Reader connection without successful physical readback CANNOT activate a tag');

    // 4.10 A successful UID read alone CANNOT activate a tag
    await HardwareTag.create({
      tagIdentifier: `ECLAB-UID-ONLY-${suffix.toUpperCase()}`,
      project: approvedProject._id,
      tagUid: testUids.uidOnlyTag,
      keyDiversificationVersion: 1,
      status: TAG_LIFECYCLE_STATUS.PROGRAMMING_VERIFICATION_PENDING,
      isActive: false,
      createdBy: adminUser._id,
      programmingEvidence: {
        verifiedByAdapter: true,
        adapterType: 'BUILTIN_PCSC',
        readerName: 'ACS ACR122U 00 00',
        hardwareUid: testUids.uidOnlyTag,
        readbackStatus: 'UNVERIFIED',
        readbackVerified: false,
      },
    });

    let uidOnlyThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.uidOnlyTag,
      });
    } catch (err) {
      uidOnlyThrew = true;
      assert(err.message.includes('TAG_EVIDENCE_UNVERIFIED'), 'UID read alone rejected with TAG_EVIDENCE_UNVERIFIED');
    }
    assert(uidOnlyThrew, 'A successful UID read alone CANNOT activate a tag');

    // ============================================================================
    // SUITE 5: Built-in Production PC/SC Hardware Adapter & Diagnostic Probing
    // ============================================================================
    console.log('\n--- 5. Built-in Production PC/SC Hardware Adapter & Diagnostic Probing ---');

    // 5.1 Production can load only the trusted built-in adapter
    const envBackup = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const prodAdapter = getActiveHardwareAdapter();
      assert(prodAdapter === builtinPcscAdapter, 'Production strictly loads only BuiltinPcscHardwareAdapter');
      assert(prodAdapter.adapterType === 'BUILTIN_PCSC', 'Adapter type in production is strictly BUILTIN_PCSC');
      assert(isHardwareReaderAvailable() === false, 'Production defaults to unavailable when physical reader not attached');
    } finally {
      process.env.NODE_ENV = envBackup;
    }

    // 5.2 A loaded driver without an attached reader is reported unavailable
    builtinPcscAdapter._setProbeState({ driverLoaded: true, connectedReader: null, cardPresent: false });
    assert(isHardwareReaderAvailable() === false, 'A loaded driver without an attached reader is reported unavailable');
    assert(getHardwareStatus().reason === 'NO_PHYSICAL_READER_ATTACHED', 'Reason is NO_PHYSICAL_READER_ATTACHED');
    assert(getHardwareStatus().driverLoaded === true, 'driverLoaded is true');
    assert(getHardwareStatus().readerConnected === false, 'readerConnected is false');

    // 5.3 A connected reader without a card in the RF field is reported unavailable
    builtinPcscAdapter._setProbeState({ driverLoaded: true, connectedReader: 'ACS ACR122U 00 00', cardPresent: false });
    assert(isHardwareReaderAvailable() === false, 'Connected reader without card present is reported unavailable');
    assert(getHardwareStatus().reason === 'NO_CARD_IN_READER_FIELD', 'Reason is NO_CARD_IN_READER_FIELD');
    assert(getHardwareStatus().readerConnected === true, 'readerConnected is true');
    assert(getHardwareStatus().cardPresent === false, 'cardPresent is false');

    // 5.4 Missing or disconnected hardware fails closed on execution
    builtinPcscAdapter._setProbeState({ driverLoaded: false, connectedReader: null, cardPresent: false });
    let noHwThrew = false;
    try {
      await builtinPcscAdapter.executePhysicalVerification({ expectedTagUid: testUids.fullLifecycle, keyVersion: 1 });
    } catch (err) {
      noHwThrew = true;
      assert(err.statusCode === 503, 'Disconnected hardware execution throws 503');
      assert(err.message.includes('HARDWARE_ADAPTER_UNAVAILABLE'), 'Error message reports HARDWARE_ADAPTER_UNAVAILABLE');
    }
    assert(noHwThrew, 'Disconnected hardware fails closed on physical verification call');

    // 5.5 Driver loaded + reader connected + card present CANNOT produce VERIFIED_SUCCESS (Phase 7D.2D — Step 2.1.4)
    builtinPcscAdapter._setProbeState({ driverLoaded: true, connectedReader: 'ACS ACR122U 00 00', cardPresent: true });
    assert(isHardwareReaderAvailable() === true, 'Probe reports hardware reader and card are present');
    let noApduThrew = false;
    try {
      await builtinPcscAdapter.executePhysicalVerification({ expectedTagUid: testUids.fullLifecycle, keyVersion: 1 });
    } catch (err) {
      noApduThrew = true;
      assert(err.statusCode === 501, 'Connected hardware without APDU implementation throws HTTP 501');
      assert(
        err.message.includes('PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED'),
        'Reports PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED'
      );
    }
    assert(noApduThrew, 'Driver loaded + reader connected + card present cannot produce VERIFIED_SUCCESS');

    // 5.6 In production, verifyPhysicalProgrammingEvidence with present hardware fails closed with 501
    const envBackup2 = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      let prodVerifyThrew = false;
      try {
        await verifyPhysicalProgrammingEvidence({
          tagUid: testUids.fullLifecycle,
          keyVersion: 1,
          evidenceInput: { readerId: 'ACS ACR122U 00 00' },
        });
      } catch (err) {
        prodVerifyThrew = true;
        assert(err.statusCode === 501, 'Production verification fails closed with HTTP 501');
        assert(
          err.message.includes('PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED'),
          'Production verification reports PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED'
        );
      }
      assert(prodVerifyThrew, 'No APDU/readback implementation means programming fails closed in production');
    } finally {
      process.env.NODE_ENV = envBackup2;
    }

    // 5.7 No code path can mark a tag ACTIVE without genuine verified evidence
    const pendingTagDb = await HardwareTag.findOne({ tagUid: testUids.pendingOnly }).lean();
    assert(pendingTagDb.isActive === false, 'Pending tag is strictly inactive');
    let pendingActThrew = false;
    try {
      await activateHardwareTag({ adminUser, tagIdOrUid: testUids.pendingOnly });
    } catch (err) {
      pendingActThrew = true;
      assert(err.message.includes('TAG_NOT_VERIFIED'), 'Pending unverified tag activation rejected');
    }
    assert(pendingActThrew, 'No code path can mark a tag ACTIVE without genuine verified evidence');

    // Reset probe state to clean defaults
    builtinPcscAdapter._setProbeState({ driverLoaded: false, connectedReader: null, cardPresent: false });

    // ============================================================================
    // SUITE 6: Custom Hardware Adapter Registration & Extensibility
    // ============================================================================
    console.log('\n--- 6. Custom Hardware Adapter Registration & Extensibility ---');

    // 6.1 Register a custom test hardware adapter
    let adapterInvocationCount = 0;
    setCustomHardwareAdapter(async (uid, version, input, opts) => {
      adapterInvocationCount++;
      return {
        adapterType: 'PCSC_MOCK_DRIVER_V1',
        readerId: 'ACR122U_USB_PORT_02',
        ceremonyId: 'CEREMONY_EXT_12345',
        ceremonyTimestamp: new Date(),
        attestationHash: 'a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890',
        readbackVerified: true,
      };
    });

    await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUids.customAdapter,
      keyVersion: 1,
    });

    const customConfirmResult = await confirmPhysicalProgramming({
      adminUser,
      tagIdOrUid: testUids.customAdapter,
      programmingEvidence: { readerId: 'ACR122U_USB_PORT_02' },
    });

    assert(customConfirmResult.success === true, 'Custom hardware adapter successfully executed');
    assert(adapterInvocationCount === 1, 'Custom hardware adapter was invoked exactly once');
    assert(
      customConfirmResult.tag.programmingEvidence.adapterType === 'PCSC_MOCK_DRIVER_V1',
      'Custom adapterType recorded in tag evidence'
    );

    // Reset adapter
    resetCustomHardwareAdapter();

    // After reset, confirmation without adapter fails closed
    let postResetThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.registeredOnly,
        programmingEvidence: { readerId: 'ACR122U_USB_PORT_02' },
      });
    } catch (err) {
      postResetThrew = true;
      assert(err.message.includes('HARDWARE_ADAPTER_UNAVAILABLE'), 'Fails closed after custom adapter reset');
    }
    assert(postResetThrew, 'Resetting hardware adapter returns to fail-closed behavior');

    // ============================================================================
    // SUITE 7: Concurrency Safety on State Transitions
    // ============================================================================
    console.log('\n--- 7. Concurrency Safety on State Transitions ---');

    // Provision and confirm programming for a tag to test concurrent activation
    await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUids.concurrent,
      keyVersion: 1,
    });
    await confirmPhysicalProgramming({
      adminUser,
      tagIdOrUid: testUids.concurrent,
      programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: new Date() },
      options: { allowTestMock: true },
    });

    // Fire 2 concurrent activation requests simultaneously
    const [res1, res2] = await Promise.allSettled([
      activateHardwareTag({ adminUser, tagIdOrUid: testUids.concurrent }),
      activateHardwareTag({ adminUser, tagIdOrUid: testUids.concurrent }),
    ]);

    const successes = [res1, res2].filter((r) => r.status === 'fulfilled');
    const failures = [res1, res2].filter((r) => r.status === 'rejected');

    assert(successes.length === 1, 'Exactly one concurrent activation request succeeded');
    assert(failures.length === 1, 'Exactly one concurrent activation request failed');

    const dbConcurrent = await HardwareTag.findOne({ tagUid: testUids.concurrent }).lean();
    assert(dbConcurrent.status === TAG_LIFECYCLE_STATUS.ACTIVE, 'Concurrent tag cleanly settled into ACTIVE state');
    assert(dbConcurrent.isActive === true, 'Concurrent tag isActive is true');

    // ============================================================================
    // SUITE 8: Revocation at Any Lifecycle Stage
    // ============================================================================
    console.log('\n--- 8. Revocation at Any Lifecycle Stage ---');

    // 8.1 Revoking a PENDING tag
    const revokePendingResult = await revokeHardwareTag({
      adminUser,
      tagIdOrUid: testUids.pendingOnly,
      reason: 'Physical tag lost before programming ceremony',
    });
    assert(revokePendingResult.success === true, 'Pending tag successfully revoked');
    assert(revokePendingResult.tag.status === TAG_LIFECYCLE_STATUS.REVOKED, 'Pending tag status changed to REVOKED');
    assert(revokePendingResult.tag.isActive === false, 'Revoked tag isActive is false');

    // Revoked pending tag cannot be programmed
    let progRevokedThrew = false;
    try {
      await confirmPhysicalProgramming({
        adminUser,
        tagIdOrUid: testUids.pendingOnly,
        programmingEvidence: { readerId: 'MOCK_RDR', ceremonyTimestamp: new Date() },
        options: { allowTestMock: true },
      });
    } catch (err) {
      progRevokedThrew = true;
      assert(err.message.includes('TAG_ALREADY_REVOKED'), 'Programming revoked tag rejected');
    }
    assert(progRevokedThrew, 'Revoked tag cannot record programming evidence');

    // Revoked pending tag cannot be activated
    let actRevokedThrew = false;
    try {
      await activateHardwareTag({
        adminUser,
        tagIdOrUid: testUids.pendingOnly,
      });
    } catch (err) {
      actRevokedThrew = true;
      assert(err.message.includes('TAG_ALREADY_REVOKED'), 'Activating revoked tag rejected');
    }
    assert(actRevokedThrew, 'Revoked tag cannot be activated');

    // 7.2 Revoking an ACTIVE tag
    const revokeActiveResult = await revokeHardwareTag({
      adminUser,
      tagIdOrUid: testUids.fullLifecycle,
      reason: 'Physical tag reported stolen from lab',
    });
    assert(revokeActiveResult.success === true, 'Active tag successfully revoked');
    assert(revokeActiveResult.tag.status === TAG_LIFECYCLE_STATUS.REVOKED, 'Active tag status changed to REVOKED');
    assert(revokeActiveResult.tag.isActive === false, 'Active tag isActive transitioned to false');

    // Revoked active tag cannot retrieve keys
    let revokedKeyThrew = false;
    try {
      await getTagMasterKey(testUids.fullLifecycle);
    } catch (err) {
      revokedKeyThrew = true;
      assert(err.message.includes('TAG_REVOKED'), 'Key retrieval for revoked tag fails closed');
    }
    assert(revokedKeyThrew, 'Revoked tag key retrieval strictly blocked');

    // Revoked active tag cannot accept counter taps
    const tapRevokedResult = await atomicUpdateTagCounter(testUids.fullLifecycle, 2);
    assert(tapRevokedResult.success === false, 'Counter step on revoked tag rejected');
    assert(tapRevokedResult.reason === 'TAG_INACTIVE_OR_REVOKED', 'Atomic update reports TAG_INACTIVE_OR_REVOKED');

    // 7.3 Revocation validation rules
    let emptyReasonThrew = false;
    try {
      await revokeHardwareTag({
        adminUser,
        tagIdOrUid: testUids.registeredOnly,
        reason: '   ',
      });
    } catch (err) {
      emptyReasonThrew = true;
      assert(err.message.includes('REVOCATION_REASON_REQUIRED'), 'Empty revocation reason rejected');
    }
    assert(emptyReasonThrew, 'Mandatory revocation reason enforced');

    let longReasonThrew = false;
    try {
      await revokeHardwareTag({
        adminUser,
        tagIdOrUid: testUids.registeredOnly,
        reason: 'A'.repeat(501),
      });
    } catch (err) {
      longReasonThrew = true;
      assert(err.message.includes('REVOCATION_REASON_TOO_LONG'), 'Excessively long revocation reason rejected');
    }
    assert(longReasonThrew, 'Revocation reason length boundary enforced');

  } finally {
    // Clean up temporary database records
    resetKeyProvider();
    resetCustomHardwareAdapter();
    await HardwareTag.deleteMany({ tagUid: { $in: Object.values(testUids) } });
    await Project.deleteMany({ _id: { $in: [approvedProject._id, draftProject._id] } });
    await User.deleteMany({ _id: { $in: [adminUser._id, facultyUser._id, studentUser._id, inactiveAdmin._id] } });
    console.log('\n  ✓ Cleaned up Phase 7D.2D temporary fixtures from MongoDB');
  }

  console.log('\n================================================================');
  console.log(`Phase 7D.2D Step 2.1.4 Test Summary: ${passedTests}/${totalTests} tests passed.`);
  console.log('================================================================\n');
}

runPhase7D2DTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n❌ Test Suite Aborted with Error:', err);
    process.exit(1);
  });

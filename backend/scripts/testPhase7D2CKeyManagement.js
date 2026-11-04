import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  deriveTagDiversifiedKey,
  diversifyKeyAn10922,
  DEFAULT_SYSTEM_IDENTIFIER,
  aes128Cmac,
} from '../src/services/ntag424CryptoService.js';
import {
  decryptMasterKeyWithKms,
  getDiversifiedTagKey,
  createAwsKmsKeyProvider,
  isKmsConfigurationPresent,
  getActiveKeyVersion,
  setActiveKeyVersion,
  registerKeyVersion,
  revokeKeyVersion,
  isKeyVersionRevoked,
  resetKmsClient,
  DEFAULT_ENCRYPTION_CONTEXT,
} from '../src/services/awsKmsKeyAdapter.js';
import {
  isProductionKeyStorageConfigured,
  setKeyProvider,
  resetKeyProvider,
  getTagMasterKey,
} from '../src/services/ntag424KeyProvider.js';
import {
  provisionHardwareTag,
  confirmPhysicalProgramming,
  activateHardwareTag,
  revokeHardwareTag,
  assertAdminAuthorization,
} from '../src/services/tagProvisioningService.js';
import HardwareTag from '../src/models/HardwareTag.js';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';
import { atomicUpdateTagCounter } from '../src/services/hardwareTagService.js';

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

/**
 * Creates a mock KMSClient for deterministic AWS KMS testing.
 * Enforces EncryptionContext verification, simulating AWS KMS Decrypt authenticated additional data (AAD).
 */
function createMockKmsClient({
  plaintextKey,
  shouldThrow = null,
  expectedEncryptionContext = null,
} = {}) {
  return {
    send: async (command) => {
      if (shouldThrow) {
        const err = new Error(shouldThrow.message || 'KMS service error');
        err.name = shouldThrow.name || 'UnrecognizedClientException';
        throw err;
      }

      // Enforce EncryptionContext if configured on mock
      if (expectedEncryptionContext) {
        const providedContext = command.input?.EncryptionContext || {};
        for (const [k, v] of Object.entries(expectedEncryptionContext)) {
          if (providedContext[k] !== v) {
            const err = new Error(
              'The ciphertext refers to a customer master key that does not exist, does not have decryption permissions, or the encryption context does not match'
            );
            err.name = 'InvalidCiphertextException';
            throw err;
          }
        }
      }

      return {
        Plaintext: plaintextKey ? Buffer.from(plaintextKey) : Buffer.alloc(16, 0x5a),
        KeyId: command.input?.KeyId || 'arn:aws:kms:ap-southeast-2:123456789012:key/mock-cmk',
      };
    },
  };
}

async function runPhase7D2CTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7D.2C: Key Versioning & Diversification Security Audit');
  console.log('================================================================\n');

  // ============================================================================
  // SUITE 1: Official NXP AN10922 Section 2.2 Vector & Independent Profile Vector
  // ============================================================================
  console.log('--- 1. NXP AN10922 Section 2.2 Diversification & Vector Validation ---');
  {
    // 1.1 Official Published NXP Test Vector from AN10922 Section 2.2
    // Master Key K: 00112233445566778899AABBCCDDEEFF (16 bytes)
    // PICC UID: 04782E21801D80 (7 bytes)
    // AID: 3042F5 (3 bytes)
    // System ID: 4E585020416275 ("NXP Abu", 7 bytes)
    // Diversification Input M: 04782E21801D803042F54E585020416275 (17 bytes)
    // Prefix Constant: 0x01
    // Full CMAC Input: 01 || M (18 bytes)
    // Official Published Diversified Key: A8DD63A3B89D54B37CA802473FDA9175 (16 bytes)
    const officialMasterKey = Buffer.from('00112233445566778899AABBCCDDEEFF', 'hex');
    const officialInputM = Buffer.from('04782E21801D803042F54E585020416275', 'hex');
    const officialExpectedKeyHex = 'A8DD63A3B89D54B37CA802473FDA9175';

    assert(officialMasterKey.length === 16, 'Official NXP master key is exactly 16 bytes (AES-128)');
    assert(officialInputM.length === 17, 'Official NXP diversification input M is 17 bytes (7 UID + 3 AID + 7 SysID)');

    const officialDerivedKey = diversifyKeyAn10922(officialMasterKey, officialInputM, 0x01);
    assert(Buffer.isBuffer(officialDerivedKey), 'Official diversified key is a Buffer');
    assert(officialDerivedKey.length === 16, 'Official diversified key is exactly 16 bytes');
    assert(
      officialDerivedKey.toString('hex').toUpperCase() === officialExpectedKeyHex,
      `Official NXP AN10922 Section 2.2 vector match (Expected: ${officialExpectedKeyHex}, Actual: ${officialDerivedKey.toString('hex').toUpperCase()})`
    );

    // 1.2 Independent Reproducible Vector (EC LAB 16-byte Profile)
    // Master Key: 5ACE7E50AB65D5D51FD5BF5A16B8205B
    // Exact 7-byte UID: 04C767F2066180
    // Exact 8-byte System ID: ECLABNFC (ASCII 45434C41424E4643)
    // Exact 16-byte Diversification Input: 0x01 || UID || SystemIdentifier
    // Expected AES-128-CMAC: 934CD01F13F569FE1830182B1F46235D
    const eclabRootKey = Buffer.from('5ACE7E50AB65D5D51FD5BF5A16B8205B', 'hex');
    const eclabUid = '04C767F2066180';
    const eclabExpectedKeyHex = '934CD01F13F569FE1830182B1F46235D';

    const eclabDerivedKey = deriveTagDiversifiedKey(eclabRootKey, eclabUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(
      eclabDerivedKey.toString('hex').toUpperCase() === eclabExpectedKeyHex,
      `Independent reproducible vector match for EC LAB profile (Expected: ${eclabExpectedKeyHex}, Got: ${eclabDerivedKey.toString('hex').toUpperCase()})`
    );

    // 1.3 Exact 7-byte UID and 8-byte system ID validation
    const uidBuf = Buffer.from(eclabUid, 'hex');
    assert(uidBuf.length === 7, 'Exact 7-byte UID encoding verified');
    assert(DEFAULT_SYSTEM_IDENTIFIER.length === 8, 'Exact 8-byte system identifier encoding verified');

    // 1.4 Same UID + same root key produces reproducible identical key
    const eclabKeyAgain = deriveTagDiversifiedKey(eclabRootKey, eclabUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(eclabDerivedKey.equals(eclabKeyAgain), 'Same UID and same root key produce reproducible derived key');

    // 1.5 Different UIDs produce different derived keys (isolation)
    const diffUid = '04C767F2066181';
    const diffDerivedKey = deriveTagDiversifiedKey(eclabRootKey, diffUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(!eclabDerivedKey.equals(diffDerivedKey), 'Different UIDs produce distinct derived keys');

    // 1.6 Different root keys produce different derived keys for same UID
    const diffRootKey = Buffer.from('11223344556677889900AABBCCDDEEFF', 'hex');
    const diffRootDerivedKey = deriveTagDiversifiedKey(diffRootKey, eclabUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(!eclabDerivedKey.equals(diffRootDerivedKey), 'Different root keys produce distinct derived keys for same UID');
  }

  // ============================================================================
  // SUITE 2: AWS KMS Key Retrieval, Decryption, & EncryptionContext Binding
  // ============================================================================
  console.log('\n--- 2. AWS KMS Key Retrieval & EncryptionContext Binding ---');
  {
    const testMasterKey = Buffer.from('5ACE7E50AB65D5D51FD5BF5A16B8205B', 'hex');
    const expectedContext = {
      purpose: 'eclab-nfc-root-key',
      service: 'eclab-nfc-verification',
      keyVersion: '1',
    };
    const mockKms = createMockKmsClient({
      plaintextKey: testMasterKey,
      expectedEncryptionContext: expectedContext,
    });

    // 2.1 Decrypt master key with matching EncryptionContext
    const decrypted = await decryptMasterKeyWithKms({
      kmsClient: mockKms,
      kmsKeyId: 'arn:aws:kms:ap-southeast-2:123456789012:key/mock-cmk',
      ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT_BLOB'),
      encryptionContext: expectedContext,
    });
    assert(Buffer.isBuffer(decrypted) && decrypted.length === 16, 'Decrypted master key is exactly 16 bytes');
    assert(decrypted.equals(testMasterKey), 'Decrypted master key matches expected plaintext bytes');

    // 2.2 Derive tag-specific key via mock KMS
    const tagUid = '04C767F2066180';
    const tagKey = await getDiversifiedTagKey({
      tagUid,
      kmsClient: mockKms,
      ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT_BLOB'),
      encryptionContext: expectedContext,
    });
    assert(Buffer.isBuffer(tagKey) && tagKey.length === 16, 'Diversified tag key is exactly 16 bytes');

    // 2.3 Mismatched EncryptionContext fails closed with InvalidCiphertextException
    let contextThrew = false;
    try {
      await decryptMasterKeyWithKms({
        kmsClient: mockKms,
        ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT_BLOB'),
        encryptionContext: { purpose: 'wrong-purpose', service: 'wrong-service' },
      });
    } catch (err) {
      contextThrew = true;
      assert(err.message.includes('KMS_DECRYPT_FAILED'), 'Mismatched EncryptionContext fails closed');
    }
    assert(contextThrew, 'KMS decryption strictly enforces EncryptionContext binding');

    // 2.4 Invalid or unavailable credentials fail closed
    const brokenKms = createMockKmsClient({
      shouldThrow: {
        name: 'UnrecognizedClientException',
        message: 'The security token included in the request is invalid',
      },
    });

    let credThrew = false;
    try {
      await decryptMasterKeyWithKms({
        kmsClient: brokenKms,
        ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT'),
      });
    } catch (err) {
      credThrew = true;
      assert(err.message.includes('KMS_DECRYPT_FAILED'), `Credentials failure fails closed: ${err.message}`);
    }
    assert(credThrew, 'Invalid AWS credentials safely rejected (fail closed)');

    // 2.5 Empty ciphertext blob fails closed
    let emptyThrew = false;
    try {
      await decryptMasterKeyWithKms({
        kmsClient: mockKms,
        ciphertextBlob: '',
      });
    } catch (err) {
      emptyThrew = true;
      assert(err.message.includes('KMS_DECRYPT_FAILED'), 'Empty ciphertext rejected');
    }
    assert(emptyThrew, 'Empty ciphertext blob rejected safely');

    // 2.6 Decrypted key length must be strictly 16 bytes (AES-128)
    const shortKeyKms = createMockKmsClient({ plaintextKey: Buffer.alloc(15, 0x01) });
    let lengthThrew = false;
    try {
      await decryptMasterKeyWithKms({
        kmsClient: shortKeyKms,
        ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT'),
      });
    } catch (err) {
      lengthThrew = true;
      assert(err.message.includes('KMS_INVALID_KEY_LENGTH'), 'Key length < 16 bytes rejected');
    }
    assert(lengthThrew, 'Decrypted key < 16 bytes rejected');

    const longKeyKms = createMockKmsClient({ plaintextKey: Buffer.alloc(32, 0x02) });
    lengthThrew = false;
    try {
      await decryptMasterKeyWithKms({
        kmsClient: longKeyKms,
        ciphertextBlob: Buffer.from('MOCK_CIPHERTEXT'),
      });
    } catch (err) {
      lengthThrew = true;
      assert(err.message.includes('KMS_INVALID_KEY_LENGTH'), 'Key length > 16 bytes rejected');
    }
    assert(lengthThrew, 'Decrypted key > 16 bytes rejected');
  }

  // ============================================================================
  // SUITE 3: Explicit Per-Tag Key Versioning & Multi-Version Rotation Architecture
  // ============================================================================
  console.log('\n--- 3. Per-Tag Key Version Selection & Multi-Version Master Key Rotation ---');
  {
    resetKmsClient();
    resetKeyProvider();

    // Setup two distinct master keys for Version 1 and Version 2
    const masterKeyV1 = Buffer.from('11111111111111111111111111111111', 'hex');
    const masterKeyV2 = Buffer.from('22222222222222222222222222222222', 'hex');

    // Register Version 1 and Version 2 in KMS adapter registry
    registerKeyVersion(1, {
      keyId: 'arn:aws:kms:ap-southeast-2:123456789012:key/cmk-v1',
      ciphertextBlob: Buffer.from('CIPHERTEXT_FOR_VERSION_1'),
      encryptionContext: { purpose: 'eclab-nfc-root-key', service: 'eclab-nfc-verification', keyVersion: '1' },
      status: 'active',
    });

    registerKeyVersion(2, {
      keyId: 'arn:aws:kms:ap-southeast-2:123456789012:key/cmk-v2',
      ciphertextBlob: Buffer.from('CIPHERTEXT_FOR_VERSION_2'),
      encryptionContext: { purpose: 'eclab-nfc-root-key', service: 'eclab-nfc-verification', keyVersion: '2' },
      status: 'active',
    });

    // Wire mock KMS client that returns the appropriate master key based on ciphertext
    const multiVersionKms = {
      send: async (command) => {
        const cipherStr = command.input?.CiphertextBlob?.toString();
        if (cipherStr === 'CIPHERTEXT_FOR_VERSION_1') {
          return { Plaintext: masterKeyV1 };
        }
        if (cipherStr === 'CIPHERTEXT_FOR_VERSION_2') {
          return { Plaintext: masterKeyV2 };
        }
        const err = new Error('InvalidCiphertextException: Key version ciphertext not found');
        err.name = 'InvalidCiphertextException';
        throw err;
      },
    };

    const testUid = '04C767F2066180';

    // 3.1 Derive key for Version 1
    const keyV1 = await getDiversifiedTagKey({
      tagUid: testUid,
      keyVersion: 1,
      kmsClient: multiVersionKms,
    });
    const expectedKeyV1 = deriveTagDiversifiedKey(masterKeyV1, testUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(keyV1.equals(expectedKeyV1), 'Key Version 1 selects master key V1 and produces expected derived key');

    // 3.2 Derive key for Version 2
    const keyV2 = await getDiversifiedTagKey({
      tagUid: testUid,
      keyVersion: 2,
      kmsClient: multiVersionKms,
    });
    const expectedKeyV2 = deriveTagDiversifiedKey(masterKeyV2, testUid, DEFAULT_SYSTEM_IDENTIFIER);
    assert(keyV2.equals(expectedKeyV2), 'Key Version 2 selects master key V2 and produces expected derived key');

    // 3.3 Key isolation across versions: derived keys for V1 and V2 are strictly different
    assert(!keyV1.equals(keyV2), 'Key Version 1 and Key Version 2 produce distinct derived keys for identical UID');

    // 3.4 Rotating the active key version to Version 2 does NOT change derived key for existing Version 1 tags
    setActiveKeyVersion(2);
    assert(getActiveKeyVersion() === 2, 'Active key version updated to 2 for subsequent provisioning');

    // Old tag with Version 1 still requests keyVersion 1
    const keyV1PostRotation = await getDiversifiedTagKey({
      tagUid: testUid,
      keyVersion: 1,
      kmsClient: multiVersionKms,
    });
    assert(keyV1PostRotation.equals(expectedKeyV1), 'Existing tags retaining Version 1 do not silently change derived key after rotation');

    // 3.5 Unknown or unconfigured key version fails closed
    let unknownThrew = false;
    try {
      await getDiversifiedTagKey({
        tagUid: testUid,
        keyVersion: 999, // Unconfigured version
        kmsClient: multiVersionKms,
      });
    } catch (err) {
      unknownThrew = true;
      assert(err.message.includes('KEY_VERSION_UNAVAILABLE'), 'Unknown key version fails closed');
    }
    assert(unknownThrew, 'Unknown key version strictly rejected (fail closed)');

    // 3.6 Revoked key version fails closed
    revokeKeyVersion(1);
    assert(isKeyVersionRevoked(1) === true, 'Key Version 1 is marked as revoked');

    let revokedThrew = false;
    try {
      await getDiversifiedTagKey({
        tagUid: testUid,
        keyVersion: 1,
        kmsClient: multiVersionKms,
      });
    } catch (err) {
      revokedThrew = true;
      assert(err.message.includes('KEY_VERSION_REVOKED'), 'Revoked key version retrieval prohibited');
    }
    assert(revokedThrew, 'Revoked key version cannot be used (fail closed)');

    resetKmsClient();
  }

  // ============================================================================
  // SUITE 4: Controlled Provisioning Authorization & Lifecycle with Per-Tag Versioning
  // ============================================================================
  console.log('\n--- 4. Controlled Tag Provisioning Lifecycle & Version Retention ---');
  {
    const mongoUri = process.env.MONGODB_URI;
    if (!mongoUri) throw new Error('MONGODB_URI not defined in environment');
    if (mongoose.connection.readyState === 0) await mongoose.connect(mongoUri);

    // Pre-cleanup leftover test tags from previous runs
    await HardwareTag.deleteMany({
      tagUid: { $in: ['04A1B2C3D4E5F6', '04B2C3D4E5F6A1', '04DDEEFF001122'] },
    });

    const suffix = Date.now().toString(36);

    // 4.1 Create test users: Admin, Faculty, Student
    const adminUser = await User.create({
      name: `Admin Prov ${suffix}`,
      email: `admin_prov_${suffix}@institution.edu`,
      passwordHash: 'dummyhash123',
      role: 'admin',
      department: 'ECE',
      isActive: true,
    });

    const studentUser = await User.create({
      name: `Student Prov ${suffix}`,
      email: `student_prov_${suffix}@institution.edu`,
      passwordHash: 'dummyhash123',
      role: 'student',
      department: 'ECE',
      isActive: true,
    });

    const facultyUser = await User.create({
      name: `Faculty Prov ${suffix}`,
      email: `faculty_prov_${suffix}@institution.edu`,
      passwordHash: 'dummyhash123',
      role: 'faculty',
      department: 'ECE',
      isActive: true,
    });

    // 4.2 Create test projects: 1 approved, 1 draft
    const approvedProject = await Project.create({
      title: `Approved Project ${suffix}`,
      slug: `approved-project-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'ECE',
      laboratory: 'Advanced Embedded Systems Laboratory',
      summary: 'Approved project summary.',
      abstract: 'Approved project abstract.',
      category: 'Embedded Systems',
      qrCodeIdentifier: `ECLAB-APP-${suffix.toUpperCase()}`,
      status: 'approved',
      submittedBy: studentUser._id,
    });

    const draftProject = await Project.create({
      title: `Draft Project ${suffix}`,
      slug: `draft-project-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'ECE',
      laboratory: 'Advanced Embedded Systems Laboratory',
      summary: 'Draft project summary.',
      abstract: 'Draft project abstract.',
      category: 'Embedded Systems',
      qrCodeIdentifier: `ECLAB-DFT-${suffix.toUpperCase()}`,
      status: 'draft',
      submittedBy: studentUser._id,
    });

    // Setup multi-version custom key provider for deterministic DB lifecycle tests
    const rootKeyV1 = Buffer.from('5ACE7E50AB65D5D51FD5BF5A16B8205B', 'hex');
    const rootKeyV2 = Buffer.from('A1B2C3D4E5F60718293A4B5C6D7E8F90', 'hex');

    setKeyProvider((uid, version) => {
      const v = Number(version) || 1;
      if (v === 1) return deriveTagDiversifiedKey(rootKeyV1, uid);
      if (v === 2) return deriveTagDiversifiedKey(rootKeyV2, uid);
      throw new Error(`KEY_VERSION_UNAVAILABLE: Version ${version} not configured`);
    });

    // 4.3 Student provisioning attempt rejected with 403 Forbidden
    let provThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: studentUser,
        projectId: approvedProject._id,
        tagUid: '04A1B2C3D4E5F6',
      });
    } catch (err) {
      provThrew = true;
      assert(err.statusCode === 403, 'Student provisioning rejected with 403 Forbidden');
    }
    assert(provThrew, 'Student self-service provisioning strictly denied');

    // 4.4 Faculty provisioning attempt rejected with 403 Forbidden
    provThrew = false;
    try {
      await provisionHardwareTag({
        adminUser: facultyUser,
        projectId: approvedProject._id,
        tagUid: '04A1B2C3D4E5F6',
      });
    } catch (err) {
      provThrew = true;
      assert(err.statusCode === 403, 'Faculty provisioning rejected with 403 Forbidden');
    }
    assert(provThrew, 'Faculty provisioning strictly denied');

    // 4.5 Unapproved (Draft) project cannot receive active tags
    provThrew = false;
    try {
      await provisionHardwareTag({
        adminUser,
        projectId: draftProject._id,
        tagUid: '04A1B2C3D4E5F6',
      });
    } catch (err) {
      provThrew = true;
      assert(err.statusCode === 400 && err.message.includes('PROJECT_NOT_APPROVED'), 'Unapproved project rejected');
    }
    assert(provThrew, 'Draft project rejected from receiving hardware tags');

    // 4.6 Admin Provisions Tag 1 with Version 1
    const testUid1 = '04A1B2C3D4E5F6';
    const provisionResult1 = await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUid1,
      keyVersion: 1,
    });

    assert(provisionResult1.success === true, 'Admin successfully provisioned hardware tag 1');
    assert(provisionResult1.tag.isActive === false, 'Provisioned tag 1 starts strictly inactive');
    assert(provisionResult1.tag.status === 'PENDING_PROGRAMMING', 'Tag 1 starts in PENDING_PROGRAMMING');
    assert(provisionResult1.tag.keyDiversificationVersion === 1, 'Tag 1 keyDiversificationVersion is 1');
    assert(provisionResult1.tag.provisionedAt === null, 'Physical provisioning timestamp is null until hardware ceremony');

    // 4.6b Pending tag cannot retrieve verification keys (Fails Closed)
    let pendingRetrThrew = false;
    try {
      await getTagMasterKey(testUid1);
    } catch (err) {
      pendingRetrThrew = true;
      assert(err.message.includes('TAG_NOT_ACTIVE'), 'Unactivated pending tag fails closed on key retrieval');
    }
    assert(pendingRetrThrew, 'Key retrieval strictly blocked for unactivated tag');

    // 4.6c Confirm physical programming and activate Tag 1 (Mocked Hardware Ceremony)
    const confirmResult1 = await confirmPhysicalProgramming({
      adminUser,
      tagIdOrUid: testUid1,
      programmingEvidence: {
        readerId: 'MOCK_HARDWARE_READER_01',
        ceremonyTimestamp: new Date(),
        readbackVerified: true,
      },
      options: { allowTestMock: true },
    });
    assert(confirmResult1.success === true, 'Physical programming confirmed for Tag 1');
    assert(confirmResult1.tag.status === 'PROGRAMMING_VERIFICATION_PENDING', 'Tag 1 in PROGRAMMING_VERIFICATION_PENDING');
    assert(confirmResult1.tag.isActive === false, 'Tag 1 remains inactive pending activation');

    const activateResult1 = await activateHardwareTag({
      adminUser,
      tagIdOrUid: testUid1,
    });
    assert(activateResult1.success === true, 'Tag 1 successfully activated');
    assert(activateResult1.tag.isActive === true, 'Tag 1 is now active');
    assert(activateResult1.tag.status === 'ACTIVE', 'Tag 1 status is ACTIVE');

    // 4.7 Database check: Zero secret keys stored
    const dbTag1 = await HardwareTag.findById(provisionResult1.tag.id).lean();
    assert(dbTag1.tagUid === testUid1, 'Tag 1 persisted in MongoDB');
    assert(dbTag1.keyDiversificationVersion === 1, 'Tag 1 retained key version 1 in MongoDB');
    assert(dbTag1.masterKey == null, 'No masterKey stored in MongoDB document');
    assert(dbTag1.key == null, 'No plaintext key field exists in MongoDB document');

    // 4.8 Key retrieval selects Version 1 for Tag 1
    const retrievedKey1 = await getTagMasterKey(testUid1);
    const expectedKey1 = deriveTagDiversifiedKey(rootKeyV1, testUid1);
    assert(retrievedKey1.equals(expectedKey1), 'Tag 1 retrieves diversified key derived from Version 1 root key');

    // 4.9 Admin Provisions Tag 2 with Version 2 (Simulating Key Rotation)
    const testUid2 = '04B2C3D4E5F6A1';
    const provisionResult2 = await provisionHardwareTag({
      adminUser,
      projectId: approvedProject._id,
      tagUid: testUid2,
      keyVersion: 2,
    });

    assert(provisionResult2.success === true, 'Admin successfully provisioned hardware tag 2');
    assert(provisionResult2.tag.isActive === false, 'Provisioned tag 2 starts strictly inactive');
    assert(provisionResult2.tag.status === 'PENDING_PROGRAMMING', 'Tag 2 starts in PENDING_PROGRAMMING');
    assert(provisionResult2.tag.keyDiversificationVersion === 2, 'Tag 2 keyDiversificationVersion is 2');

    // Confirm programming and activate Tag 2
    await confirmPhysicalProgramming({
      adminUser,
      tagIdOrUid: testUid2,
      programmingEvidence: {
        readerId: 'MOCK_HARDWARE_READER_01',
        ceremonyTimestamp: new Date(),
        readbackVerified: true,
      },
      options: { allowTestMock: true },
    });
    await activateHardwareTag({ adminUser, tagIdOrUid: testUid2 });

    const dbTag2 = await HardwareTag.findById(provisionResult2.tag.id).lean();
    assert(dbTag2.keyDiversificationVersion === 2, 'Tag 2 retained key version 2 in MongoDB');
    assert(dbTag2.status === 'ACTIVE', 'Tag 2 is active in MongoDB');

    // 4.10 Key retrieval selects Version 2 for Tag 2
    const retrievedKey2 = await getTagMasterKey(testUid2);
    const expectedKey2 = deriveTagDiversifiedKey(rootKeyV2, testUid2);
    assert(retrievedKey2.equals(expectedKey2), 'Tag 2 retrieves diversified key derived from Version 2 root key');

    // 4.11 Verification does NOT silently alter stored key version
    const tag1AfterVerification = await HardwareTag.findById(provisionResult1.tag.id).lean();
    assert(
      tag1AfterVerification.keyDiversificationVersion === 1,
      'Tag 1 keyDiversificationVersion was NOT silently modified during verification'
    );

    // 4.12 Provisioning with unknown/unavailable key version fails closed
    const unavailUid = '04DDEEFF001122';
    let unavailThrew = false;
    try {
      await provisionHardwareTag({
        adminUser,
        projectId: approvedProject._id,
        tagUid: unavailUid,
        keyVersion: 999, // Unconfigured version
      });
    } catch (err) {
      unavailThrew = true;
      assert(err.message.includes('KEY_PROVISIONING_FAILED'), 'Unavailable key version aborts provisioning');
    }
    assert(unavailThrew, 'Unknown key version rejected during provisioning (fail closed)');

    const uncreatedTag = await HardwareTag.findOne({ tagUid: unavailUid });
    assert(uncreatedTag === null, 'No tag created in database when key retrieval fails (fail closed)');

    // 4.13 Duplicate UID registration is rejected
    let dupThrew = false;
    try {
      await provisionHardwareTag({
        adminUser,
        projectId: approvedProject._id,
        tagUid: testUid1, // Already registered
      });
    } catch (err) {
      dupThrew = true;
      assert(err.statusCode === 409, 'Duplicate UID registration rejected with 409 Conflict');
    }
    assert(dupThrew, 'Duplicate tag registration strictly blocked');

    // ============================================================================
    // SUITE 5: Tag Revocation Lifecycle & Key Blocking
    // ============================================================================
    console.log('\n--- 5. Tag Revocation Pipeline & Verification Key Blocking ---');
    {
      // 5.1 Student revocation attempt rejected with 403
      let revokeThrew = false;
      try {
        await revokeHardwareTag({
          adminUser: studentUser,
          tagIdOrUid: testUid1,
          reason: 'Unauthorized student attempt',
        });
      } catch (err) {
        revokeThrew = true;
        assert(err.statusCode === 403, 'Student revocation rejected with 403');
      }
      assert(revokeThrew, 'Student revocation blocked');

      // 5.2 Revocation without reason rejected with 400
      revokeThrew = false;
      try {
        await revokeHardwareTag({
          adminUser,
          tagIdOrUid: testUid1,
          reason: '',
        });
      } catch (err) {
        revokeThrew = true;
        assert(err.statusCode === 400, 'Revocation without reason rejected');
      }
      assert(revokeThrew, 'Revocation requires non-empty justification');

      // 5.3 Admin revokes Tag 1 with valid reason
      const revokeResult = await revokeHardwareTag({
        adminUser,
        tagIdOrUid: testUid1,
        reason: 'Physical tag reported lost during laboratory demonstration',
      });
      assert(revokeResult.success === true, 'Admin successfully revoked tag 1');
      assert(revokeResult.tag.isActive === false, 'Revoked tag isActive is false');
      assert(revokeResult.tag.revokedAt != null, 'Revoked tag has revokedAt timestamp');

      // 5.4 Key retrieval for revoked tag fails closed
      let keyBlocked = false;
      try {
        await getTagMasterKey(testUid1);
      } catch (err) {
        keyBlocked = true;
        assert(err.message.includes('TAG_REVOKED'), `Key retrieval for revoked tag blocked: ${err.message}`);
      }
      assert(keyBlocked, 'Revoked tag cannot retrieve active verification key');

      // 5.5 Atomic CAS counter update on revoked tag is rejected
      const casResult = await atomicUpdateTagCounter(testUid1, 1);
      assert(
        casResult.success === false && casResult.reason === 'TAG_INACTIVE_OR_REVOKED',
        'Atomic CAS rejects taps on revoked tag'
      );
    }

    // Clean up test records
    await HardwareTag.deleteMany({ project: { $in: [approvedProject._id, draftProject._id] } });
    await Project.deleteMany({ _id: { $in: [approvedProject._id, draftProject._id] } });
    await User.deleteMany({ _id: { $in: [adminUser._id, studentUser._id, facultyUser._id] } });
    console.log('  ✓ Cleaned up Phase 7D.2C temporary database records');

    await mongoose.disconnect();
    resetKeyProvider();
  }

  console.log('\n================================================================');
  console.log(`Phase 7D.2C Test Summary: ${passedTests}/${totalTests} tests passed.`);
  console.log('================================================================\n');
}

runPhase7D2CTests().catch((err) => {
  console.error('\n❌ Test Suite Aborted with Error:', err);
  process.exit(1);
});

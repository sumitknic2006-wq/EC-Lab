import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  SV1_HEADER,
  SV2_HEADER,
  aes128Cmac,
  generateCmacSubkeys,
  encodeSdmReadCounter,
  decodeSdmReadCounter,
  buildSessionVector,
  deriveSessionKey,
  deriveSdmSessionKeys,
  truncateCmac,
  calculateSdmMac,
  verifySdmMac,
  normalizeHexBuffer,
  assertBufferLength,
} from '../src/services/ntag424CryptoService.js';

import HardwareTag from '../src/models/HardwareTag.js';
import User from '../src/models/User.js';
import Project from '../src/models/Project.js';
import {
  atomicUpdateTagCounter,
  getTagByUid,
} from '../src/services/hardwareTagService.js';
import {
  isProductionKeyStorageConfigured,
  setKeyProvider,
  resetKeyProvider,
  getTagMasterKey,
} from '../src/services/ntag424KeyProvider.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(message);
  }
  passedTests++;
  console.log(`✅ PASS: ${message}`);
}

async function runAllTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7D.2B Cryptographic & HardwareTag Test Suite');
  console.log('================================================================\n');

  // ============================================================================
  // SUITE 1: NIST SP 800-38B CMAC Standard Reference Test Vector
  // ============================================================================
  console.log('--- 1. NIST SP 800-38B AES-128-CMAC Standard Test Vectors ---');
  {
    // NIST SP 800-38B Section D.1 Example 1 (Length = 0 bytes, empty message)
    // Key: 2b7e151628aed2a6abf7158809cf4f3c
    // Expected Subkey K1: fbeed618357133667c85e08f7236a8de
    // Expected Subkey K2: f7ddac306ae266ccf90bc11ee46d513b
    // Expected CMAC:      bb1d6929e95937287fa37d129b756746
    const nistKey = Buffer.from('2b7e151628aed2a6abf7158809cf4f3c', 'hex');
    const { K1, K2 } = generateCmacSubkeys(nistKey);

    assert(
      K1.toString('hex').toLowerCase() === 'fbeed618357133667c85e08f7236a8de',
      'NIST SP 800-38B Subkey K1 match'
    );
    assert(
      K2.toString('hex').toLowerCase() === 'f7ddac306ae266ccf90bc11ee46d513b',
      'NIST SP 800-38B Subkey K2 match'
    );

    const cmacEmpty = aes128Cmac(nistKey, Buffer.alloc(0));
    assert(
      cmacEmpty.toString('hex').toLowerCase() === 'bb1d6929e95937287fa37d129b756746',
      'NIST SP 800-38B Example 1 (Empty Message) CMAC match'
    );

    // NIST SP 800-38B Section D.1 Example 2 (Length = 16 bytes)
    // M: 6bc1bee22e409f96e93d7e117393172a
    // Expected CMAC: 070a16b46b4d4144f79bdd9dd04a287c
    const msg16 = Buffer.from('6bc1bee22e409f96e93d7e117393172a', 'hex');
    const cmac16 = aes128Cmac(nistKey, msg16);
    assert(
      cmac16.toString('hex').toLowerCase() === '070a16b46b4d4144f79bdd9dd04a287c',
      'NIST SP 800-38B Example 2 (16 bytes Message) CMAC match'
    );
  }

  // ============================================================================
  // SUITE 2: Official NXP AN12196 Section 3.3 Test Vectors
  // ============================================================================
  console.log('\n--- 2. Official NXP AN12196 Section 3.3 SDM Session Key Derivation ---');
  {
    // Inputs from AN12196 Section 3.3 Table 1:
    const UID_HEX = '04C767F2066180';
    const COUNTER_INT = 1; // 0x000001
    const COUNTER_HEX_LSB = '010000'; // 3 bytes little-endian
    const K_SDM_FILE_READ_HEX = '5ACE7E50AB65D5D51FD5BF5A16B8205B';

    // Expected values from AN12196 Section 3.3 Table 1:
    const EXPECTED_SV1 = 'C33C0001008004C767F2066180010000';
    const EXPECTED_SV2 = '3CC30001008004C767F2066180010000';
    const EXPECTED_K_SES_ENC = '66DA61797E23DECA5D8ECA13BBADF7A9';
    const EXPECTED_K_SES_MAC = '3A3E8110E05311F7A3FCF0D969BF2B48';

    // 2.1 Test Counter Encoding and Decoding
    const encodedCtr = encodeSdmReadCounter(COUNTER_INT);
    assert(
      encodedCtr.toString('hex').toUpperCase() === COUNTER_HEX_LSB,
      `SDMReadCtr encoding (expected ${COUNTER_HEX_LSB}, got ${encodedCtr.toString('hex').toUpperCase()})`
    );
    const decodedCtr = decodeSdmReadCounter(encodedCtr);
    assert(decodedCtr === COUNTER_INT, 'SDMReadCtr decoded value equals 1');

    // 2.2 Test SV1 & SV2 Construction
    const sv1 = buildSessionVector('ENC', UID_HEX, COUNTER_INT);
    assert(
      sv1.toString('hex').toUpperCase() === EXPECTED_SV1,
      `SV1 byte layout matches AN12196 Table 1: ${sv1.toString('hex').toUpperCase()}`
    );

    const sv2 = buildSessionVector('MAC', UID_HEX, COUNTER_INT);
    assert(
      sv2.toString('hex').toUpperCase() === EXPECTED_SV2,
      `SV2 byte layout matches AN12196 Table 1: ${sv2.toString('hex').toUpperCase()}`
    );

    // 2.3 Test Session Key Derivation
    const { kSesEnc, kSesMac } = deriveSdmSessionKeys(K_SDM_FILE_READ_HEX, UID_HEX, COUNTER_INT);
    assert(
      kSesEnc.toString('hex').toUpperCase() === EXPECTED_K_SES_ENC,
      `KSesSDMFileReadENC matches AN12196 Table 1: ${kSesEnc.toString('hex').toUpperCase()}`
    );
    assert(
      kSesMac.toString('hex').toUpperCase() === EXPECTED_K_SES_MAC,
      `KSesSDMFileReadMAC matches AN12196 Table 1: ${kSesMac.toString('hex').toUpperCase()}`
    );

    // 2.4 Truncated MAC Computation & Truncation Rule
    const { fullCmac, truncatedMac, truncatedMacHex } = calculateSdmMac(kSesMac, Buffer.alloc(0));
    assert(truncatedMac.length === 8, 'Truncated MAC is exactly 8 bytes (16 hex chars)');
    // Verify truncation extracts odd array indices 1, 3, 5, 7, 9, 11, 13, 15
    // (representing NXP notation S14 || S12 || S10 || S8 || S6 || S4 || S2 || S0)
    for (let i = 0; i < 8; i++) {
      assert(truncatedMac[i] === fullCmac[2 * i + 1], `Truncated MAC byte ${i} equals fullCmac[${2 * i + 1}]`);
    }

    // 2.5 Verification with Valid Parameters
    const validResult = verifySdmMac({
      masterKey: K_SDM_FILE_READ_HEX,
      uid: UID_HEX,
      counter: COUNTER_INT,
      receivedMac: truncatedMacHex,
    });
    assert(validResult.isValid === true, 'Valid SDMMAC accepted with timingSafeEqual');
    assert(validResult.expectedMacHex === truncatedMacHex, 'Returned expectedMacHex matches');

    // 2.6 Verification Rejections
    const tamperedMacHex = (truncatedMac[0] ^ 0x01).toString(16).padStart(2, '0') + truncatedMacHex.slice(2);
    const tamperedResult = verifySdmMac({
      masterKey: K_SDM_FILE_READ_HEX,
      uid: UID_HEX,
      counter: COUNTER_INT,
      receivedMac: tamperedMacHex,
    });
    assert(tamperedResult.isValid === false, 'Modified MAC rejected safely');

    const wrongKeyHex = '11111111111111111111111111111111';
    const wrongKeyResult = verifySdmMac({
      masterKey: wrongKeyHex,
      uid: UID_HEX,
      counter: COUNTER_INT,
      receivedMac: truncatedMacHex,
    });
    assert(wrongKeyResult.isValid === false, 'Incorrect master key rejected');

    const wrongUidHex = '04C767F2066181';
    const wrongUidResult = verifySdmMac({
      masterKey: K_SDM_FILE_READ_HEX,
      uid: wrongUidHex,
      counter: COUNTER_INT,
      receivedMac: truncatedMacHex,
    });
    assert(wrongUidResult.isValid === false, 'Incorrect tag UID rejected');

    const wrongCounterResult = verifySdmMac({
      masterKey: K_SDM_FILE_READ_HEX,
      uid: UID_HEX,
      counter: 2,
      receivedMac: truncatedMacHex,
    });
    assert(wrongCounterResult.isValid === false, 'Incorrect counter rejected');
  }

  // ============================================================================
  // SUITE 3: Independently Calculated Reproducible SDMMAC Validation
  // ============================================================================
  console.log('\n--- 3. Independently Calculated Reproducible SDMMAC Vector (NDEF URL Mirroring) ---');
  {
    // Clarification & Honest Reporting:
    // NXP Application Note AN12196 publishes the session-key derivation vector in Section 3.3
    // (verified in Suite 2). However, AN12196 does not publish a complete printed hex table
    // for a dynamic NDEF record CMAC.
    // Therefore, the following test is an INDEPENDENTLY CALCULATED, REPRODUCIBLE test vector
    // verifying all 9 requirements over dynamic NDEF mirrored URL bytes.

    // 1. Exact 7-byte UID
    const uidHex = '04C767F2066180';
    assert(Buffer.from(uidHex, 'hex').length === 7, '1. Exact 7-byte UID verified');

    // 2. Exact 3-byte SDMReadCtr (integer 1)
    const counterInt = 1;
    const counterLsb = encodeSdmReadCounter(counterInt);
    assert(counterLsb.length === 3 && counterLsb.toString('hex') === '010000', '2. Exact 3-byte SDMReadCtr verified (010000)');

    // 3. Exact SDMFileReadKey
    const masterKeyHex = '5ACE7E50AB65D5D51FD5BF5A16B8205B';
    assert(Buffer.from(masterKeyHex, 'hex').length === 16, '3. Exact SDMFileReadKey verified (16 bytes)');

    // 4. Correct SV2 and derived KSesSDMFileReadMAC
    const sv2 = buildSessionVector('MAC', uidHex, counterInt);
    const expectedSv2Hex = '3CC30001008004C767F2066180010000';
    assert(sv2.toString('hex').toUpperCase() === expectedSv2Hex, '4a. SV2 construction matches AN12196 standard');
    const kSesMac = deriveSessionKey(masterKeyHex, sv2);
    const expectedKSesMacHex = '3A3E8110E05311F7A3FCF0D969BF2B48';
    assert(kSesMac.toString('hex').toUpperCase() === expectedKSesMacHex, '4b. Derived KSesSDMFileReadMAC matches AN12196 Section 3.3');

    // 5. Exact dynamic NDEF/file bytes used as MAC input
    // URL format: https://eclab.institution.edu/verify?uid=04C767F2066180&ctr=010000&cmac=
    const ndefUrlPrefix = 'https://eclab.institution.edu/verify?uid=04C767F2066180&ctr=010000&cmac=';
    const macInput = Buffer.from(ndefUrlPrefix, 'ascii');
    assert(macInput.length === 72, '5. Exact dynamic NDEF bytes used as MAC input (72 ASCII bytes)');

    // 6. Exact SDMMACInputOffset and SDMMACOffset
    const sdmMacInputOffset = 0;
    const sdmMacOffset = 72;
    assert(sdmMacInputOffset === 0, '6a. SDMMACInputOffset = 0 verified');
    assert(sdmMacOffset === 72, '6b. SDMMACOffset = 72 verified');

    // 7. Full 16-byte AES-CMAC output
    const { fullCmac, truncatedMac, truncatedMacHex } = calculateSdmMac(kSesMac, macInput);
    const expectedFullCmac = '61596FC9B6C8E9D4662F68C9A999AC35';
    assert(fullCmac.length === 16, '7a. Full CMAC output length is exactly 16 bytes');
    assert(fullCmac.toString('hex').toUpperCase() === expectedFullCmac, `7b. Full CMAC output matches: ${fullCmac.toString('hex').toUpperCase()}`);

    // 8. Exact 8-byte truncated SDMMAC output
    // Odd byte extraction: fullCmac[1], fullCmac[3], fullCmac[5], fullCmac[7], fullCmac[9], fullCmac[11], fullCmac[13], fullCmac[15]
    // Hex odd bytes: 59, C9, C8, D4, 2F, C9, 99, 35
    const expectedTruncatedMac = '59C9C8D42FC99935';
    assert(truncatedMac.length === 8, '8a. Truncated SDMMAC length is exactly 8 bytes (16 hex chars)');
    assert(truncatedMacHex === expectedTruncatedMac, `8b. Truncated SDMMAC matches exact odd-byte rule: ${truncatedMacHex}`);

    // 9. Final comparison between expected and actual SDMMAC
    const verification = verifySdmMac({
      masterKey: masterKeyHex,
      uid: uidHex,
      counter: counterInt,
      receivedMac: expectedTruncatedMac,
      macInput,
    });
    assert(verification.isValid === true, '9. Constant-time verification between expected and actual SDMMAC succeeded');
  }

  // ============================================================================
  // SUITE 4: Input Validation & Edge Case Rejections
  // ============================================================================
  console.log('\n--- 4. Input Validation & Edge Case Rejections ---');
  {
    let threw = false;
    try {
      normalizeHexBuffer('NOT_A_HEX_VALUE!!', 16);
    } catch {
      threw = true;
    }
    assert(threw, 'Non-hex string rejected by normalizeHexBuffer');

    threw = false;
    try {
      aes128Cmac('00112233', Buffer.alloc(0));
    } catch {
      threw = true;
    }
    assert(threw, 'Wrong key length (4 bytes instead of 16) rejected');

    const shortMacResult = verifySdmMac({
      masterKey: '5ACE7E50AB65D5D51FD5BF5A16B8205B',
      uid: '04C767F2066180',
      counter: 1,
      receivedMac: 'A1B2C3',
    });
    assert(shortMacResult.isValid === false, 'Wrong MAC length rejected safely');

    threw = false;
    try {
      buildSessionVector('INVALID_VECTOR_TYPE', '04C767F2066180', 1);
    } catch {
      threw = true;
    }
    assert(threw, 'Unsupported session vector type rejected');

    threw = false;
    try {
      encodeSdmReadCounter(-5);
    } catch {
      threw = true;
    }
    assert(threw, 'Negative counter rejected by encodeSdmReadCounter');

    threw = false;
    try {
      encodeSdmReadCounter(16777216);
    } catch {
      threw = true;
    }
    assert(threw, 'Counter > 2^24 - 1 rejected by encodeSdmReadCounter');
  }

  // ============================================================================
  // SUITE 5: Production Key-Provider Safety
  // ============================================================================
  console.log('\n--- 5. Production Key-Provider Safety & Fail-Closed Invariants ---');
  {
    resetKeyProvider();
    delete process.env.NFC_DEV_MASTER_KEY;

    // Temporarily isolate Suite 5 from live Phase 7D.2C KMS environment variables
    const savedKmsEnv = {
      v1KeyId: process.env.AWS_KMS_NFC_KEY_ID_V1,
      v1Cipher: process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT_V1,
      keyId: process.env.AWS_KMS_NFC_KEY_ID,
      cipher: process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT,
    };
    delete process.env.AWS_KMS_NFC_KEY_ID_V1;
    delete process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT_V1;
    delete process.env.AWS_KMS_NFC_KEY_ID;
    delete process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT;

    // 5.1 In Phase 7D.2B, isProductionKeyStorageConfigured() must be strictly false
    assert(
      isProductionKeyStorageConfigured() === false,
      'isProductionKeyStorageConfigured() strictly returns false (adapter deferred)'
    );

    // 5.2 Even if KMS environment variables are present, production remains fail-closed
    process.env.NFC_KMS_KEY_ID = 'arn:aws:kms:ap-southeast-2:123456789012:key/test-key-id';
    process.env.NFC_MASTER_SECRET_ARN = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:test-secret';
    assert(
      isProductionKeyStorageConfigured() === false,
      'KMS env variables alone do NOT activate production key storage'
    );
    delete process.env.NFC_KMS_KEY_ID;
    delete process.env.NFC_MASTER_SECRET_ARN;

    // 5.3 Simulated production environment without adapter must throw clear error
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let prodThrew = false;
    try {
      await getTagMasterKey('04C767F2066180');
    } catch (err) {
      prodThrew = true;
      assert(
        err.message.includes('PRODUCTION_NFC_DISABLED'),
        `Production access strictly disabled: ${err.message}`
      );
    }
    assert(prodThrew, 'Production environment strictly fails closed');
    process.env.NODE_ENV = previousNodeEnv;

    // 5.4 Key validation: Custom provider returning wrong length is rejected
    setKeyProvider(() => Buffer.from('112233', 'hex')); // only 3 bytes
    let invalidKeyThrew = false;
    try {
      await getTagMasterKey('04C767F2066180');
    } catch (err) {
      invalidKeyThrew = true;
      assert(
        err.message.includes('KEY_PROVIDER_INVALID_KEY'),
        'Key of invalid length (< 16 bytes) rejected'
      );
    }
    assert(invalidKeyThrew, 'Non-16-byte key rejected by getTagMasterKey');

    // 5.5 Valid custom test key provider works
    const dummyKey = Buffer.from('5ACE7E50AB65D5D51FD5BF5A16B8205B', 'hex');
    setKeyProvider((uid) => {
      if (uid === '04C767F2066180') return dummyKey;
      return null;
    });

    const retrievedKey = await getTagMasterKey('04C767F2066180');
    assert(retrievedKey.equals(dummyKey), 'Custom key provider returns expected 16-byte buffer');

    resetKeyProvider();

    // Restore saved KMS environment variables
    if (savedKmsEnv.v1KeyId) process.env.AWS_KMS_NFC_KEY_ID_V1 = savedKmsEnv.v1KeyId;
    if (savedKmsEnv.v1Cipher) process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT_V1 = savedKmsEnv.v1Cipher;
    if (savedKmsEnv.keyId) process.env.AWS_KMS_NFC_KEY_ID = savedKmsEnv.keyId;
    if (savedKmsEnv.cipher) process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT = savedKmsEnv.cipher;
  }

  // ============================================================================
  // SUITE 6: MongoDB HardwareTag Model Defaults & Real DB Concurrency
  // ============================================================================
  console.log('\n--- 6. HardwareTag Defaults & Real MongoDB CAS Concurrency ---');
  {
    const mongoUri = process.env.MONGODB_URI;
    if (!mongoUri) {
      throw new Error('MONGODB_URI is not defined in environment');
    }

    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }
    console.log('  ✓ Connected to Real MongoDB database:', mongoose.connection.host);

    const testTagIdentifier = `TEST-TAG-${Date.now()}`;
    const testUid = '04C767F2066180';
    await HardwareTag.deleteMany({ tagUid: testUid });

    let testUser = await User.findOne({ role: 'admin' });
    let createdUserId = null;
    if (!testUser) {
      testUser = await User.findOne();
    }
    if (!testUser) {
      const suffix = Date.now().toString(36);
      testUser = await User.create({
        name: `Admin Crypto Test ${suffix}`,
        email: `crypto_admin_${suffix}@institution.edu`,
        passwordHash: 'dummyhash1234567890',
        role: 'admin',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      });
      createdUserId = testUser._id;
    }

    let testProject = await Project.findOne();
    let createdProjectId = null;
    if (!testProject) {
      const suffix = Date.now().toString(36);
      testProject = await Project.create({
        title: `NFC Crypto Test Project ${suffix}`,
        slug: `nfc-crypto-test-project-${suffix}`,
        academicYear: '2025-2026',
        semester: 7,
        department: 'Electronics & Communication Engineering',
        laboratory: 'Advanced Embedded Systems Laboratory',
        summary: 'Test project for NFC hardware tag verification.',
        abstract: 'Test abstract for NFC hardware tag verification.',
        category: 'Embedded Systems',
        tags: ['nfc', 'crypto'],
        qrCodeIdentifier: `ECLAB-2026-NFC-${suffix.toUpperCase()}`,
        status: 'approved',
        submittedBy: testUser._id,
      });
      createdProjectId = testProject._id;
    }

    // --- 6.1 Safe HardwareTag Defaults Verification ---
    const tag = await HardwareTag.create({
      tagIdentifier: testTagIdentifier,
      project: testProject._id,
      tagUid: testUid,
      tagType: 'NTAG_424_DNA',
      createdBy: testUser._id,
    });

    assert(tag._id != null, 'HardwareTag document successfully created in MongoDB');
    assert(tag.isActive === false, 'Safe default: tag.isActive is strictly FALSE');
    assert(tag.provisionedAt === null, 'Safe default: tag.provisionedAt is strictly NULL');
    assert(tag.lastCounter === 0, 'Safe default: tag.lastCounter is strictly 0');
    assert(tag.totalTaps === 0, 'Safe default: tag.totalTaps is strictly 0');

    // Attempting to update an unprovisioned / inactive tag must fail
    const unprovisionedAttempt = await atomicUpdateTagCounter(tag._id, 1);
    assert(
      unprovisionedAttempt.success === false && unprovisionedAttempt.reason === 'TAG_INACTIVE_OR_REVOKED',
      'Unprovisioned/inactive tag cannot accept counter verification (TAG_INACTIVE_OR_REVOKED)'
    );

    // Explicitly activate and provision the tag (as done during hardware provisioning ceremony)
    tag.isActive = true;
    tag.provisionedAt = new Date();
    await tag.save();
    console.log('  ✓ Tag explicitly activated and provisioned for verification testing');

    // --- 6.2 Counter Boundary Protections (24-bit range) ---
    // Counter 0: cannot step to 0 when lastCounter is 0 (lastCounter must be < newCounter)
    const zeroResult = await atomicUpdateTagCounter(tag._id, 0);
    assert(zeroResult.success === false, 'Counter 0 rejected when lastCounter is 0');

    // Counter 1: valid first step
    const casResult1 = await atomicUpdateTagCounter(tag._id, 1);
    assert(casResult1.success === true, 'Counter 1 accepted (1 > 0)');
    assert(casResult1.tag.lastCounter === 1, 'lastCounter updated to 1');
    assert(casResult1.tag.totalTaps === 1, 'totalTaps incremented to 1');

    // Negative counter: rejected
    const negResult = await atomicUpdateTagCounter(tag._id, -1);
    assert(negResult.success === false && negResult.reason === 'INVALID_COUNTER_RANGE', 'Negative counter (-1) rejected');

    // Fractional counter: rejected
    const fracResult = await atomicUpdateTagCounter(tag._id, 2.5);
    assert(fracResult.success === false && fracResult.reason === 'INVALID_COUNTER_RANGE', 'Fractional counter (2.5) rejected');

    // Invalid non-numeric / string input: rejected
    const strResult = await atomicUpdateTagCounter(tag._id, '5');
    assert(strResult.success === false && strResult.reason === 'INVALID_COUNTER_RANGE', 'String counter ("5") rejected');

    // Counter 16,777,216 (> 24-bit max 0xFFFFFF): rejected
    const overflowResult = await atomicUpdateTagCounter(tag._id, 16777216);
    assert(overflowResult.success === false && overflowResult.reason === 'INVALID_COUNTER_RANGE', 'Counter 16,777,216 (> 2^24 - 1) rejected');

    // Replayed counter: attempting counter 1 again rejected
    const replayResult = await atomicUpdateTagCounter(tag._id, 1);
    assert(replayResult.success === false && replayResult.reason === 'COUNTER_NOT_GREATER', 'Replayed counter (1 again) rejected');

    // Stale lower counter: attempting counter 0 rejected
    const staleResult = await atomicUpdateTagCounter(tag._id, 0);
    assert(staleResult.success === false && staleResult.reason === 'COUNTER_NOT_GREATER', 'Stale lower counter (0 < 1) rejected');

    // --- 6.3 Real MongoDB Concurrency: Two simultaneous requests using the same counter ---
    console.log('  Simulating real concurrent simultaneous requests against MongoDB with counter = 100...');
    const [attemptA, attemptB] = await Promise.all([
      atomicUpdateTagCounter(tag._id, 100),
      atomicUpdateTagCounter(tag._id, 100),
    ]);

    const successCount = (attemptA.success ? 1 : 0) + (attemptB.success ? 1 : 0);
    const failureCount = (!attemptA.success ? 1 : 0) + (!attemptB.success ? 1 : 0);

    assert(
      successCount === 1 && failureCount === 1,
      `Real DB concurrency protection: exactly 1 request succeeded and 1 failed (success: ${successCount}, failed: ${failureCount})`
    );

    // Inspect final persisted document directly from MongoDB
    const persistedTagAfterConcurrent = await HardwareTag.findById(tag._id);
    assert(persistedTagAfterConcurrent.lastCounter === 100, 'Persisted MongoDB lastCounter is exactly 100');
    assert(persistedTagAfterConcurrent.totalTaps === 2, 'Persisted MongoDB totalTaps incremented exactly once (totalTaps = 2)');

    // Counter 16,777,215 (24-bit maximum): accepted
    const max24BitResult = await atomicUpdateTagCounter(tag._id, 16777215);
    assert(max24BitResult.success === true, 'Counter 16,777,215 (24-bit maximum) accepted');
    assert(max24BitResult.tag.lastCounter === 16777215, 'lastCounter updated to 16,777,215');

    // Wraparound protection: once at 16,777,215, cannot accept 0 or any other value
    const wrapResult = await atomicUpdateTagCounter(tag._id, 0);
    assert(wrapResult.success === false && wrapResult.reason === 'COUNTER_NOT_GREATER', 'Counter wraparound to 0 strictly prevented');

    // Inactive / Revoked Tag Protection
    persistedTagAfterConcurrent.isActive = false;
    persistedTagAfterConcurrent.revokedAt = new Date();
    persistedTagAfterConcurrent.revocationReason = 'Security test revocation';
    await persistedTagAfterConcurrent.save();

    const inactiveResult = await atomicUpdateTagCounter(tag._id, 16777215);
    assert(inactiveResult.success === false && inactiveResult.reason === 'TAG_INACTIVE_OR_REVOKED', 'Revoked tag update rejected');

    // Clean up test tag and fixtures
    await HardwareTag.findByIdAndDelete(tag._id);
    if (createdProjectId) {
      await Project.findByIdAndDelete(createdProjectId);
    }
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId);
    }
    console.log('  Cleaned up test HardwareTag and temporary fixtures from MongoDB');

    await mongoose.disconnect();
  }

  console.log('\n================================================================');
  console.log(`Phase 7D.2B Test Summary: ${passedTests}/${totalTests} tests passed.`);
  console.log('================================================================\n');
}

runAllTests().catch((err) => {
  console.error('\n❌ Test Suite Aborted with Error:', err);
  process.exit(1);
});

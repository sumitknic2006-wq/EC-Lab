import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  decryptMasterKeyWithKms,
  getDiversifiedTagKey,
  isKmsConfigurationPresent,
  getKeyVersionConfig,
  revokeKeyVersion,
  resetKmsClient,
} from '../src/services/awsKmsKeyAdapter.js';
import {
  deriveTagDiversifiedKey,
  DEFAULT_SYSTEM_IDENTIFIER,
} from '../src/services/ntag424CryptoService.js';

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

async function runRealAwsKmsTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7D.2C: Real AWS KMS Integration Verification');
  console.log('================================================================\n');

  // Verify environment variables are present without printing values
  const hasRegion = Boolean(process.env.AWS_REGION);
  const hasKeyId = Boolean(process.env.AWS_KMS_NFC_KEY_ID_V1 || process.env.AWS_KMS_NFC_KEY_ID);
  const hasCiphertext = Boolean(process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT_V1 || process.env.AWS_KMS_NFC_MASTER_CIPHERTEXT);

  assert(hasRegion, 'AWS_REGION environment variable is set');
  assert(hasKeyId, 'AWS_KMS_NFC_KEY_ID_V1 environment variable is set');
  assert(hasCiphertext, 'AWS_KMS_NFC_MASTER_CIPHERTEXT_V1 environment variable is set');
  assert(isKmsConfigurationPresent(1), 'KMS configuration is confirmed present for key version 1');

  // Check 3-field encryption context in config
  const version1Config = getKeyVersionConfig(1);
  assert(
    version1Config.encryptionContext.purpose === 'eclab-nfc-root-key' &&
    version1Config.encryptionContext.service === 'eclab-nfc-verification' &&
    version1Config.encryptionContext.keyVersion === '1',
    'Version 1 configuration contains exact 3-field EncryptionContext (purpose, service, keyVersion: "1")'
  );

  console.log('\n--- 1. Real AWS KMS Live Envelope Decryption ---');
  let realDecryptedMasterKey = null;
  try {
    realDecryptedMasterKey = await decryptMasterKeyWithKms({ keyVersion: 1 });
  } catch (err) {
    console.error(`❌ Real AWS KMS Decrypt failed: ${err.message}`);
    throw err;
  }

  assert(Buffer.isBuffer(realDecryptedMasterKey), 'Real AWS KMS returned a Buffer');
  assert(realDecryptedMasterKey.length === 16, 'Real decrypted master key is exactly 16 bytes (AES-128 validated)');
  console.log('  ℹ️ Master key length verified as 16 bytes (Secret material omitted from logs)');

  console.log('\n--- 2. NXP AN10922 Live Tag Key Diversification ---');
  const testUid = '04C767F2066180';
  const realDiversifiedKey = await getDiversifiedTagKey({
    tagUid: testUid,
    keyVersion: 1,
  });

  assert(Buffer.isBuffer(realDiversifiedKey), 'Live diversified tag key is a Buffer');
  assert(realDiversifiedKey.length === 16, 'Live diversified tag key is exactly 16 bytes (AES-128 validated)');

  // Verify derivation matches local crypto computation
  const expectedTagKey = deriveTagDiversifiedKey(realDecryptedMasterKey, testUid, DEFAULT_SYSTEM_IDENTIFIER);
  assert(realDiversifiedKey.equals(expectedTagKey), 'Live diversified key exactly matches NXP AN10922 CMAC derivation');

  // Verify isolation across different UIDs
  const diffUid = '04C767F2066181';
  const diffTagKey = await getDiversifiedTagKey({
    tagUid: diffUid,
    keyVersion: 1,
  });
  assert(!realDiversifiedKey.equals(diffTagKey), 'Different UIDs produce distinct diversified keys with real root key');

  // Verify reproducibility
  const realDiversifiedKeyAgain = await getDiversifiedTagKey({
    tagUid: testUid,
    keyVersion: 1,
  });
  assert(realDiversifiedKey.equals(realDiversifiedKeyAgain), 'Same UID produces reproducible diversified key');
  console.log('  ℹ️ Per-tag diversification verified (Secret material omitted from logs)');

  console.log('\n--- 3. Fail-Closed Security Verification against Real AWS KMS ---');

  // 3.1 Mismatched EncryptionContext rejected by AWS KMS
  let contextMismatchThrew = false;
  try {
    await decryptMasterKeyWithKms({
      keyVersion: 1,
      encryptionContext: {
        purpose: 'eclab-nfc-root-key',
        service: 'eclab-nfc-verification',
        keyVersion: '999', // Mismatched keyVersion
      },
    });
  } catch (err) {
    contextMismatchThrew = true;
    assert(err.message.includes('KMS_DECRYPT_FAILED'), `Mismatched context rejected by AWS KMS: ${err.message}`);
  }
  assert(contextMismatchThrew, 'Real AWS KMS strictly enforces authenticated EncryptionContext (AAD)');

  // 3.2 Altered context purpose rejected by AWS KMS
  let purposeMismatchThrew = false;
  try {
    await decryptMasterKeyWithKms({
      keyVersion: 1,
      encryptionContext: {
        purpose: 'unauthorized-purpose',
        service: 'eclab-nfc-verification',
        keyVersion: '1',
      },
    });
  } catch (err) {
    purposeMismatchThrew = true;
    assert(err.message.includes('KMS_DECRYPT_FAILED'), `Altered purpose rejected by AWS KMS: ${err.message}`);
  }
  assert(purposeMismatchThrew, 'Real AWS KMS rejects unauthorized purpose in EncryptionContext');

  // 3.3 Invalid/Corrupt ciphertext blob rejected by AWS KMS
  let corruptCiphertextThrew = false;
  try {
    await decryptMasterKeyWithKms({
      keyVersion: 1,
      ciphertextBlob: Buffer.from('CORRUPT_BASE64_CIPHERTEXT_BLOB_VALUE'),
    });
  } catch (err) {
    corruptCiphertextThrew = true;
    assert(err.message.includes('KMS_DECRYPT_FAILED'), 'Corrupt ciphertext rejected');
  }
  assert(corruptCiphertextThrew, 'Corrupt ciphertext blob safely rejected by real AWS KMS');

  // 3.4 Unconfigured version fails closed
  let unconfiguredThrew = false;
  try {
    await decryptMasterKeyWithKms({ keyVersion: 999 });
  } catch (err) {
    unconfiguredThrew = true;
    assert(err.message.includes('KEY_VERSION_UNAVAILABLE'), 'Unconfigured key version fails closed');
  }
  assert(unconfiguredThrew, 'Unconfigured key version fails closed');

  // 3.5 Revoked version fails closed
  revokeKeyVersion(1);
  let revokedThrew = false;
  try {
    await decryptMasterKeyWithKms({ keyVersion: 1 });
  } catch (err) {
    revokedThrew = true;
    assert(err.message.includes('KEY_VERSION_REVOKED'), 'Revoked key version fails closed');
  }
  assert(revokedThrew, 'Revoked key version fails closed');

  resetKmsClient();

  console.log('\n================================================================');
  console.log(`Real AWS KMS Integration Summary: ${passedTests}/${totalTests} tests passed.`);
  console.log('================================================================\n');
}

runRealAwsKmsTests().catch((err) => {
  console.error('\n❌ Real AWS KMS Integration Test Aborted with Error:', err);
  process.exit(1);
});

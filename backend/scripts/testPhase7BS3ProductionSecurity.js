/**
 * EC LAB Phase 7B / Step 3C.1: Production S3 Mock-Mode Security Hardening Test Suite
 *
 * Verifies all security requirements:
 * 1. Production + AWS_S3_MOCK=true is strictly rejected (fail closed).
 * 2. Development + AWS_S3_MOCK=true preserves mock-mode behavior.
 * 3. Test environment + mock mode preserves existing mock behavior.
 * 4. Production + valid real S3 configuration is accepted (mode: 's3').
 * 5. Production + invalid or incomplete S3 configuration fails closed:
 *    - Incomplete/partial credentials detected (mode: 'misconfigured').
 *    - Missing/unconfigured credentials detected (mode: 'unconfigured_production').
 * 6. Zero credential leakage: Error messages do not expose secret values.
 * 7. getS3Client() fails closed when validateStorageConfig() returns invalid.
 *
 * Execution Safety:
 * - Pure offline unit test; zero database connections, zero AWS SDK API calls.
 * - Safely backs up and restores process.env in a guaranteed finally block.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import {
  isS3Configured,
  validateStorageConfig,
  getS3Client,
  _resetS3Client,
} from '../src/services/s3StorageService.js';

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

async function runS3ProductionSecurityTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7B S3 Production Mock-Mode Security Hardening Tests');
  console.log('================================================================\n');

  // Snapshot original environment variables for guaranteed restoration
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    AWS_S3_MOCK: process.env.AWS_S3_MOCK,
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    AWS_S3_BUCKET_NAME: process.env.AWS_S3_BUCKET_NAME,
    AWS_REGION: process.env.AWS_REGION,
  };

  try {
    // -------------------------------------------------------------------------
    // Scenario 1: Production + AWS_S3_MOCK=true MUST BE REJECTED
    // -------------------------------------------------------------------------
    console.log('--- 1. Production + AWS_S3_MOCK=true Rejection ---');
    _resetS3Client();
    process.env.NODE_ENV = 'production';
    process.env.AWS_S3_MOCK = 'true';
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.AWS_S3_BUCKET_NAME;

    let res = validateStorageConfig();
    assert(res.valid === false, 'Production with AWS_S3_MOCK=true is marked invalid');
    assert(res.mode === 'mock_prohibited_in_production', 'Mode is mock_prohibited_in_production');
    assert(res.error.includes('prohibited in production'), 'Error clearly indicates mock mode is prohibited in production');
    assert(!isS3Configured(), 'isS3Configured() returns false when AWS_S3_MOCK=true');

    // Verify even if AWS keys are accidentally set alongside AWS_S3_MOCK=true in production, it is still rejected
    process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    process.env.AWS_S3_BUCKET_NAME = 'ec-lab-production-bucket';
    _resetS3Client();

    res = validateStorageConfig();
    assert(res.valid === false, 'Production with AWS_S3_MOCK=true is rejected even if keys are present');
    assert(res.mode === 'mock_prohibited_in_production', 'Mode remains mock_prohibited_in_production');

    // getS3Client() must throw in production when AWS_S3_MOCK=true
    let threw = false;
    try {
      getS3Client();
    } catch (err) {
      threw = true;
      assert(err.message.includes('prohibited in production'), 'getS3Client() throws clear error rejecting mock in production');
    }
    assert(threw, 'getS3Client() threw when AWS_S3_MOCK=true in production');

    // -------------------------------------------------------------------------
    // Scenario 2: Development + AWS_S3_MOCK=true preserves mock behavior
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Development + AWS_S3_MOCK=true Preserves Mock Mode ---');
    _resetS3Client();
    process.env.NODE_ENV = 'development';
    process.env.AWS_S3_MOCK = 'true';

    res = validateStorageConfig();
    assert(res.valid === true, 'Development with AWS_S3_MOCK=true is valid');
    assert(res.mode === 'mock', 'Development mode is mock');
    assert(getS3Client() === null, 'getS3Client() returns null for mock mode in development');

    // -------------------------------------------------------------------------
    // Scenario 3: Test Environment + Mock Mode Preserved
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Test Environment Mock Mode Preserved ---');
    _resetS3Client();
    process.env.NODE_ENV = 'test';
    process.env.AWS_S3_MOCK = 'true';

    res = validateStorageConfig();
    assert(res.valid === true, 'Test environment with AWS_S3_MOCK=true is valid');
    assert(res.mode === 'mock', 'Test environment mode is mock');
    assert(getS3Client() === null, 'getS3Client() returns null for mock mode in test');

    // Test environment with unconfigured credentials and AWS_S3_MOCK unset falls back to mock
    delete process.env.AWS_S3_MOCK;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.AWS_S3_BUCKET_NAME;
    _resetS3Client();

    res = validateStorageConfig();
    assert(res.valid === true, 'Test environment with unconfigured credentials defaults to mock');
    assert(res.mode === 'mock', 'Mode defaults to mock in test environment');

    // -------------------------------------------------------------------------
    // Scenario 4: Production + Valid Real S3 Configuration Accepted
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Production + Valid Real S3 Configuration Accepted ---');
    _resetS3Client();
    process.env.NODE_ENV = 'production';
    delete process.env.AWS_S3_MOCK;
    process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    process.env.AWS_S3_BUCKET_NAME = 'ec-lab-production-bucket';
    process.env.AWS_REGION = 'ap-southeast-2';

    assert(isS3Configured() === true, 'isS3Configured() returns true when all keys are present and mock is not true');
    res = validateStorageConfig();
    assert(res.valid === true, 'Production with all required S3 credentials is valid');
    assert(res.mode === 's3', 'Production storage mode is s3');

    const client = getS3Client();
    assert(client !== null && typeof client === 'object', 'getS3Client() returns S3Client instance for valid production config');

    // -------------------------------------------------------------------------
    // Scenario 5: Production + Incomplete or Unconfigured S3 Fails Closed
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Production Incomplete or Unconfigured S3 Fails Closed ---');

    // 5.1 Partial: Missing Access Key
    _resetS3Client();
    delete process.env.AWS_ACCESS_KEY_ID;
    res = validateStorageConfig();
    assert(res.valid === false, 'Production with missing access key is invalid');
    assert(res.mode === 'misconfigured', 'Partial configuration detected as misconfigured');
    assert(res.error.includes('Incomplete AWS S3 configuration'), 'Error specifies incomplete configuration');

    // 5.2 Partial: Missing Secret Key
    _resetS3Client();
    process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
    delete process.env.AWS_SECRET_ACCESS_KEY;
    res = validateStorageConfig();
    assert(res.valid === false, 'Production with missing secret key is invalid');
    assert(res.mode === 'misconfigured', 'Partial configuration detected as misconfigured');

    // 5.3 Partial: Missing Bucket Name
    _resetS3Client();
    process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    delete process.env.AWS_S3_BUCKET_NAME;
    res = validateStorageConfig();
    assert(res.valid === false, 'Production with missing bucket name is invalid');
    assert(res.mode === 'misconfigured', 'Partial configuration detected as misconfigured');

    // 5.4 Completely unconfigured in production
    _resetS3Client();
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.AWS_S3_BUCKET_NAME;
    delete process.env.AWS_S3_MOCK;
    res = validateStorageConfig();
    assert(res.valid === false, 'Production with zero S3 credentials is invalid');
    assert(res.mode === 'unconfigured_production', 'Zero credentials detected as unconfigured_production');
    assert(res.error.includes('not configured for production'), 'Error specifies unconfigured production');

    // -------------------------------------------------------------------------
    // Scenario 6: Zero Credential Leakage Verification
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Zero Credential Leakage Verification ---');
    const secretSample = 'SECRET_VALUE_TO_NOT_LEAK_987654321';
    process.env.AWS_SECRET_ACCESS_KEY = secretSample;
    delete process.env.AWS_ACCESS_KEY_ID;
    _resetS3Client();

    res = validateStorageConfig();
    assert(!res.error.includes(secretSample), 'Error message does not leak secret key value');

    // -------------------------------------------------------------------------
    // Scenario 7: Actual Server Process Startup Rejection (Child Process)
    // -------------------------------------------------------------------------
    console.log('\n--- 7. Actual Server Process Startup Rejection (Child Process) ---');
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);
    const serverScript = path.resolve(__dirname, '../src/server.js');

    const spawnResult = spawnSync(process.execPath, [serverScript], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AWS_S3_MOCK: 'true',
        MONGODB_URI: 'mongodb://127.0.0.1:27019/eclab_unused_port',
        SESSION_SECRET: 'eclab_production_session_secret_minimum_32_characters_long!',
        PORT: '5099',
      },
      encoding: 'utf8',
      timeout: 5000,
    });

    const combinedOutput = `${spawnResult.stdout || ''}\n${spawnResult.stderr || ''}`;

    // 1. Child process exits with code 1
    assert(spawnResult.status === 1, 'Child process exited with code 1');

    // 2. Output contains the production mock-mode rejection message
    assert(
      combinedOutput.includes('In production, AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.'),
      'Output contains the production mock-mode rejection message'
    );

    // 3. Output does not contain the successful server-listening message
    assert(
      !combinedOutput.includes('EC LAB server is running on port'),
      'Output does not contain the successful server-listening message'
    );

    // 4. Output does not contain a MongoDB connection attempt or error
    assert(
      !combinedOutput.includes('MongoDB connected') && !combinedOutput.includes('MongoDB connection error'),
      'Output does not contain MongoDB connection attempt or connection error'
    );

    // 5. The actual server entry point was executed
    assert(
      combinedOutput.includes('Server initialization failed:'),
      'Actual server entry point error handler was executed'
    );

    console.log('\n================================================================');
    console.log(`Phase 7B S3 Production Security Test Results: ${passedTests}/${totalTests} Passed`);
    console.log('================================================================\n');

    if (passedTests !== totalTests) {
      throw new Error(`Test suite failed: ${totalTests - passedTests} tests failed.`);
    }
  } finally {
    // Guaranteed restoration of original environment variables
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    _resetS3Client();
  }
}

runS3ProductionSecurityTests()
  .then(() => {
    console.log('✅ ALL S3 PRODUCTION SECURITY TESTS PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ S3 PRODUCTION SECURITY TESTS FAILED:', err);
    process.exit(1);
  });

/**
 * EC LAB — Option A Isolated Real-S3 Smoke-Test Runner
 *
 * Strictly isolated end-to-end private storage verification targeting ONLY:
 *   Bucket: eclab-test-isolated-storage-ap2
 *   Region: ap-southeast-2
 *
 * Isolation & Safety Guarantees:
 * - Prevents `dotenv/config` fallback to `backend/.env` by setting DOTENV_CONFIG_PATH=/dev/null
 *   and validating every required environment variable BEFORE dynamic app/DB imports.
 * - Enforces exact bucket allowlist `eclab-test-isolated-storage-ap2` and explicitly rejects
 *   `ec-lab-private-storage-2026`.
 * - Enforces NODE_ENV='test', AWS_S3_MOCK='false', AWS_REGION='ap-southeast-2'.
 * - Requires standalone `127.0.0.1` MongoDB URI with unique ephemeral DB `eclab_s3_smoke_test_*`.
 * - Binds HTTP server strictly on loopback `127.0.0.1:0` (ephemeral port).
 * - Never prints credentials, cookies, CSRF tokens, signed URLs, or storage keys.
 * - Tracks all created S3 object keys and cleans up S3 prefix + drops ephemeral DB in `finally`.
 *
 * Modes:
 * - `node scripts/testS3SmokeIsolated.js --self-test` : Offline fail-closed guard self-tests.
 * - `node scripts/testS3SmokeIsolated.js`             : Live isolated smoke test against test bucket.
 */

import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { spawnSync } from 'child_process';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import {
  S3Client,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';

export const ALLOWED_TEST_BUCKET = 'eclab-test-isolated-storage-ap2';
export const PROHIBITED_PROD_BUCKET = 'ec-lab-private-storage-2026';
export const REQUIRED_REGION = 'ap-southeast-2';
export const EXPECTED_AWS_ARN = 'arn:aws:iam::319759856086:user/ec-lab-smoke-test-runner';
export const EPHEMERAL_DB_REGEX = /^eclab_s3_smoke_test_[0-9]+_[0-9a-f]{8}$/;

const RESERVED_DB_BLOCKLIST = new Set([
  'eclab',
  'ec-lab',
  'ec-lab-production',
  'production',
  'prod',
  'admin',
  'local',
  'config',
]);

/**
 * Validates isolated smoke-test environment invariants fail-closed.
 * Never logs or returns secret values in error messages.
 */
export function validateIsolatedSmokeEnv(env = process.env) {
  if (env.NODE_ENV !== 'test') {
    throw new Error(`[SAFETY ABORT] NODE_ENV must equal "test" (got "${env.NODE_ENV || ''}").`);
  }

  if (env.AWS_S3_MOCK !== 'false') {
    throw new Error('[SAFETY ABORT] Real S3 smoke test requires AWS_S3_MOCK="false".');
  }

  const region = (env.AWS_REGION || '').trim();
  if (region !== REQUIRED_REGION) {
    throw new Error(
      `[SAFETY ABORT] AWS_REGION must equal "${REQUIRED_REGION}" (got "${region}").`
    );
  }

  const bucket = (env.AWS_S3_BUCKET_NAME || '').trim();
  if (!bucket) {
    throw new Error('[SAFETY ABORT] AWS_S3_BUCKET_NAME is required.');
  }
  if (bucket === PROHIBITED_PROD_BUCKET || bucket.toLowerCase().includes('prod')) {
    throw new Error(
      `[SAFETY ABORT] Prohibited production bucket "${bucket}" rejected. Use "${ALLOWED_TEST_BUCKET}" only.`
    );
  }
  if (bucket !== ALLOWED_TEST_BUCKET) {
    throw new Error(
      `[SAFETY ABORT] Bucket "${bucket}" is not allowlisted. Exact bucket "${ALLOWED_TEST_BUCKET}" required.`
    );
  }

  const hasExplicitKeys = Boolean(
    env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim()
  );
  const hasProfile = Boolean(env.AWS_PROFILE?.trim());
  if (!hasExplicitKeys && !hasProfile) {
    throw new Error(
      '[SAFETY ABORT] Either AWS_PROFILE or explicit AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required.'
    );
  }

  const mongoUri = (env.MONGODB_URI || '').trim();
  if (!mongoUri || mongoUri.startsWith('mongodb+srv://') || !mongoUri.startsWith('mongodb://')) {
    throw new Error(
      '[SAFETY ABORT] MONGODB_URI must use standalone "mongodb://127.0.0.1:..." protocol.'
    );
  }

  let parsedMongo;
  try {
    parsedMongo = new URL(mongoUri.replace(/^mongodb:\/\//, 'http://'));
  } catch {
    throw new Error('[SAFETY ABORT] Malformed MONGODB_URI.');
  }

  if (parsedMongo.host.includes(',') || parsedMongo.hostname !== '127.0.0.1') {
    throw new Error(
      `[SAFETY ABORT] MONGODB_URI host must be single loopback "127.0.0.1" (got "${parsedMongo.hostname}").`
    );
  }

  const dbName = decodeURIComponent(
    (parsedMongo.pathname || '').replace(/^\/+/, '').split('?')[0]
  ).trim();
  if (RESERVED_DB_BLOCKLIST.has(dbName.toLowerCase())) {
    throw new Error(`[SAFETY ABORT] Reserved or production DB name "${dbName}" prohibited.`);
  }
  if (!EPHEMERAL_DB_REGEX.test(dbName)) {
    throw new Error(
      `[SAFETY ABORT] Database "${dbName}" must match "${EPHEMERAL_DB_REGEX.source}".`
    );
  }

  return {
    bucket,
    region,
    dbName,
    mongoUri,
  };
}

/**
 * Verifies AWS caller identity fail-closed via STS for BOTH credential modes
 * (explicit key env vars or AWS_PROFILE shared credentials) before any S3 calls.
 * Never prints secrets or credential values in thrown errors.
 */
export function verifyExpectedAwsIdentity({ env = process.env, stsRunner = spawnSync } = {}) {
  const hasExplicitKeys = Boolean(
    env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim()
  );
  const profileName = (env.AWS_PROFILE || '').trim();

  if (!hasExplicitKeys && !profileName) {
    throw new Error(
      '[SAFETY ABORT] AWS STS verification failed: neither explicit keys nor AWS_PROFILE provided.'
    );
  }

  const args = ['sts', 'get-caller-identity', '--output', 'json'];
  const cleanEnv = {
    PATH: env.PATH || process.env.PATH || '',
    HOME: env.HOME || process.env.HOME || '',
    AWS_REGION: REQUIRED_REGION,
  };

  if (hasExplicitKeys) {
    cleanEnv.AWS_ACCESS_KEY_ID = env.AWS_ACCESS_KEY_ID.trim();
    cleanEnv.AWS_SECRET_ACCESS_KEY = env.AWS_SECRET_ACCESS_KEY.trim();
    if (env.AWS_SESSION_TOKEN?.trim()) {
      cleanEnv.AWS_SESSION_TOKEN = env.AWS_SESSION_TOKEN.trim();
    }
  } else {
    args.push('--profile', profileName);
    cleanEnv.AWS_PROFILE = profileName;
    if (env.AWS_CONFIG_FILE) cleanEnv.AWS_CONFIG_FILE = env.AWS_CONFIG_FILE;
    if (env.AWS_SHARED_CREDENTIALS_FILE) {
      cleanEnv.AWS_SHARED_CREDENTIALS_FILE = env.AWS_SHARED_CREDENTIALS_FILE;
    }
  }

  const result = stsRunner('aws', args, { encoding: 'utf8', env: cleanEnv });
  if (!result || result.error || result.status !== 0) {
    throw new Error(
      `[SAFETY ABORT] AWS STS identity verification failed (exit ${result?.status ?? 'error'}).`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout || '');
  } catch {
    throw new Error('[SAFETY ABORT] AWS STS returned malformed JSON response.');
  }

  const actualArn = String(parsed?.Arn || '').trim();
  if (actualArn !== EXPECTED_AWS_ARN) {
    throw new Error(
      `[SAFETY ABORT] Unexpected AWS principal "${actualArn || 'missing'}"; exact ARN "${EXPECTED_AWS_ARN}" required.`
    );
  }

  return {
    arn: actualArn,
    mode: hasExplicitKeys ? 'explicit_keys' : 'aws_profile',
  };
}

function assertThrowsWith(fn, expectedSubstr, message) {
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    if (expectedSubstr && !err.message.includes(expectedSubstr)) {
      throw new Error(`${message}: expected "${expectedSubstr}", got "${err.message}"`);
    }
    return err.message;
  }
  if (!threw) {
    throw new Error(`${message}: expected throw, but succeeded`);
  }
}

/**
 * Offline unit self-test confirming fail-closed environment guards never accept
 * production buckets, Atlas URIs, mock mode, or missing credentials, and never leak secrets.
 */
function runGuardSelfTests() {
  const validBase = {
    NODE_ENV: 'test',
    AWS_S3_MOCK: 'false',
    AWS_REGION: REQUIRED_REGION,
    AWS_S3_BUCKET_NAME: ALLOWED_TEST_BUCKET,
    AWS_ACCESS_KEY_ID: 'TEST_KEY_ID_PLACEHOLDER',
    AWS_SECRET_ACCESS_KEY: 'SUPER_SECRET_SHOULD_NEVER_APPEAR_IN_ERRORS',
    MONGODB_URI: `mongodb://127.0.0.1:27017/eclab_s3_smoke_test_${Date.now()}_a1b2c3d4`,
  };

  let passed = 0;
  const check = (condition, label) => {
    if (!condition) throw new Error(`Self-test failed: ${label}`);
    passed++;
    console.log(`✅ PASS: ${label}`);
  };

  const valid = validateIsolatedSmokeEnv(validBase);
  check(valid.bucket === ALLOWED_TEST_BUCKET && valid.region === REQUIRED_REGION, 'Accepts strict isolated config');

  const validProfile = validateIsolatedSmokeEnv({
    ...validBase,
    AWS_ACCESS_KEY_ID: '',
    AWS_SECRET_ACCESS_KEY: '',
    AWS_PROFILE: 'ec-lab-s3-test',
  });
  check(
    validProfile.bucket === ALLOWED_TEST_BUCKET && validProfile.region === REQUIRED_REGION,
    'Accepts AWS_PROFILE shared credentials provider without raw key env vars'
  );

  const rejectCases = [
    [{ AWS_S3_BUCKET_NAME: PROHIBITED_PROD_BUCKET }, 'Prohibited production bucket', 'Explicitly rejects ec-lab-private-storage-2026'],
    [{ AWS_S3_BUCKET_NAME: 'some-other-bucket' }, 'not allowlisted', 'Rejects any non-allowlisted bucket name'],
    [{ AWS_REGION: 'us-east-1' }, REQUIRED_REGION, 'Rejects non-ap-southeast-2 region'],
    [{ NODE_ENV: 'production' }, 'NODE_ENV', 'Rejects NODE_ENV !== test'],
    [{ AWS_S3_MOCK: 'true' }, 'AWS_S3_MOCK', 'Rejects AWS_S3_MOCK=true'],
    [{ AWS_SECRET_ACCESS_KEY: '' }, 'AWS_PROFILE', 'Rejects missing AWS credentials without secret exposure'],
    [{ MONGODB_URI: 'mongodb+srv://user:pass@cluster0.mongodb.net/eclab' }, '127.0.0.1', 'Rejects MongoDB Atlas SRV URI'],
    [{ MONGODB_URI: 'mongodb://127.0.0.1:27017/eclab' }, 'prohibited', 'Rejects production DB name "eclab"'],
  ];

  for (const [override, substr, label] of rejectCases) {
    const errMsg = assertThrowsWith(
      () => validateIsolatedSmokeEnv({ ...validBase, ...override }),
      substr,
      label
    );
    check(!errMsg.includes(validBase.AWS_SECRET_ACCESS_KEY), label);
  }

  // Unified STS ARN enforcement tests (explicit keys mode & AWS_PROFILE mode)
  const stsOkRunner = (arn) => () => ({
    status: 0,
    stdout: JSON.stringify({ Arn: arn }),
  });

  const explicitId = verifyExpectedAwsIdentity({
    env: validBase,
    stsRunner: (_cmd, args, opts) => {
      if (args.includes('--profile') || !opts.env.AWS_ACCESS_KEY_ID || !opts.env.AWS_SECRET_ACCESS_KEY) {
        throw new Error('Explicit key mode unexpectedly passed --profile or dropped keys');
      }
      return { status: 0, stdout: JSON.stringify({ Arn: EXPECTED_AWS_ARN }) };
    },
  });
  check(explicitId.arn === EXPECTED_AWS_ARN && explicitId.mode === 'explicit_keys', 'STS accepts exact ARN in explicit-keys mode');

  const profileEnv = {
    ...validBase,
    AWS_ACCESS_KEY_ID: '',
    AWS_SECRET_ACCESS_KEY: '',
    AWS_PROFILE: 'ec-lab-s3-test',
  };
  const profileId = verifyExpectedAwsIdentity({
    env: profileEnv,
    stsRunner: (_cmd, args, opts) => {
      if (!args.includes('--profile') || !args.includes('ec-lab-s3-test') || opts.env.AWS_ACCESS_KEY_ID) {
        throw new Error('Profile mode did not pass --profile cleanly');
      }
      return { status: 0, stdout: JSON.stringify({ Arn: EXPECTED_AWS_ARN }) };
    },
  });
  check(profileId.arn === EXPECTED_AWS_ARN && profileId.mode === 'aws_profile', 'STS accepts exact ARN in AWS_PROFILE mode');

  const wrongPrincipals = [
    [validBase, 'arn:aws:iam::319759856086:user/ec-lab-test-runner', 'Rejects wrong principal ec-lab-test-runner in explicit-keys mode'],
    [profileEnv, 'arn:aws:iam::319759856086:user/ec-lab-backup-uploader', 'Rejects wrong principal ec-lab-backup-uploader in AWS_PROFILE mode'],
    [validBase, 'arn:aws:iam::999999999999:user/ec-lab-smoke-test-runner', 'Rejects unexpected AWS account ID'],
  ];
  for (const [envObj, wrongArn, label] of wrongPrincipals) {
    const errMsg = assertThrowsWith(
      () => verifyExpectedAwsIdentity({ env: envObj, stsRunner: stsOkRunner(wrongArn) }),
      'Unexpected AWS principal',
      label
    );
    check(!errMsg.includes(validBase.AWS_SECRET_ACCESS_KEY), label);
  }

  const stsFailErr = assertThrowsWith(
    () => verifyExpectedAwsIdentity({ env: validBase, stsRunner: () => ({ status: 253, stderr: 'NoCredentials' }) }),
    'AWS STS identity verification failed',
    'Fails closed when STS CLI is unavailable or credentials fail'
  );
  check(!stsFailErr.includes(validBase.AWS_SECRET_ACCESS_KEY), 'STS unavailability fails closed without leaking secret');

  const stsBadJsonErr = assertThrowsWith(
    () => verifyExpectedAwsIdentity({ env: profileEnv, stsRunner: () => ({ status: 0, stdout: 'not-json' }) }),
    'malformed JSON',
    'Fails closed on malformed STS JSON output'
  );
  check(!stsBadJsonErr.includes(validBase.AWS_SECRET_ACCESS_KEY), 'Malformed STS JSON fails closed cleanly');

  console.log(`\nIsolated S3 Smoke Guard Self-Tests: ${passed}/${passed} passed.`);
}

class SmokeHttpClient {
  constructor(baseUrl, label) {
    this.baseUrl = baseUrl;
    this.label = label;
    this.cookies = new Map();
    this.csrfToken = null;
  }

  updateCookies(headers) {
    const setCookies = headers['set-cookie'];
    if (!Array.isArray(setCookies)) return;
    for (const raw of setCookies) {
      const [pair] = raw.split(';');
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      if (val === '') this.cookies.delete(key);
      else this.cookies.set(key, val);
    }
  }

  async request(reqPath, options = {}) {
    const url = new URL(reqPath, this.baseUrl);
    const headers = {
      'x-test-client-id': `s3smoke_${this.label}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      ...options.headers,
    };

    if (this.cookies.size > 0) {
      headers.Cookie = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    const method = (options.method || 'GET').toUpperCase();
    const csrfToSend = options.csrfToken === undefined ? this.csrfToken : options.csrfToken;
    if (csrfToSend && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
      headers['x-csrf-token'] = csrfToSend;
    }

    let body = options.body;
    if (
      body &&
      typeof body === 'object' &&
      !Buffer.isBuffer(body) &&
      !headers['Content-Type']?.includes('multipart')
    ) {
      body = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }

    return new Promise((resolve, reject) => {
      const req = http.request(url, { method, headers }, (res) => {
        this.updateCookies(res.headers);
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch {
            data = raw;
          }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  async login(email, password) {
    const csrfRes = await this.request('/api/v1/auth/csrf-token');
    if (csrfRes.data?.data?.csrfToken) {
      this.csrfToken = csrfRes.data.data.csrfToken;
    }
    const res = await this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    if (res.data?.data?.csrfToken) {
      this.csrfToken = res.data.data.csrfToken;
    }
    return res;
  }
}

function createMultipartPayload(fields, file) {
  const boundary = `----S3SmokeBoundary${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`)
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`
    )
  );
  chunks.push(file.content);
  chunks.push(Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

function fetchHttps(urlStr) {
  return new Promise((resolve, reject) => {
    https
      .get(urlStr, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

async function safeDropEphemeralDb(uri, expectedDbName) {
  validateIsolatedSmokeEnv(process.env);
  const { MongoClient } = mongoose.mongo;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    await client.db(expectedDbName).dropDatabase();
  } finally {
    await client.close();
  }
}

async function runLiveSmokeTest() {
  // Block dotenv fallback to backend/.env before any application module import
  process.env.DOTENV_CONFIG_PATH = '/dev/null';
  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  }

  const envConfig = validateIsolatedSmokeEnv(process.env);

  // Enforce exact STS caller ARN for BOTH explicit-key and AWS_PROFILE credential modes
  verifyExpectedAwsIdentity({ env: process.env });

  // Resolve shared credentials in memory when raw key env vars are omitted
  if (!process.env.AWS_ACCESS_KEY_ID?.trim() || !process.env.AWS_SECRET_ACCESS_KEY?.trim()) {
    process.env.AWS_SDK_LOAD_CONFIG = '1';
    const profileS3 = new S3Client({ region: REQUIRED_REGION });
    try {
      const resolvedCreds = await profileS3.config.credentials();
      if (!resolvedCreds?.accessKeyId || !resolvedCreds?.secretAccessKey) {
        throw new Error('[SAFETY ABORT] AWS SDK shared credential provider returned empty credentials.');
      }
      process.env.AWS_ACCESS_KEY_ID = resolvedCreds.accessKeyId;
      process.env.AWS_SECRET_ACCESS_KEY = resolvedCreds.secretAccessKey;
      if (resolvedCreds.sessionToken) {
        process.env.AWS_SESSION_TOKEN = resolvedCreds.sessionToken;
      }
    } finally {
      profileS3.destroy();
    }
  }

  const { default: connectDB, validateTestMongoUri } = await import('../src/config/db.js');
  validateTestMongoUri(envConfig.mongoUri);

  const {
    getS3BucketName,
    getS3Region,
    isS3Configured,
    validateStorageConfig,
  } = await import('../src/services/s3StorageService.js');

  if (getS3BucketName() !== ALLOWED_TEST_BUCKET || getS3Region() !== REQUIRED_REGION) {
    throw new Error('[SAFETY ABORT] Runtime S3 configuration drifted from allowlisted test target.');
  }
  const storageValidation = validateStorageConfig();
  if (!isS3Configured() || !storageValidation.valid || storageValidation.mode !== 's3') {
    throw new Error(`[SAFETY ABORT] Storage configuration invalid: ${storageValidation.error || storageValidation.mode}`);
  }

  const { default: User } = await import('../src/models/User.js');
  const { default: Project } = await import('../src/models/Project.js');
  const { default: ProjectAccess } = await import('../src/models/ProjectAccess.js');
  const { resetActiveUploadsCount } = await import('../src/middlewares/fileUploadMiddleware.js');
  const { default: app } = await import('../src/app.js');

  const s3Client = new S3Client({
    region: REQUIRED_REGION,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  });

  const { MongoClient } = mongoose.mongo;
  let server = null;
  let shouldDropDb = false;
  let projectPrefix = null;
  const trackedKeys = new Set();

  let totalChecks = 0;
  let passedChecks = 0;
  const assertCheck = (cond, msg) => {
    totalChecks++;
    if (!cond) throw new Error(`Check failed: ${msg}`);
    passedChecks++;
    console.log(`✅ PASS: ${msg}`);
  };

  try {
    console.log('================================================================');
    console.log('EC LAB — Isolated Live S3 Smoke Test');
    console.log(`Target Bucket: ${ALLOWED_TEST_BUCKET} (${REQUIRED_REGION})`);
    console.log(`Target DB:     ${envConfig.dbName} (127.0.0.1)`);
    console.log('================================================================\n');

    // Preflight collision check
    const checkClient = new MongoClient(envConfig.mongoUri, { serverSelectionTimeoutMS: 5000 });
    try {
      await checkClient.connect();
      const { databases } = await checkClient.db('admin').admin().listDatabases();
      const exists = (databases || []).some(
        (d) => String(d.name).toLowerCase() === envConfig.dbName.toLowerCase()
      );
      if (exists) {
        throw new Error(`[TARGET_DB_COLLISION] Database "${envConfig.dbName}" already exists.`);
      }
    } finally {
      await checkClient.close();
    }
    assertCheck(true, 'Preflight collision check confirmed ephemeral test DB does not exist');

    shouldDropDb = true;
    await connectDB();
    await Promise.all([User.init(), Project.init(), ProjectAccess.init()]);
    resetActiveUploadsCount();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const hsClient = new SmokeHttpClient(baseUrl, 'handshake');
    const hsRes = await hsClient.request('/api/v1/test-server/handshake');
    assertCheck(
      hsRes.status === 200 &&
        hsRes.data?.data?.environment === 'test' &&
        hsRes.data?.data?.databaseMode === 'local_isolated' &&
        hsRes.data?.data?.s3Mode === 'real',
      'Loopback server handshake confirmed environment=test, local_isolated DB, s3Mode=real'
    );

    const passwordHash = await bcrypt.hash('SmokePass123!', 10);
    const runTag = crypto.randomBytes(4).toString('hex');
    const [ownerUser, externalUser, viewOnlyUser, facultyUser] = await User.create([
      {
        name: 'S3 Smoke Owner',
        email: `smoke_owner_${runTag}@eclab.test`,
        passwordHash,
        role: 'student',
        rollNumber: `SMK-OWN-${runTag}`,
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'S3 Smoke External',
        email: `smoke_ext_${runTag}@eclab.test`,
        passwordHash,
        role: 'student',
        rollNumber: `SMK-EXT-${runTag}`,
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'S3 Smoke ViewOnly',
        email: `smoke_view_${runTag}@eclab.test`,
        passwordHash,
        role: 'student',
        rollNumber: `SMK-VW-${runTag}`,
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'S3 Smoke Faculty',
        email: `smoke_fac_${runTag}@eclab.test`,
        passwordHash,
        role: 'faculty',
        facultyId: `FAC-SMK-${runTag}`,
        designation: 'Assistant Professor',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
    ]);

    const testProject = await Project.create({
      title: `Isolated S3 Smoke Fixture ${runTag}`,
      slug: `s3-smoke-fixture-${runTag}`,
      academicYear: '2025-2026',
      semester: 6,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Isolated Verification Lab',
      qrCodeIdentifier: `ECLAB-SMK-${runTag.toUpperCase()}`,
      summary: 'Isolated real-S3 smoke test fixture.',
      abstract: 'Temporary local project record for real-S3 smoke verification.',
      category: 'Embedded Systems',
      submittedBy: ownerUser._id,
      facultyGuides: [
        {
          faculty: facultyUser._id,
          name: facultyUser.name,
          designation: facultyUser.designation,
          department: facultyUser.department,
        },
      ],
      status: 'submitted',
      privateFiles: [],
    });

    projectPrefix = `projects/${String(testProject._id)}/`;

    await ProjectAccess.create({
      project: testProject._id,
      user: viewOnlyUser._id,
      accessLevel: 'view_private_docs',
      status: 'approved',
      purpose: 'View-only smoke verification fixture',
      decidedBy: facultyUser._id,
      decidedAt: new Date(),
    });

    const ownerClient = new SmokeHttpClient(baseUrl, 'owner');
    const extClient = new SmokeHttpClient(baseUrl, 'external');
    const viewClient = new SmokeHttpClient(baseUrl, 'viewonly');
    const facultyClient = new SmokeHttpClient(baseUrl, 'faculty');
    const guestClient = new SmokeHttpClient(baseUrl, 'guest');

    await Promise.all([
      ownerClient.login(ownerUser.email, 'SmokePass123!'),
      extClient.login(externalUser.email, 'SmokePass123!'),
      viewClient.login(viewOnlyUser.email, 'SmokePass123!'),
      facultyClient.login(facultyUser.email, 'SmokePass123!'),
    ]);

    const testBuffer = Buffer.from(
      `EC LAB isolated S3 smoke test payload (${runTag})\n`,
      'utf8'
    );
    const localSha256 = crypto.createHash('sha256').update(testBuffer).digest('hex');
    const multipart = createMultipartPayload(
      { title: 'Smoke Verification Spec', fileType: 'other' },
      { content: testBuffer, filename: `smoke_${runTag}.txt`, contentType: 'text/plain' }
    );

    // Check 7 (partial): Missing CSRF rejected before upload
    const noCsrfUpload = await ownerClient.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      csrfToken: '',
      headers: { 'Content-Type': multipart.contentType },
      body: multipart.body,
    });
    assertCheck(noCsrfUpload.status === 403, 'Upload without CSRF token rejected with 403');

    // Check 1 & 2: Owner upload succeeds & DTO omits storageKey and signed URL
    const uploadRes = await ownerClient.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': multipart.contentType },
      body: multipart.body,
    });
    const uploadedFileId = uploadRes.data?.data?.file?.id;
    const serializedUploadBody = JSON.stringify(uploadRes.data || {});
    assertCheck(uploadRes.status === 201 && Boolean(uploadedFileId), 'Owner uploaded smoke document (HTTP 201)');
    assertCheck(
      !serializedUploadBody.includes('storageKey') &&
        !serializedUploadBody.includes('projects/') &&
        !serializedUploadBody.includes('X-Amz-Signature') &&
        !serializedUploadBody.includes('downloadUrl'),
      'Upload response DTO omits storageKey and signed URLs'
    );

    // Resolve server-side key for tracked cleanup and metadata inspection (never log key)
    const dbProject = await Project.findById(testProject._id).lean();
    const subdoc = dbProject?.privateFiles?.find((f) => String(f._id) === String(uploadedFileId));
    const storageKey = subdoc?.storageKey;
    if (!storageKey || !storageKey.startsWith(projectPrefix)) {
      throw new Error('Uploaded subdocument storageKey missing or outside project prefix.');
    }
    trackedKeys.add(storageKey);

    // Check 2/3: HeadObject confirms AES256 and ContentLength
    const headRes = await s3Client.send(
      new HeadObjectCommand({ Bucket: ALLOWED_TEST_BUCKET, Key: storageKey })
    );
    assertCheck(
      headRes.ServerSideEncryption === 'AES256' && Number(headRes.ContentLength) === testBuffer.length,
      'S3 HeadObject confirmed AES256 encryption and exact byte length'
    );

    // Check 4: Unsigned direct object URL denied
    const directRes = await fetchHttps(
      `https://${ALLOWED_TEST_BUCKET}.s3.${REQUIRED_REGION}.amazonaws.com/${storageKey}`
    );
    assertCheck(directRes.statusCode === 403, 'Unsigned direct S3 object access denied (HTTP 403)');

    // Check 5: Authorized signed download + expiry <= 300s + SHA-256 match
    const dlRes = await ownerClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    const signedUrlStr = dlRes.data?.data?.downloadUrl || '';
    const expiresInSeconds = dlRes.data?.data?.expiresInSeconds;
    const parsedSignedUrl = new URL(signedUrlStr);
    assertCheck(
      dlRes.status === 200 &&
        expiresInSeconds === 300 &&
        parsedSignedUrl.protocol === 'https:' &&
        parsedSignedUrl.hostname.startsWith(ALLOWED_TEST_BUCKET),
      'Authorized download returned HTTPS signed URL targeting test bucket with 300s expiry'
    );

    const fetched = await fetchHttps(signedUrlStr);
    const downloadedSha256 = crypto.createHash('sha256').update(fetched.body).digest('hex');
    assertCheck(
      fetched.statusCode === 200 &&
        String(fetched.headers['content-disposition'] || '').startsWith('attachment;') &&
        fetched.body.length === testBuffer.length &&
        downloadedSha256 === localSha256,
      'Presigned HTTPS download matched original SHA-256, size, and attachment disposition'
    );

    // Check 6: Guest, external student, view-only grantee, and faculty authorization checks
    const guestFiles = await guestClient.request(`/api/v1/projects/${testProject._id}/files`);
    const guestDl = await guestClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assertCheck(guestFiles.status === 401 && guestDl.status === 401, 'Unauthenticated guest rejected (401)');

    const extFiles = await extClient.request(`/api/v1/projects/${testProject._id}/files`);
    const extDl = await extClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assertCheck(extFiles.status === 403 && extDl.status === 403, 'External student denied list and download (403)');

    const preApproveViewFiles = await viewClient.request(`/api/v1/projects/${testProject._id}/files`);
    assertCheck(
      preApproveViewFiles.status === 403 && preApproveViewFiles.data?.reason === 'project_not_approved',
      'External view-only grantee blocked before project approval (403 project_not_approved)'
    );

    const underReviewRes = await facultyClient.request(`/api/v1/projects/${testProject._id}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    const approveRes = await facultyClient.request(`/api/v1/projects/${testProject._id}/review`, {
      method: 'PATCH',
      body: { status: 'approved' },
    });
    assertCheck(
      underReviewRes.status === 200 && approveRes.status === 200,
      'Assigned faculty transitioned smoke fixture submitted -> under_review -> approved'
    );

    const viewFiles = await viewClient.request(`/api/v1/projects/${testProject._id}/files`);
    const viewDl = await viewClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assertCheck(
      viewFiles.status === 200 &&
        viewDl.status === 403 &&
        viewDl.data?.reason === 'insufficient_access_level',
      'View-only grantee can list files (200) on approved project but is denied download (403 insufficient_access_level)'
    );

    const facUpload = await facultyClient.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': multipart.contentType },
      body: multipart.body,
    });
    const facDel = await facultyClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}`,
      { method: 'DELETE' }
    );
    assertCheck(facUpload.status === 403 && facDel.status === 403, 'Faculty upload and delete rejected (403)');

    // Check 7 (delete): Missing CSRF on delete rejected
    const noCsrfDel = await ownerClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}`,
      { method: 'DELETE', csrfToken: '' }
    );
    assertCheck(noCsrfDel.status === 403, 'Delete without CSRF token rejected with 403');

    // Check 8 & 9: Owner delete succeeds, subsequent download returns 404, ListObjectsV2 returns 0
    const delRes = await ownerClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}`,
      { method: 'DELETE' }
    );
    assertCheck(delRes.status === 200, 'Owner successfully deleted private document (HTTP 200)');

    const postDelDl = await ownerClient.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assertCheck(postDelDl.status === 404, 'Subsequent download request rejected with 404 Not Found');

    const listRes = await s3Client.send(
      new ListObjectsV2Command({ Bucket: ALLOWED_TEST_BUCKET, Prefix: projectPrefix })
    );
    assertCheck(
      Number(listRes.KeyCount || 0) === 0 && (listRes.Contents || []).length === 0,
      'ListObjectsV2 confirmed zero residual objects for project prefix'
    );

    console.log(`\n================================================================`);
    console.log(`Isolated Live S3 Smoke Test Summary: ${passedChecks}/${totalChecks} passed.`);
    console.log(`================================================================`);
  } finally {
    const cleanupErrors = [];

    for (const key of trackedKeys) {
      try {
        await s3Client.send(new DeleteObjectCommand({ Bucket: ALLOWED_TEST_BUCKET, Key: key }));
      } catch (s3Err) {
        cleanupErrors.push(`S3 cleanup error: ${s3Err.message}`);
      }
    }

    if (projectPrefix) {
      try {
        const verifyClean = await s3Client.send(
          new ListObjectsV2Command({ Bucket: ALLOWED_TEST_BUCKET, Prefix: projectPrefix })
        );
        if (Number(verifyClean.KeyCount || 0) > 0) {
          cleanupErrors.push(`Residual S3 objects remain (${verifyClean.KeyCount}).`);
        }
      } catch (listErr) {
        cleanupErrors.push(`S3 ListObjectsV2 cleanup check error: ${listErr.message}`);
      }
    }

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    try {
      await mongoose.disconnect();
    } catch (discErr) {
      cleanupErrors.push(`Mongoose disconnect error: ${discErr.message}`);
    }

    if (shouldDropDb) {
      try {
        await safeDropEphemeralDb(envConfig.mongoUri, envConfig.dbName);
      } catch (dropErr) {
        cleanupErrors.push(`DB drop error: ${dropErr.message}`);
      }
    }

    s3Client.destroy();

    if (cleanupErrors.length > 0) {
      console.error('❌ [CLEANUP FAILURE]', cleanupErrors.join(' | '));
      process.exitCode = 1;
    }
  }
}

if (process.argv.includes('--self-test')) {
  runGuardSelfTests();
} else {
  runLiveSmokeTest().catch((err) => {
    console.error('\n❌ Isolated S3 Smoke Test Failed:', err.message);
    process.exit(1);
  });
}

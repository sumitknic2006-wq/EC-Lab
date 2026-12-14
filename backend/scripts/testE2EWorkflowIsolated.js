/**
 * EC LAB — Isolated End-to-End Auth, RBAC, Review, QR & Recovery Regression Suite
 *
 * Isolation Guarantees:
 * - Strictly sets NODE_ENV='test', AWS_S3_MOCK='true', PHASE7B2A_REAL_S3_TEST='false'.
 * - Uses only local 127.0.0.1:27017 ephemeral databases prefixed `eclab_e2e_mission_test_`
 *   and `eclab_e2e_recovery_test_`.
 * - Calls validateTestMongoUri() BEFORE dynamically importing app.js or models.
 * - Cleans up only its own ephemeral databases and temporary archive directory in `finally`.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFile } from 'child_process';
import { promisify } from 'util';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const execFileAsync = promisify(execFile);

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_DB_NAME = `eclab_e2e_mission_test_${RUN_ID}`;
const RECOVERY_DB_NAME = `eclab_e2e_recovery_test_${RUN_ID}`;
const EPHEMERAL_TEST_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_DB_NAME}`;
const RECOVERY_TEST_URI = `mongodb://127.0.0.1:27017/${RECOVERY_DB_NAME}`;

const ALLOWED_EPHEMERAL_DB_REGEX = /^eclab_e2e_(?:mission|recovery)_test_[0-9]+_[0-9a-f]{8}$/;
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
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const EPHEMERAL_URI_BY_DB = new Map([
  [EPHEMERAL_DB_NAME, EPHEMERAL_TEST_URI],
  [RECOVERY_DB_NAME, RECOVERY_TEST_URI],
]);

function assertSafeEphemeralDbName(dbName) {
  if (!dbName || typeof dbName !== 'string') {
    throw new Error('[SAFETY ABORT] Ephemeral database name must be a non-empty string.');
  }
  const normalized = dbName.trim().toLowerCase();
  if (RESERVED_DB_BLOCKLIST.has(normalized)) {
    throw new Error(`[SAFETY ABORT] Refusing operation against reserved database "${dbName}".`);
  }
  if (!ALLOWED_EPHEMERAL_DB_REGEX.test(dbName)) {
    throw new Error(`[SAFETY ABORT] Database name "${dbName}" failed strict ephemeral naming check.`);
  }
}

function assertLoopbackHost(host) {
  const cleanHost = typeof host === 'string' ? host.trim().toLowerCase() : '';
  if (!ALLOWED_LOOPBACK_HOSTS.has(cleanHost)) {
    throw new Error(`[SAFETY ABORT] Non-loopback MongoDB host prohibited: "${host}".`);
  }
}

function assertTestEnvironmentAndUri(uri, dbName) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(`[SAFETY ABORT] Expected NODE_ENV="test", got "${process.env.NODE_ENV}".`);
  }
  assertSafeEphemeralDbName(dbName);
  const expectedUri = EPHEMERAL_URI_BY_DB.get(dbName);
  if (!expectedUri || expectedUri !== uri) {
    throw new Error(
      `[SAFETY ABORT] URI-to-database mapping mismatch for "${dbName}". Expected registered isolated URI.`
    );
  }
  const parsed = new URL(uri.replace(/^mongodb:\/\//, 'http://'));
  assertLoopbackHost(parsed.hostname);
  const uriDbName = decodeURIComponent((parsed.pathname || '').replace(/^\/+/, '').split('?')[0]).trim();
  if (!uriDbName || uriDbName !== dbName) {
    throw new Error(
      `[SAFETY ABORT] URI database "${uriDbName}" does not match expected ephemeral database "${dbName}".`
    );
  }
  return parsed;
}

assertSafeEphemeralDbName(EPHEMERAL_DB_NAME);
assertSafeEphemeralDbName(RECOVERY_DB_NAME);

process.env.NODE_ENV = 'test';
process.env.AWS_S3_MOCK = 'true';
process.env.PHASE7B2A_REAL_S3_TEST = 'false';
process.env.MONGODB_URI = EPHEMERAL_TEST_URI;
process.env.SESSION_SECRET = 'isolated_mission_e2e_session_secret_minimum_32_characters_xyz';
process.env.QR_CANONICAL_HOST = 'https://ec-lab-pydz.vercel.app';

const { default: connectDB, validateTestMongoUri } = await import('../src/config/db.js');
validateTestMongoUri(EPHEMERAL_TEST_URI);
validateTestMongoUri(RECOVERY_TEST_URI);

const { MongoClient } = mongoose.mongo;

async function preflightDatabaseCollision(uriTargets) {
  for (const [dbName, targetUri] of uriTargets) {
    assertTestEnvironmentAndUri(targetUri, dbName);
  }
  const primaryUri = uriTargets[0][1];
  const client = new MongoClient(primaryUri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const { databases } = await client.db('admin').admin().listDatabases();
    const existingNames = new Set((databases || []).map((d) => String(d.name).toLowerCase()));
    for (const [dbName, targetUri] of uriTargets) {
      assertTestEnvironmentAndUri(targetUri, dbName);
      if (existingNames.has(dbName.toLowerCase())) {
        throw new Error(`[TARGET_DB_COLLISION] Ephemeral database "${dbName}" already exists; aborting fail-closed.`);
      }
    }
  } finally {
    await client.close();
  }
}

async function safeDropEphemeralDb(uri, dbName, activeClient = null, connectionHost = '') {
  const parsed = assertTestEnvironmentAndUri(uri, dbName);
  if (activeClient) {
    assertLoopbackHost(connectionHost);
    if (connectionHost.trim().toLowerCase() !== parsed.hostname.trim().toLowerCase()) {
      throw new Error(
        `[SAFETY ABORT] Active connection host "${connectionHost}" does not match URI host "${parsed.hostname}".`
      );
    }
    await activeClient.db(dbName).dropDatabase();
    return;
  }

  const standaloneClient = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await standaloneClient.connect();
    await standaloneClient.db(dbName).dropDatabase();
  } finally {
    await standaloneClient.close();
  }
}

const { default: User } = await import('../src/models/User.js');
const { default: Project } = await import('../src/models/Project.js');
const { default: app } = await import('../src/app.js');
const { getCookieOptions } = await import('../src/utils/cookieOptions.js');

let totalAssertions = 0;
let passedAssertions = 0;

function assert(condition, message) {
  totalAssertions++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  passedAssertions++;
  console.log(`✅ PASS: ${message}`);
}

class HttpClient {
  constructor(baseUrl, clientId) {
    this.baseUrl = baseUrl;
    this.clientId = clientId;
    this.cookies = new Map();
    this.csrfToken = null;
    this.lastSetCookies = [];
  }

  async request(urlPath, { method = 'GET', body = null, csrf = undefined } = {}) {
    const url = new URL(urlPath, this.baseUrl);
    const headers = {
      'x-test-client-id': this.clientId,
    };

    if (this.cookies.size > 0) {
      headers.Cookie = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    const tokenToSend = csrf !== undefined ? csrf : this.csrfToken;
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method.toUpperCase()) && tokenToSend) {
      headers['x-csrf-token'] = tokenToSend;
    }

    let payload = null;
    if (body !== null) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method,
          headers,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const setCookies = res.headers['set-cookie'] || [];
            this.lastSetCookies = setCookies;
            for (const sc of setCookies) {
              const pair = sc.split(';')[0];
              const eqIdx = pair.indexOf('=');
              if (eqIdx > 0) {
                const name = pair.slice(0, eqIdx);
                const val = pair.slice(eqIdx + 1);
                if (!val) this.cookies.delete(name);
                else this.cookies.set(name, val);
              }
            }
            const rawBuffer = Buffer.concat(chunks);
            const rawText = rawBuffer.toString('utf8');
            let json = null;
            try {
              json = JSON.parse(rawText);
            } catch {
              // Binary or XML response (e.g. PNG/SVG)
            }
            resolve({ status: res.statusCode, headers: res.headers, rawBuffer, rawText, json });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async initCsrf() {
    const res = await this.request('/api/v1/auth/csrf-token');
    if (res.status === 200 && res.json?.data?.csrfToken) {
      this.csrfToken = res.json.data.csrfToken;
    }
    return res;
  }

  async login(email, password) {
    await this.initCsrf();
    const res = await this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    if (res.status === 200 && res.json?.data?.csrfToken) {
      this.csrfToken = res.json.data.csrfToken;
    }
    return res;
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Isolated E2E Auth, RBAC, Review, QR & Recovery Tests');
  console.log('================================================================\n');

  let server;
  const createdEphemeralDbs = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `eclab_recovery_${RUN_ID}_`));

  try {
    // Verify validateTestMongoUri rejects 'eclab' production DB name fail-closed
    let eclabRejected = false;
    try {
      validateTestMongoUri('mongodb://127.0.0.1:27017/eclab');
    } catch {
      eclabRejected = true;
    }
    assert(eclabRejected, 'validateTestMongoUri strictly rejects "eclab" production DB name');

    // Fail-closed collision preflight before creating or touching any database
    await preflightDatabaseCollision([
      [EPHEMERAL_DB_NAME, EPHEMERAL_TEST_URI],
      [RECOVERY_DB_NAME, RECOVERY_TEST_URI],
    ]);
    assert(true, 'Preflight collision check confirmed ephemeral databases do not pre-exist');

    createdEphemeralDbs.push(EPHEMERAL_DB_NAME);
    await connectDB();
    await Promise.all([User.init(), Project.init()]);

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Seed isolated users
    const passwordHash = await bcrypt.hash('MissionPass123!', 10);
    const [adminUser, facultyA, facultyB, inactiveFaculty] = await User.create([
      {
        name: 'Mission Admin',
        email: `admin.${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'admin',
        department: 'Administration',
        isActive: true,
      },
      {
        name: 'Dr. Faculty Assigned',
        email: `fac.a.${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'faculty',
        facultyId: `FAC-A-${RUN_ID.slice(-4)}`,
        department: 'Electronics & Communication Engineering',
        designation: 'Associate Professor',
        isActive: true,
      },
      {
        name: 'Dr. Faculty Unassigned',
        email: `fac.b.${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'faculty',
        facultyId: `FAC-B-${RUN_ID.slice(-4)}`,
        department: 'Electronics & Communication Engineering',
        designation: 'Assistant Professor',
        isActive: true,
      },
      {
        name: 'Dr. Faculty Inactive',
        email: `fac.inactive.${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'faculty',
        facultyId: `FAC-I-${RUN_ID.slice(-4)}`,
        department: 'Electronics & Communication Engineering',
        designation: 'Lecturer',
        isActive: false,
      },
    ]);

    // -------------------------------------------------------------------------
    // Section A: Auth, Session, Cookie, CSRF & RBAC
    // -------------------------------------------------------------------------
    console.log('--- A. Auth, Session Invalidation, CSRF & RBAC ---');

    // Cookie production invariant check (unit)
    const prevEnv = process.env.NODE_ENV;
    const prevSameSite = process.env.COOKIE_SAMESITE;
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SAMESITE = 'none';
    const prodCookieOpts = getCookieOptions();
    process.env.NODE_ENV = prevEnv;
    if (prevSameSite === undefined) delete process.env.COOKIE_SAMESITE;
    else process.env.COOKIE_SAMESITE = prevSameSite;
    assert(
      prodCookieOpts.httpOnly === true && prodCookieOpts.secure === true && prodCookieOpts.sameSite === 'none',
      'getCookieOptions enforces httpOnly, secure, and sameSite=none in production'
    );

    const studentClient = new HttpClient(baseUrl, `student_${RUN_ID}`);
    await studentClient.initCsrf();
    const signupEmail = `student.${RUN_ID}@eclab.test`;
    const signupRes = await studentClient.request('/api/v1/auth/signup', {
      method: 'POST',
      body: {
        name: 'Mission Student',
        email: signupEmail,
        password: 'StudentPass123!',
        role: 'admin',
        isActive: false,
        department: 'Electronics & Communication Engineering',
        rollNumber: `EC-${RUN_ID.slice(-6)}`,
      },
    });
    assert(signupRes.status === 201, 'Student signup succeeds with 201');
    assert(signupRes.json?.data?.user?.role === 'student', 'Public signup forces role=student ignoring client role=admin');
    const createdSignupUser = await User.findOne({ email: signupEmail }).lean();
    assert(createdSignupUser?.isActive === true, 'Public signup persists isActive=true in DB ignoring client isActive=false');
    if (signupRes.json?.data?.csrfToken) {
      studentClient.csrfToken = signupRes.json.data.csrfToken;
    }
    const sidHeader = studentClient.lastSetCookies.find((c) => c.startsWith('eclab.sid='));
    assert(Boolean(sidHeader && /HttpOnly/i.test(sidHeader)), 'Session cookie carries HttpOnly flag');

    // RBAC checks as Student
    assert(
      (await studentClient.request('/api/v1/projects/review-queue')).status === 403,
      'Student receives 403 on Faculty review queue'
    );
    assert(
      (await studentClient.request('/api/v1/admin/faculty')).status === 403,
      'Student receives 403 on Admin faculty listing'
    );
    assert(
      (await studentClient.request('/api/v1/access-requests/queue')).status === 403,
      'Student receives 403 on access request review queue'
    );

    // CSRF protection on mutations
    const missingCsrfRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: { title: 'Blocked Without CSRF' },
      csrf: '',
    });
    assert(missingCsrfRes.status === 403, 'Mutation without CSRF token rejected with 403');

    // Logout & session invalidation
    const logoutRes = await studentClient.request('/api/v1/auth/logout', { method: 'POST', body: {} });
    assert(logoutRes.status === 200, 'Authenticated CSRF-protected logout returns 200');
    const postLogoutMe = await studentClient.request('/api/v1/auth/me');
    assert(postLogoutMe.status === 401, 'Session invalidated after logout (/me returns 401)');

    // Inactive account blocked on login AND mid-session DB deactivation
    const inactiveClient = new HttpClient(baseUrl, `inactive_${RUN_ID}`);
    const inactiveLogin = await inactiveClient.login(inactiveFaculty.email, 'MissionPass123!');
    assert(inactiveLogin.status === 401, 'Inactive user blocked from login (401)');

    const facClientA = new HttpClient(baseUrl, `facA_${RUN_ID}`);
    assert((await facClientA.login(facultyA.email, 'MissionPass123!')).status === 200, 'Active Faculty A login returns 200');
    assert((await facClientA.request('/api/v1/admin/faculty')).status === 403, 'Faculty cannot access Admin provisioning routes (403)');

    // Mid-session deactivation check
    const tempStudent = await User.create({
      name: 'Temp Active Student',
      email: `temp.${RUN_ID}@eclab.test`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      isActive: true,
    });
    const tempClient = new HttpClient(baseUrl, `temp_${RUN_ID}`);
    assert((await tempClient.login(tempStudent.email, 'MissionPass123!')).status === 200, 'Temp student logged in');
    await User.updateOne({ _id: tempStudent._id }, { $set: { isActive: false } });
    assert((await tempClient.request('/api/v1/auth/me')).status === 401, 'requireAuth/getMe rejects newly deactivated account immediately (401)');

    // -------------------------------------------------------------------------
    // Section B: Full Project Submission & Review State Machine
    // -------------------------------------------------------------------------
    console.log('\n--- B. Project Review Workflow Lifecycle ---');
    assert((await studentClient.login(signupEmail, 'StudentPass123!')).status === 200, 'Student re-login succeeds');

    const basePayload = (suffix) => ({
      title: `Isolated Mission Project ${suffix} ${RUN_ID}`,
      summary: 'End-to-end automated regression verification project summary text.',
      abstract: 'Comprehensive abstract exceeding twenty characters for verifying submission, review workflow, and QR registry publishing.',
      academicYear: '2025-2026',
      semester: 7,
      laboratory: 'Embedded Systems Lab',
      category: 'Embedded Systems',
      facultyGuides: [{ faculty: String(facultyA._id), name: 'SPOOFED NAME' }],
    });

    const subA = await studentClient.request('/api/v1/projects', { method: 'POST', body: basePayload('Alpha') });
    const subB = await studentClient.request('/api/v1/projects', { method: 'POST', body: basePayload('Beta') });
    assert(subA.status === 201 && subB.status === 201, 'Student submits two projects with active Faculty ObjectId');
    const projA = subA.json.data.project;
    const projB = subB.json.data.project;
    assert(projA.status === 'submitted' && projA.canonicalUrl === null, 'Newly submitted project has status=submitted and canonicalUrl=null');
    assert(projA.facultyGuides[0].name === facultyA.name, 'Server overrides client-supplied guide name with trusted DB name');

    // Public visibility blocked while unapproved
    const pubUnapproved = await studentClient.request(`/api/v1/projects/${projA.slug}`);
    assert(pubUnapproved.status === 404, 'Unapproved project returns 404 on public project detail endpoint');

    // Self-review forbidden
    const selfReviewRes = await studentClient.request(`/api/v1/projects/${projA.id}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    assert(selfReviewRes.status === 403, 'Student cannot review own project (403)');

    // Unassigned Faculty B isolation
    const facClientB = new HttpClient(baseUrl, `facB_${RUN_ID}`);
    assert((await facClientB.login(facultyB.email, 'MissionPass123!')).status === 200, 'Faculty B login returns 200');
    const queueB = await facClientB.request('/api/v1/projects/review-queue');
    assert(
      !(queueB.json?.data?.projects || []).some((p) => p.id === projA.id || p.id === projB.id),
      'Unassigned Faculty B queue excludes Faculty A projects'
    );
    assert(
      (await facClientB.request(`/api/v1/projects/${projA.id}/review`, { method: 'PATCH', body: { status: 'under_review' } })).status === 403,
      'Unassigned Faculty B receives 403 attempting review'
    );

    // Faculty A workflow: skip transition disallowed, rejection feedback validation, reject Alpha
    assert(
      (await facClientA.request(`/api/v1/projects/${projA.id}/review`, { method: 'PATCH', body: { status: 'approved' } })).status === 400,
      'Direct submitted -> approved transition blocked with 400'
    );
    assert(
      (await facClientA.request(`/api/v1/projects/${projA.id}/review`, { method: 'PATCH', body: { status: 'under_review' } })).status === 200,
      'Faculty A moves Project Alpha submitted -> under_review'
    );
    assert(
      (await facClientA.request(`/api/v1/projects/${projA.id}/review`, { method: 'PATCH', body: { status: 'rejected', reviewFeedback: 'short' } })).status === 400,
      'Rejection feedback shorter than 10 chars rejected with 400'
    );
    const rejRes = await facClientA.request(`/api/v1/projects/${projA.id}/review`, {
      method: 'PATCH',
      body: { status: 'rejected', reviewFeedback: 'Please attach complete KiCad schematics and test results.' },
    });
    assert(rejRes.status === 200 && rejRes.json?.data?.project?.status === 'rejected', 'Faculty A rejects Project Alpha with valid feedback');

    // Finalized immutability
    const adminClient = new HttpClient(baseUrl, `admin_${RUN_ID}`);
    assert((await adminClient.login(adminUser.email, 'MissionPass123!')).status === 200, 'Admin login returns 200');
    assert(
      (await adminClient.request(`/api/v1/projects/${projA.id}/review`, { method: 'PATCH', body: { status: 'approved' } })).status === 400,
      'Finalized rejected project cannot transition to approved even by Admin (400)'
    );

    // Approve Project Beta via Admin oversight (global oversight check)
    assert(
      (await adminClient.request(`/api/v1/projects/${projB.id}/review`, { method: 'PATCH', body: { status: 'under_review' } })).status === 200,
      'Admin advances Project Beta submitted -> under_review'
    );
    const appRes = await adminClient.request(`/api/v1/projects/${projB.id}/review`, {
      method: 'PATCH',
      body: { status: 'approved', reviewFeedback: 'Approved after full review.' },
    });
    assert(appRes.status === 200 && appRes.json?.data?.project?.status === 'approved', 'Admin approves Project Beta');

    // Student sees updated statuses
    const mySubsAfter = await studentClient.request('/api/v1/projects/my-submissions?limit=20');
    const subsList = mySubsAfter.json?.data?.submissions || [];
    const subAAfter = subsList.find((p) => p.id === projA.id);
    const subBAfter = subsList.find((p) => p.id === projB.id);
    assert(subAAfter?.status === 'rejected' && Boolean(subAAfter?.reviewFeedback), 'Student sees rejected status and feedback');
    assert(
      subBAfter?.status === 'approved' && subBAfter?.canonicalUrl === `https://ec-lab-pydz.vercel.app/verify/qr/${projB.qrCodeIdentifier}`,
      'Student sees approved status and canonical QR verification URL'
    );

    // -------------------------------------------------------------------------
    // Section C: QR Workflow Validation (Live HTTP + Privacy Boundaries)
    // -------------------------------------------------------------------------
    console.log('\n--- C. QR Verification & Image Generation ---');
    const guestClient = new HttpClient(baseUrl, `guest_${RUN_ID}`);
    assert(
      (await guestClient.request(`/api/v1/projects/${projA.id}/qrcode`)).status === 404,
      'Rejected project QR image endpoint returns 404'
    );
    assert(
      (await guestClient.request(`/api/v1/verify/qr/${projA.qrCodeIdentifier}`)).status === 404,
      'Rejected project public QR verification returns 404'
    );
    assert(
      (await guestClient.request('/api/v1/verify/qr/bad$$format')).status === 400,
      'Malformed QR identifier returns 400'
    );
    assert(
      (await guestClient.request('/api/v1/verify/qr/ECLAB-2026-NONEXIST')).status === 404,
      'Unknown valid QR identifier returns 404'
    );

    const svgRes = await guestClient.request(`/api/v1/projects/${projB.id}/qrcode?format=svg`);
    assert(
      svgRes.status === 200 && /image\/svg\+xml/.test(svgRes.headers['content-type'] || '') && svgRes.rawText.includes('<svg'),
      'Approved project generates valid SVG QR image'
    );
    const pngRes = await guestClient.request(`/api/v1/projects/${projB.id}/qrcode?format=png&download=true`);
    assert(
      pngRes.status === 200 &&
        pngRes.headers['content-type'] === 'image/png' &&
        /attachment;/.test(pngRes.headers['content-disposition'] || '') &&
        pngRes.rawBuffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
      'Approved project generates valid PNG attachment QR image'
    );
    assert(
      (await guestClient.request(`/api/v1/projects/${projB.id}/qrcode?format=exe`)).status === 400,
      'Unsupported QR image format returns 400'
    );

    const verifyRes = await guestClient.request(`/api/v1/verify/qr/${projB.qrCodeIdentifier}`);
    assert(verifyRes.status === 200, 'Approved project public QR verification returns 200');
    assert(
      verifyRes.json?.data?.verification?.verificationMethod === 'QR_REGISTRY_RECORD' &&
        verifyRes.json?.data?.verification?.canonicalUrl === `https://ec-lab-pydz.vercel.app/verify/qr/${projB.qrCodeIdentifier}`,
      'QR verification returns QR_REGISTRY_RECORD and exact canonicalUrl'
    );
    const verifiedProj = verifyRes.json?.data?.project || {};
    assert(
      verifiedProj.privateFiles === undefined &&
        verifiedProj.storageKey === undefined &&
        verifiedProj.nfcTagUrl === undefined &&
        verifiedProj.reviewedBy === undefined,
      'Public QR verification DTO omits all private files, storage keys, NFC URLs, and internal reviewer IDs'
    );
    assert(
      (await guestClient.request(`/api/v1/projects/${projB.id}/files`)).status === 401,
      'Public QR verification does not bypass private files authentication (401)'
    );

    // -------------------------------------------------------------------------
    // Section D: Disposable Application-Level Backup & Recovery Probe (Synthetic)
    // -------------------------------------------------------------------------
    console.log('\n--- D. Disposable Application-Level Backup & Recovery Verification ---');
    const archivePath = path.join(tmpDir, 'synthetic_mission_backup.archive.gz');
    await execFileAsync('mongodump', [
      `--uri=${EPHEMERAL_TEST_URI}`,
      '--gzip',
      `--archive=${archivePath}`,
    ]);
    assert(fs.existsSync(archivePath) && fs.statSync(archivePath).size > 0, 'Synthetic mongodump archive created cleanly');

    createdEphemeralDbs.push(RECOVERY_DB_NAME);
    await execFileAsync('mongorestore', [
      `--uri=mongodb://127.0.0.1:27017`,
      '--gzip',
      `--archive=${archivePath}`,
      `--nsInclude=${EPHEMERAL_DB_NAME}.*`,
      `--nsFrom=${EPHEMERAL_DB_NAME}.*`,
      `--nsTo=${RECOVERY_DB_NAME}.*`,
    ]);

    const nativeClient = mongoose.connection.getClient();
    const srcDb = nativeClient.db(EPHEMERAL_DB_NAME);
    const recDb = nativeClient.db(RECOVERY_DB_NAME);
    const [srcProjCount, recProjCount, srcUserCount, recUserCount, recProjectsIndexes, restoredApproved] =
      await Promise.all([
        srcDb.collection('projects').countDocuments(),
        recDb.collection('projects').countDocuments(),
        srcDb.collection('users').countDocuments(),
        recDb.collection('users').countDocuments(),
        recDb.collection('projects').indexes(),
        recDb.collection('projects').findOne({ qrCodeIdentifier: projB.qrCodeIdentifier, status: 'approved' }),
      ]);

    assert(srcProjCount === recProjCount && srcProjCount === 2, 'Restored disposable recovery DB matches exact project count (2)');
    assert(srcUserCount === recUserCount && srcUserCount === 6, 'Restored disposable recovery DB matches exact user count (6)');
    assert(
      recProjectsIndexes.some((idx) => idx.key?.qrCodeIdentifier === 1 && idx.unique === true),
      'Restored projects collection reproduces unique qrCodeIdentifier index'
    );
    assert(
      Boolean(restoredApproved && restoredApproved.title === projB.title),
      'Restored approved project QR lookup record verified cleanly'
    );

    console.log('\n================================================================');
    console.log(`Isolated E2E Mission Tests: ${passedAssertions}/${totalAssertions} Passed`);
    console.log('================================================================\n');
  } finally {
    const cleanupErrors = [];

    if (server) {
      try {
        server.closeAllConnections?.();
        await new Promise((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      } catch (serverErr) {
        cleanupErrors.push(`HTTP server close error: ${serverErr.message}`);
      }
    }

    const activeClient = mongoose.connection.readyState === 1 ? mongoose.connection.getClient() : null;
    const connectionHost = mongoose.connection.host || '';
    for (const dbName of createdEphemeralDbs) {
      try {
        const targetUri = EPHEMERAL_URI_BY_DB.get(dbName);
        await safeDropEphemeralDb(targetUri, dbName, activeClient, connectionHost);
      } catch (dropErr) {
        cleanupErrors.push(`Ephemeral DB "${dbName}" cleanup error: ${dropErr.message}`);
      }
    }

    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
      } catch (disconnectErr) {
        cleanupErrors.push(`Mongoose disconnect error: ${disconnectErr.message}`);
      }
    }

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (rmErr) {
      cleanupErrors.push(`Temporary directory cleanup error: ${rmErr.message}`);
    }

    if (cleanupErrors.length > 0) {
      throw new Error(`[CLEANUP FAILURE] ${cleanupErrors.join('; ')}`);
    }
  }
}

runTests()
  .then(() => {
    console.log('✅ ALL ISOLATED E2E WORKFLOW TESTS PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ ISOLATED E2E WORKFLOW TESTS FAILED:', err);
    process.exit(1);
  });

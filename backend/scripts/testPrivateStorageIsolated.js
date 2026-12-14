/**
 * EC LAB — Strictly Isolated Private File Storage & Upload Hardening Regression Suite
 *
 * Safe isolated replacement for legacy `testPhase7BPrivateStorage.js`:
 * - NEVER loads `.env` (`dotenv.config()` omitted by design).
 * - Strictly sets NODE_ENV='test', AWS_S3_MOCK='true', PHASE7B2A_REAL_S3_TEST='false'.
 * - Uses only a uniquely prefixed loopback database (`eclab_p7b_isolated_test_<timestamp>_<hex>`).
 * - Runs validateTestMongoUri() and preflight DB collision check BEFORE dynamic app/model imports.
 * - Starts an in-process HTTP server on 127.0.0.1:0 so concurrency-slot checks (`getActiveUploadsCount`)
 *   measure the exact server handling requests.
 * - Never executes collection-wide `deleteMany({})`; drops ONLY its own ephemeral DB via `safeDropEphemeralDb`.
 */

import crypto from 'crypto';
import http from 'http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_DB_NAME = `eclab_p7b_isolated_test_${RUN_ID}`;
const EPHEMERAL_TEST_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_DB_NAME}`;

const ALLOWED_EPHEMERAL_DB_REGEX = /^eclab_p7b_isolated_test_[0-9]+_[0-9a-f]{8}$/;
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

function assertSafeEphemeralDbName(dbName) {
  if (!dbName || typeof dbName !== 'string') {
    throw new Error('[SAFETY ABORT] Ephemeral database name must be a non-empty string.');
  }
  const normalized = dbName.trim().toLowerCase();
  if (RESERVED_DB_BLOCKLIST.has(normalized)) {
    throw new Error(`[SAFETY ABORT] Refusing operation against reserved database "${dbName}".`);
  }
  if (!ALLOWED_EPHEMERAL_DB_REGEX.test(dbName)) {
    throw new Error(`[SAFETY ABORT] Database name "${dbName}" failed strict ephemeral regex check.`);
  }
}

function assertLoopbackHost(host) {
  const cleanHost = typeof host === 'string' ? host.trim().toLowerCase() : '';
  if (!ALLOWED_LOOPBACK_HOSTS.has(cleanHost)) {
    throw new Error(`[SAFETY ABORT] Non-loopback MongoDB host prohibited: "${host}".`);
  }
}

assertSafeEphemeralDbName(EPHEMERAL_DB_NAME);

process.env.NODE_ENV = 'test';
process.env.AWS_S3_MOCK = 'true';
process.env.PHASE7B2A_REAL_S3_TEST = 'false';
process.env.MONGODB_URI = EPHEMERAL_TEST_URI;
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');

const { default: connectDB, validateTestMongoUri } = await import('../src/config/db.js');
validateTestMongoUri(EPHEMERAL_TEST_URI);

const { MongoClient } = mongoose.mongo;

function assertUriMatchesDbName(uri, expectedDbName) {
  assertSafeEphemeralDbName(expectedDbName);
  const parsed = new URL(uri.replace(/^mongodb:\/\//, 'http://'));
  assertLoopbackHost(parsed.hostname);
  const uriDbName = decodeURIComponent((parsed.pathname || '').replace(/^\/+/, '').split('?')[0]).trim();
  if (!uriDbName || uriDbName !== expectedDbName || expectedDbName !== EPHEMERAL_DB_NAME) {
    throw new Error(
      `[SAFETY ABORT] Cleanup DB mismatch: expected "${EPHEMERAL_DB_NAME}", target "${expectedDbName}", URI DB "${uriDbName}".`
    );
  }
}

async function preflightDatabaseCollision(uri, targetDbName) {
  assertUriMatchesDbName(uri, targetDbName);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const { databases } = await client.db('admin').admin().listDatabases();
    const existingNames = new Set((databases || []).map((d) => String(d.name).toLowerCase()));
    if (existingNames.has(targetDbName.toLowerCase())) {
      throw new Error(
        `[TARGET_DB_COLLISION] Ephemeral database "${targetDbName}" already exists; aborting fail-closed.`
      );
    }
  } finally {
    await client.close();
  }
}

async function safeDropEphemeralDb(uri, targetDbName) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(`[SAFETY ABORT] Refusing dropDatabase outside NODE_ENV="test".`);
  }
  assertUriMatchesDbName(uri, targetDbName);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    await client.db(targetDbName).dropDatabase();
  } finally {
    await client.close();
  }
}

const { default: User } = await import('../src/models/User.js');
const { default: Project } = await import('../src/models/Project.js');
const { default: ProjectAccess } = await import('../src/models/ProjectAccess.js');
const { getActiveUploadsCount, resetActiveUploadsCount } = await import(
  '../src/middlewares/fileUploadMiddleware.js'
);
const { default: app } = await import('../src/app.js');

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

class IsolatedHttpClient {
  constructor(baseUrl, name) {
    this.baseUrl = baseUrl;
    this.name = name;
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
      if (val === '') {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, val);
      }
    }
  }

  getCookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(path, options = {}) {
    const url = new URL(path, this.baseUrl);
    const headers = {
      'x-test-client-id': `${this.name}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ...options.headers,
    };

    const cookieHeader = this.getCookieHeader();
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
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
  const boundary = `----IsolatedBoundary${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`)
    );
  }

  if (file) {
    const filename = file.filename || 'test.pdf';
    const contentType = file.contentType || 'application/pdf';
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldname || 'file'}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
      )
    );
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n'));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

const SAMPLE_VALID_PDF = Buffer.from(
  '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\nxref\n0 4\n0000000000 65535 f\n0000000010 00000 n\n0000000060 00000 n\n0000000120 00000 n\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n175\n%%EOF'
);
const SAMPLE_POLYGLOT_EXE_AS_PDF = Buffer.from(
  'MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00Executable disguised as PDF'
);
const SAMPLE_VALID_CSV = Buffer.from(
  'Designator,PartNumber,Quantity,Footprint\nR1,10k_0805,1,R0805\nU1,ESP32-WROOM-32,1,MODULE_ESP32\n'
);
const SAMPLE_MALICIOUS_SCRIPT_TXT = Buffer.from(
  'telemetry header\n<script>alert("XSS")</script>\n'
);
const SAMPLE_NULL_BYTE_TEXT = Buffer.from('Normal header\x00binary payload\x00footer');

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Isolated Phase 7B Private Storage Security Suite');
  console.log(`Target Ephemeral Local DB: ${EPHEMERAL_DB_NAME}`);
  console.log('================================================================\n');

  let server = null;
  let shouldDropEphemeralDb = false;

  try {
    await preflightDatabaseCollision(EPHEMERAL_TEST_URI, EPHEMERAL_DB_NAME);
    assert(true, 'Preflight check confirmed ephemeral DB does not pre-exist on 127.0.0.1:27017');

    // Only authorize cleanup drop once collision preflight passes and setup touches the target DB
    shouldDropEphemeralDb = true;
    await connectDB();
    await Promise.all([User.init(), Project.init(), ProjectAccess.init()]);
    resetActiveUploadsCount();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Verify test-server handshake on the live in-process server
    const handshakeClient = new IsolatedHttpClient(baseUrl, 'handshake');
    const hsRes = await handshakeClient.request('/api/v1/test-server/handshake');
    assert(
      hsRes.status === 200 &&
        hsRes.data?.data?.environment === 'test' &&
        hsRes.data?.data?.databaseMode === 'local_isolated' &&
        hsRes.data?.data?.s3Mode === 'mock',
      'In-process server handshake confirms environment=test, local_isolated DB, and s3Mode=mock'
    );

    const passwordHash = await bcrypt.hash('StrongPass123!', 10);
    const [ownerUser, teamUser, facultyUser, externalStudent, adminUser] = await User.create([
      {
        name: 'Isolated Owner Student',
        email: 'p7b_iso_owner@eclab.test',
        passwordHash,
        role: 'student',
        rollNumber: 'ISO7B001',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'Isolated Team Member',
        email: 'p7b_iso_team@eclab.test',
        passwordHash,
        role: 'student',
        rollNumber: 'ISO7B002',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'Isolated Faculty Guide',
        email: 'p7b_iso_faculty@eclab.test',
        passwordHash,
        role: 'faculty',
        facultyId: 'FAC-ISO-7B',
        designation: 'Associate Professor',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'Isolated External Student',
        email: 'p7b_iso_external@eclab.test',
        passwordHash,
        role: 'student',
        rollNumber: 'ISO7B003',
        department: 'Electronics & Communication Engineering',
        isActive: true,
      },
      {
        name: 'Isolated Admin User',
        email: 'p7b_iso_admin@eclab.test',
        passwordHash,
        role: 'admin',
        designation: 'System Administrator',
        department: 'Administration',
        isActive: true,
      },
    ]);

    const testProject = await Project.create({
      title: 'Isolated Phase 7B Test: Wideband GaN Inverter',
      slug: `p7b-iso-gan-${RUN_ID}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Power Electronics Laboratory',
      qrCodeIdentifier: `ECLAB-P7B-${RUN_ID.slice(-6)}`,
      summary: 'High-efficiency GaN inverter schematic test fixture.',
      abstract: 'Isolated Phase 7B security verification fixture project.',
      category: 'Power Electronics & Renewable Energy',
      submittedBy: ownerUser._id,
      teamMembers: [
        {
          user: teamUser._id,
          name: teamUser.name,
          rollNumber: teamUser.rollNumber,
          contribution: 'PCB Layout & Thermal Simulation',
        },
      ],
      facultyGuides: [
        {
          faculty: facultyUser._id,
          name: facultyUser.name,
          designation: facultyUser.designation,
          department: facultyUser.department,
        },
      ],
      status: 'approved',
      privateFiles: [],
    });

    const clientOwner = new IsolatedHttpClient(baseUrl, 'owner');
    const clientTeam = new IsolatedHttpClient(baseUrl, 'team');
    const clientFaculty = new IsolatedHttpClient(baseUrl, 'faculty');
    const clientExternal = new IsolatedHttpClient(baseUrl, 'external');
    const clientAdmin = new IsolatedHttpClient(baseUrl, 'admin');
    const clientGuest = new IsolatedHttpClient(baseUrl, 'guest');

    await Promise.all([
      clientOwner.login(ownerUser.email, 'StrongPass123!'),
      clientTeam.login(teamUser.email, 'StrongPass123!'),
      clientFaculty.login(facultyUser.email, 'StrongPass123!'),
      clientExternal.login(externalStudent.email, 'StrongPass123!'),
      clientAdmin.login(adminUser.email, 'StrongPass123!'),
    ]);

    const validPdfPayload = createMultipartPayload(
      { title: 'Circuit Schematic', fileType: 'circuit_schematic' },
      { content: SAMPLE_VALID_PDF, filename: 'schematic.pdf', contentType: 'application/pdf' }
    );

    // 1. Upload AuthZ boundaries (pre-Multer)
    const extUpload = await clientExternal.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(extUpload.status === 403, 'External student rejected with 403 before Multer upload parsing');

    const facUpload = await clientFaculty.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(facUpload.status === 403, 'Assigned faculty guide rejected with 403 on file upload');

    const invalidIdUpload = await clientOwner.request('/api/v1/projects/invalid-project-id/files', {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(
      invalidIdUpload.status === 400 && invalidIdUpload.data?.message === 'Invalid project ID',
      'Malformed project ID returns 400 Invalid project ID before Multer'
    );

    const nonexistentUpload = await clientOwner.request(
      `/api/v1/projects/${new mongoose.Types.ObjectId()}/files`,
      {
        method: 'POST',
        headers: { 'Content-Type': validPdfPayload.contentType },
        body: validPdfPayload.body,
      }
    );
    assert(nonexistentUpload.status === 404, 'Nonexistent project returns 404 before Multer');

    // 2. Owner, Team Member, Admin uploads + CSV validation
    const ownerUpload = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(
      ownerUpload.status === 201 &&
        Boolean(ownerUpload.data?.data?.file?.id) &&
        ownerUpload.data?.data?.file?.storageKey === undefined,
      'Project owner uploads private PDF (201) without exposing storageKey'
    );
    const uploadedFileId = ownerUpload.data.data.file.id;

    const teamPayload = createMultipartPayload(
      { title: 'PCB Layout Gerber', fileType: 'pcb_layout' },
      { content: SAMPLE_VALID_PDF, filename: 'pcb_layout.pdf', contentType: 'application/pdf' }
    );
    const teamUploadValid = await clientTeam.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': teamPayload.contentType },
      body: teamPayload.body,
    });
    assert(
      teamUploadValid.status === 201,
      'Assigned team member uploads private file cleanly (201)'
    );

    const csvPayload = createMultipartPayload(
      { title: 'Admin Bill of Materials', fileType: 'bill_of_materials' },
      { content: SAMPLE_VALID_CSV, filename: 'admin_bom.csv', contentType: 'text/csv' }
    );
    const adminUpload = await clientAdmin.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': csvPayload.contentType },
      body: csvPayload.body,
    });
    assert(adminUpload.status === 201, 'Administrator uploads clean CSV Bill of Materials (201)');

    // 3. Concurrency limit (max 2) + 429 + slot releases on success/error/disconnect
    const delayPayload = createMultipartPayload(
      { title: 'Concurrent File', fileType: 'other' },
      { content: SAMPLE_VALID_PDF, filename: 'concurrent.pdf', contentType: 'application/pdf' }
    );
    const p1 = clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': delayPayload.contentType, 'x-test-simulate-delay-ms': '350' },
      body: delayPayload.body,
    });
    await new Promise((r) => setTimeout(r, 60));

    const p2 = clientTeam.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': delayPayload.contentType, 'x-test-simulate-delay-ms': '350' },
      body: delayPayload.body,
    });
    await new Promise((r) => setTimeout(r, 60));

    const thirdUpload = await clientAdmin.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    const [res1, res2] = await Promise.all([p1, p2]);
    assert(
      res1.status === 201 && res2.status === 201 && thirdUpload.status === 429,
      'Concurrent upload limiter allows 2 simultaneous uploads (201) and rejects 3rd (429)'
    );

    // Oversized file slot release
    const oversizedPayload = createMultipartPayload(
      { title: 'Oversized Gerber', fileType: 'gerber_archive' },
      { content: Buffer.alloc(52428800 + 1024, 0), filename: 'huge.zip', contentType: 'application/zip' }
    );
    const oversizedRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': oversizedPayload.contentType },
      body: oversizedPayload.body,
    });
    assert(oversizedRes.status === 400, 'File exceeding 50 MB limit is rejected with 400');

    // Simulated S3 & DB failure slot release
    const s3FailRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType, 'x-test-simulate-s3-failure': 'true' },
      body: validPdfPayload.body,
    });
    const dbFailRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType, 'x-test-simulate-db-failure': 'true' },
      body: validPdfPayload.body,
    });
    assert(
      s3FailRes.status === 500 && dbFailRes.status === 500,
      'Simulated S3 and DB upload failures return 500 with cleanup'
    );

    // Client socket abort slot release
    await new Promise((resolve) => {
      const url = new URL(`/api/v1/projects/${testProject._id}/files`, baseUrl);
      const req = http.request(url, {
        method: 'POST',
        headers: {
          Cookie: clientOwner.getCookieHeader(),
          'x-csrf-token': clientOwner.csrfToken,
          'Content-Type': validPdfPayload.contentType,
          'x-test-client-id': `abort_probe_${Date.now()}`,
        },
      });
      req.on('error', () => {});
      req.write(validPdfPayload.body.slice(0, 100));
      setTimeout(() => {
        req.destroy();
        setTimeout(resolve, 120);
      }, 50);
    });

    const postRecoveryUpload = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(
      postRecoveryUpload.status === 201 && getActiveUploadsCount() === 0,
      'Upload concurrency slots release cleanly after Multer/S3/DB failures and socket abort (activeUploadsCount === 0)'
    );

    // 4. Guest, CSRF, Dangerous files, Magic-byte polyglots, Script/Null-byte text
    const guestPost = await clientGuest.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
    });
    assert(guestPost.status === 401, 'Unauthenticated upload attempt rejected (401)');

    const noCsrfRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      csrfToken: '',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    assert(noCsrfRes.status === 403, 'Missing CSRF token on upload rejected (403)');

    const exePayload = createMultipartPayload(
      { title: 'Executable', fileType: 'other' },
      { content: Buffer.from('MZ binary'), filename: 'flash.exe', contentType: 'application/x-msdownload' }
    );
    const polyglotPayload = createMultipartPayload(
      { title: 'Disguised Polyglot', fileType: 'full_technical_report' },
      { content: SAMPLE_POLYGLOT_EXE_AS_PDF, filename: 'fake.pdf', contentType: 'application/pdf' }
    );
    const scriptTxtPayload = createMultipartPayload(
      { title: 'XSS Text', fileType: 'other' },
      { content: SAMPLE_MALICIOUS_SCRIPT_TXT, filename: 'notes.txt', contentType: 'text/plain' }
    );
    const nullBytePayload = createMultipartPayload(
      { title: 'Null Byte Text', fileType: 'other' },
      { content: SAMPLE_NULL_BYTE_TEXT, filename: 'nullbytes.txt', contentType: 'text/plain' }
    );

    const [exeRes, polyRes, scriptRes, nullRes] = await Promise.all([
      clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': exePayload.contentType },
        body: exePayload.body,
      }),
      clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': polyglotPayload.contentType },
        body: polyglotPayload.body,
      }),
      clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': scriptTxtPayload.contentType },
        body: scriptTxtPayload.body,
      }),
      clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': nullBytePayload.contentType },
        body: nullBytePayload.body,
      }),
    ]);

    assert(
      exeRes.status === 400 &&
        polyRes.status === 400 &&
        scriptRes.status === 400 &&
        nullRes.status === 400,
      'Rejects disallowed extensions (.exe), magic-byte polyglots, script tags, and null-byte text uploads (400)'
    );

    // 5. File listing, level separation, presigned download, and deletion
    const listRes = await clientFaculty.request(`/api/v1/projects/${testProject._id}/files`);
    assert(
      listRes.status === 200 &&
        Array.isArray(listRes.data?.data?.files) &&
        listRes.data.data.files.every((f) => f.storageKey === undefined),
      'Assigned faculty lists private documents cleanly with zero storageKey leakage'
    );

    const viewGrant = await ProjectAccess.create({
      project: testProject._id,
      user: externalStudent._id,
      accessLevel: 'view_private_docs',
      status: 'approved',
      purpose: 'Architecture inspection',
      decidedBy: facultyUser._id,
      decidedAt: new Date(),
    });

    const viewOnlyDownload = await clientExternal.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assert(
      viewOnlyDownload.status === 403,
      'Grantee with view_private_docs is blocked from file download (403)'
    );

    await ProjectAccess.updateOne(
      { _id: viewGrant._id },
      { $set: { accessLevel: 'download_schematics_and_code' } }
    );
    const fullGrantDownload = await clientExternal.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assert(
      fullGrantDownload.status === 200 &&
        typeof fullGrantDownload.data?.data?.downloadUrl === 'string' &&
        fullGrantDownload.data.data.expiresInSeconds === 300 &&
        fullGrantDownload.data.data.file?.storageKey === undefined,
      'Grantee with download_schematics_and_code obtains 300s presigned download URL without storageKey'
    );

    const delRes = await clientOwner.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}`,
      { method: 'DELETE' }
    );
    const postDelDownload = await clientOwner.request(
      `/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`
    );
    assert(
      delRes.status === 200 && postDelDownload.status === 404,
      'Owner deletes uploaded private file (200) and subsequent download returns 404'
    );

    console.log('\n================================================================');
    console.log(`Isolated Phase 7B Private Storage Summary: ${passedAssertions}/${totalAssertions} passed.`);
    console.log('================================================================');
  } finally {
    const cleanupErrors = [];
    resetActiveUploadsCount();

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

    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
      } catch (disconnectErr) {
        cleanupErrors.push(`Mongoose disconnect error: ${disconnectErr.message}`);
      }
    }

    if (shouldDropEphemeralDb) {
      try {
        await safeDropEphemeralDb(EPHEMERAL_TEST_URI, EPHEMERAL_DB_NAME);
      } catch (dropErr) {
        cleanupErrors.push(`Ephemeral DB cleanup error: ${dropErr.message}`);
      }
    }

    if (cleanupErrors.length > 0) {
      throw new Error(`[CLEANUP FAILURE] ${cleanupErrors.join('; ')}`);
    }
  }
}

runTests().catch((err) => {
  console.error('\n❌ Isolated Phase 7B Private Storage Suite Failed:', err.message);
  process.exit(1);
});

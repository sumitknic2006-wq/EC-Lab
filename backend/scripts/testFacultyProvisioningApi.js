/**
 * EC LAB — Phase 2 Step 2: Isolated Admin Faculty Provisioning & Directory API Security Suite
 *
 * Isolation Guarantees:
 * - Explicitly sets NODE_ENV='test' and an isolated local MONGODB_URI BEFORE importing app/db modules
 *   so backend/.env MongoDB URIs are NEVER used.
 * - Verifies DB isolation via validateTestMongoUri() targeting 127.0.0.1:27017 with an ephemeral
 *   `eclab_faculty_api_test_*` database.
 * - Drops ONLY its own ephemeral local test database in `finally`.
 */

import crypto from 'crypto';
import http from 'http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_DB_NAME = `eclab_faculty_api_test_${RUN_ID}`;
const EPHEMERAL_TEST_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_DB_NAME}`;

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = EPHEMERAL_TEST_URI;
process.env.SESSION_SECRET = 'isolated_test_session_secret_minimum_32_characters_long_12345';

const { default: connectDB, validateTestMongoUri } = await import('../src/config/db.js');
const { default: User } = await import('../src/models/User.js');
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

class CookieHttpClient {
  constructor(baseUrl, clientId) {
    this.baseUrl = baseUrl;
    this.clientId = clientId;
    this.cookies = new Map();
    this.csrfToken = null;
  }

  async request(path, { method = 'GET', body = null, csrfToken = undefined } = {}) {
    const url = new URL(path, this.baseUrl);
    const headers = {
      'x-test-client-id': this.clientId,
    };

    if (this.cookies.size > 0) {
      headers.Cookie = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    let payload = null;
    if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const tokenToSend = csrfToken === undefined ? this.csrfToken : csrfToken;
    if (tokenToSend && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
      headers['x-csrf-token'] = tokenToSend;
    }

    return new Promise((resolve, reject) => {
      const req = http.request(url, { method, headers }, (res) => {
        const setCookie = res.headers['set-cookie'];
        if (Array.isArray(setCookie)) {
          for (const raw of setCookie) {
            const pair = raw.split(';')[0];
            const eqIdx = pair.indexOf('=');
            if (eqIdx > 0) {
              const name = pair.slice(0, eqIdx).trim();
              const val = pair.slice(eqIdx + 1).trim();
              if (val === '') {
                this.cookies.delete(name);
              } else {
                this.cookies.set(name, val);
              }
            }
          }
        }

        let rawData = '';
        res.on('data', (chunk) => {
          rawData += chunk;
        });
        res.on('end', () => {
          let json = {};
          try {
            json = rawData ? JSON.parse(rawData) : {};
          } catch {
            json = { raw: rawData };
          }
          if (json?.data?.csrfToken) {
            this.csrfToken = json.data.csrfToken;
          }
          resolve({ status: res.statusCode, body: json });
        });
      });

      req.on('error', reject);
      if (payload !== null) {
        req.write(payload);
      }
      req.end();
    });
  }

  async ensureCsrf() {
    const res = await this.request('/api/v1/auth/csrf-token', { method: 'GET' });
    this.csrfToken = res.body?.data?.csrfToken || null;
    return this.csrfToken;
  }

  async login(email, password) {
    await this.ensureCsrf();
    return this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 2 Step 2: Faculty Provisioning & Directory Tests');
  console.log(`Target Ephemeral Local DB: ${EPHEMERAL_DB_NAME}`);
  console.log('================================================================\n');

  validateTestMongoUri(EPHEMERAL_TEST_URI);
  await connectDB();

  // Ensure sparse/partial unique indexes are ready before duplicate-key tests
  await User.init();

  let server = null;
  try {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Seed isolated test accounts: 1 primary Admin, 1 secondary Admin, 1 Student
    const seedPasswordHash = await bcrypt.hash('SeedPass123', 12);
    const [adminOne, adminTwo, studentOne] = await User.create([
      {
        name: 'Primary Institutional Admin',
        email: 'admin.primary@eclab.edu',
        passwordHash: seedPasswordHash,
        role: 'admin',
        department: 'Administration',
        designation: 'System Administrator',
        isActive: true,
      },
      {
        name: 'Secondary Institutional Admin',
        email: 'admin.secondary@eclab.edu',
        passwordHash: seedPasswordHash,
        role: 'admin',
        department: 'Administration',
        designation: 'Laboratory Director',
        isActive: true,
      },
      {
        name: 'Test Student',
        email: 'student.one@eclab.edu',
        passwordHash: seedPasswordHash,
        role: 'student',
        department: 'Electronics & Communication Engineering',
        rollNumber: 'ECE2026001',
        isActive: true,
      },
    ]);

    const guestClient = new CookieHttpClient(baseUrl, 'guest-client');
    const studentClient = new CookieHttpClient(baseUrl, 'student-client');
    const adminClient = new CookieHttpClient(baseUrl, 'admin-client');
    const facultyClient = new CookieHttpClient(baseUrl, 'faculty-client');

    const studentLogin = await studentClient.login('student.one@eclab.edu', 'SeedPass123');
    assert(studentLogin.status === 200, 'Seeded student authenticated successfully');

    const adminLogin = await adminClient.login('admin.primary@eclab.edu', 'SeedPass123');
    assert(adminLogin.status === 200, 'Seeded admin authenticated successfully');

    // -------------------------------------------------------------------------
    // 1. Unauthenticated Requests Return 401
    // -------------------------------------------------------------------------
    console.log('\n--- 1. Authentication Boundaries (401 Unauthenticated) ---');
    const unauthPost = await guestClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: { name: 'Dr. Test' },
    });
    assert(unauthPost.status === 401, 'POST /api/v1/admin/faculty rejects guest with 401');

    const unauthList = await guestClient.request('/api/v1/admin/faculty');
    assert(unauthList.status === 401, 'GET /api/v1/admin/faculty rejects guest with 401');

    const unauthPatch = await guestClient.request(`/api/v1/admin/faculty/${adminTwo._id}`, {
      method: 'PATCH',
      body: { name: 'Attempt' },
    });
    assert(unauthPatch.status === 401, 'PATCH /api/v1/admin/faculty/:id rejects guest with 401');

    const unauthDir = await guestClient.request('/api/v1/faculty/directory');
    assert(unauthDir.status === 401, 'GET /api/v1/faculty/directory rejects guest with 401');

    // -------------------------------------------------------------------------
    // 2. Role Boundaries (Student Returns 403 on Admin APIs) & CSRF
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Student Authorization Boundaries (403) & CSRF ---');
    const studentPost = await studentClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Unauthorized Faculty',
        email: 'unauth.fac@eclab.edu',
        facultyId: 'FAC-9999',
        department: 'ECE',
        designation: 'Professor',
        password: 'FacultyPass123',
      },
    });
    assert(studentPost.status === 403, 'Student cannot POST /api/v1/admin/faculty (403)');

    const studentList = await studentClient.request('/api/v1/admin/faculty');
    assert(studentList.status === 403, 'Student cannot GET /api/v1/admin/faculty (403)');

    const studentPatch = await studentClient.request(`/api/v1/admin/faculty/${adminTwo._id}`, {
      method: 'PATCH',
      body: { isActive: false },
    });
    assert(studentPatch.status === 403, 'Student cannot PATCH /api/v1/admin/faculty/:id (403)');

    const noCsrfCreate = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      csrfToken: null,
      body: {
        name: 'No CSRF Faculty',
        email: 'nocsrf@eclab.edu',
        facultyId: 'FAC-NOCSRF',
        department: 'Electronics & Communication Engineering',
        designation: 'Professor',
        password: 'FacultyPass123',
      },
    });
    assert(noCsrfCreate.status === 403, 'POST /api/v1/admin/faculty enforces CSRF token (403 when omitted)');

    const badCsrfCreate = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      csrfToken: '0'.repeat(64),
      body: { name: 'Bad CSRF' },
    });
    assert(badCsrfCreate.status === 403, 'POST /api/v1/admin/faculty rejects invalid CSRF token (403)');

    // -------------------------------------------------------------------------
    // 3. Admin Faculty Creation, Validation, Bcrypt-12 & Role Tampering Defense
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Admin Faculty Provisioning & Validation ---');
    const createRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Dr. Aniket Tiwari',
        email: '  Aniket.Tiwari@ECLab.Edu ',
        facultyId: '  fac-ec-101 ',
        department: 'Electronics & Communication Engineering',
        designation: 'Associate Professor',
        password: 'FacultyPassword123',
        isActive: false, // server must ignore and force isActive: true
      },
    });
    assert(createRes.status === 201, 'Admin successfully provisions Faculty account (201)');
    const createdFaculty = createRes.body?.data?.faculty;
    assert(
      createdFaculty &&
        createdFaculty.role === 'faculty' &&
        createdFaculty.isActive === true &&
        createdFaculty.email === 'aniket.tiwari@eclab.edu' &&
        createdFaculty.facultyId === 'FAC-EC-101' &&
        createdFaculty.designation === 'Associate Professor' &&
        createdFaculty.passwordHash === undefined,
      'Created Faculty DTO normalizes email/facultyId, forces role/isActive, and omits passwordHash'
    );

    // Verify stored MongoDB record & bcrypt cost 12 hash
    const dbFaculty = await User.findById(createdFaculty.id).select('+passwordHash').lean();
    assert(
      dbFaculty &&
        dbFaculty.role === 'faculty' &&
        dbFaculty.isActive === true &&
        dbFaculty.passwordHash !== 'FacultyPassword123' &&
        bcrypt.getRounds(dbFaculty.passwordHash) === 12 &&
        (await bcrypt.compare('FacultyPassword123', dbFaculty.passwordHash)),
      'Stored Faculty password uses bcrypt cost 12 hash and never stores plaintext'
    );

    // Provision a second Faculty (to remain active when first is deactivated)
    const createRes2 = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Prof. Meera Rao',
        email: 'meera.rao@eclab.edu',
        facultyId: 'FAC-EC-102',
        department: 'VLSI Design',
        designation: 'Assistant Professor',
        password: 'FacultyPassword123',
      },
    });
    assert(createRes2.status === 201, 'Admin provisions second active Faculty account (201)');
    const secondFaculty = createRes2.body.data.faculty;

    // Role tampering attempt (client-supplied role: 'admin')
    const roleTamperRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Sneaky Admin Attempt',
        email: 'sneaky.admin@eclab.edu',
        facultyId: 'FAC-EC-999',
        department: 'ECE',
        designation: 'Professor',
        password: 'FacultyPassword123',
        role: 'admin',
      },
    });
    assert(
      roleTamperRes.status === 400,
      'Client-supplied role: "admin" is rejected (400) and cannot create an Admin'
    );
    const adminCountAfterTamper = await User.countDocuments({ role: 'admin' });
    assert(adminCountAfterTamper === 2, 'No additional Admin account exists in database');

    // Duplicate email
    const dupEmailRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Duplicate Email User',
        email: 'ANIKET.TIWARI@eclab.edu',
        facultyId: 'FAC-EC-777',
        department: 'ECE',
        designation: 'Professor',
        password: 'FacultyPassword123',
      },
    });
    assert(dupEmailRes.status === 409, 'Duplicate email returns 409 conflict');

    // Duplicate Faculty ID (case/whitespace variant)
    const dupIdRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Duplicate Id User',
        email: 'unique.user@eclab.edu',
        facultyId: 'fac-ec-101',
        department: 'ECE',
        designation: 'Professor',
        password: 'FacultyPassword123',
      },
    });
    assert(dupIdRes.status === 409, 'Duplicate Faculty ID returns 409 conflict');

    // Missing/invalid fields rejected
    const badIdRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Bad ID Faculty',
        email: 'badid@eclab.edu',
        facultyId: 'x!',
        department: 'ECE',
        designation: 'Professor',
        password: 'FacultyPassword123',
      },
    });
    assert(badIdRes.status === 400, 'Invalid/too-short Faculty ID is rejected (400)');

    const missingDesigRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Missing Designation',
        email: 'nodesig@eclab.edu',
        facultyId: 'FAC-NODSG',
        department: 'ECE',
        password: 'FacultyPassword123',
      },
    });
    assert(missingDesigRes.status === 400, 'Missing designation is rejected (400)');

    const weakPwdRes = await adminClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'Weak Pwd',
        email: 'weakpwd@eclab.edu',
        facultyId: 'FAC-WEAK',
        department: 'ECE',
        designation: 'Professor',
        password: 'weak',
      },
    });
    assert(weakPwdRes.status === 400, 'Weak password is rejected (400)');

    // -------------------------------------------------------------------------
    // 4. Faculty Authentication & Role Blocking on Admin Endpoints
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Faculty Role Boundaries (403) ---');
    const facLoginRes = await facultyClient.login('aniket.tiwari@eclab.edu', 'FacultyPassword123');
    assert(facLoginRes.status === 200, 'Provisioned active Faculty can log in cleanly');

    const facPostAdmin = await facultyClient.request('/api/v1/admin/faculty', {
      method: 'POST',
      body: {
        name: 'By Faculty',
        email: 'byfac@eclab.edu',
        facultyId: 'FAC-BYFAC',
        department: 'ECE',
        designation: 'Lecturer',
        password: 'FacultyPassword123',
      },
    });
    assert(facPostAdmin.status === 403, 'Faculty cannot POST /api/v1/admin/faculty (403)');

    const facListAdmin = await facultyClient.request('/api/v1/admin/faculty');
    assert(facListAdmin.status === 403, 'Faculty cannot GET /api/v1/admin/faculty (403)');

    const facPatchAdmin = await facultyClient.request(`/api/v1/admin/faculty/${secondFaculty.id}`, {
      method: 'PATCH',
      body: { designation: 'Director' },
    });
    assert(facPatchAdmin.status === 403, 'Faculty cannot PATCH /api/v1/admin/faculty/:id (403)');

    // -------------------------------------------------------------------------
    // 5. Faculty Update, Non-Faculty Protection, Deactivation & Auth Blocking
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Admin Update, Deactivation, Non-Faculty Guard & Login Block ---');
    const noCsrfPatch = await adminClient.request(`/api/v1/admin/faculty/${createdFaculty.id}`, {
      method: 'PATCH',
      csrfToken: null,
      body: { designation: 'Professor' },
    });
    assert(noCsrfPatch.status === 403, 'PATCH /api/v1/admin/faculty/:id enforces CSRF token (403)');

    const badObjIdPatch = await adminClient.request('/api/v1/admin/faculty/not-an-objectid', {
      method: 'PATCH',
      body: { designation: 'Professor' },
    });
    assert(badObjIdPatch.status === 400, 'PATCH rejects malformed ObjectId (400)');

    const selfTargetPatch = await adminClient.request(`/api/v1/admin/faculty/${adminOne._id}`, {
      method: 'PATCH',
      body: { isActive: false },
    });
    assert(selfTargetPatch.status === 403, 'Admin cannot self-target via Faculty update API (403)');

    const otherAdminPatch = await adminClient.request(`/api/v1/admin/faculty/${adminTwo._id}`, {
      method: 'PATCH',
      body: { name: 'Modified Other Admin', isActive: false },
    });
    assert(
      otherAdminPatch.status === 403,
      'Admin cannot modify or deactivate another Admin through Faculty API (403)'
    );

    const studentTargetPatch = await adminClient.request(`/api/v1/admin/faculty/${studentOne._id}`, {
      method: 'PATCH',
      body: { designation: 'Professor' },
    });
    assert(studentTargetPatch.status === 403, 'Admin cannot modify a Student via Faculty API (403)');

    const roleUpdatePatch = await adminClient.request(`/api/v1/admin/faculty/${createdFaculty.id}`, {
      method: 'PATCH',
      body: { role: 'admin' },
    });
    assert(roleUpdatePatch.status === 403, 'Role modification is prohibited on Faculty PATCH (403)');

    const pwdUpdatePatch = await adminClient.request(`/api/v1/admin/faculty/${createdFaculty.id}`, {
      method: 'PATCH',
      body: { password: 'NewPassword123' },
    });
    assert(pwdUpdatePatch.status === 400, 'Password update is rejected on Faculty PATCH (400)');

    // Valid update + deactivation
    const deactivateRes = await adminClient.request(`/api/v1/admin/faculty/${createdFaculty.id}`, {
      method: 'PATCH',
      body: {
        designation: 'Senior Associate Professor',
        isActive: false,
      },
    });
    assert(
      deactivateRes.status === 200 &&
        deactivateRes.body?.data?.faculty?.isActive === false &&
        deactivateRes.body?.data?.faculty?.designation === 'Senior Associate Professor',
      'Admin successfully updates Faculty designation and deactivates account'
    );

    // Existing session for deactivated faculty is immediately blocked by requireAuth
    const deactivatedMeRes = await facultyClient.request('/api/v1/auth/me');
    assert(
      deactivatedMeRes.status === 401,
      'Existing session of deactivated Faculty is invalidated immediately (401)'
    );

    // Fresh login attempt by deactivated faculty fails
    const deactivatedLoginClient = new CookieHttpClient(baseUrl, 'deactivated-fac-client');
    const deactivatedLoginRes = await deactivatedLoginClient.login(
      'aniket.tiwari@eclab.edu',
      'FacultyPassword123'
    );
    assert(
      deactivatedLoginRes.status === 401,
      'Deactivated Faculty cannot authenticate through POST /api/v1/auth/login (401)'
    );

    // -------------------------------------------------------------------------
    // 6. Admin Listing vs Authenticated Directory Boundaries
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Admin Faculty Listing vs Active Faculty Directory ---');
    const adminAllRes = await adminClient.request('/api/v1/admin/faculty?status=all&limit=10');
    assert(
      adminAllRes.status === 200 &&
        adminAllRes.body?.data?.faculty?.length === 2 &&
        adminAllRes.body.data.faculty.some((f) => f.isActive === true) &&
        adminAllRes.body.data.faculty.some((f) => f.isActive === false),
      'Admin listing includes and distinguishes both active and inactive Faculty'
    );

    const adminInactiveRes = await adminClient.request('/api/v1/admin/faculty?status=inactive');
    assert(
      adminInactiveRes.status === 200 &&
        adminInactiveRes.body?.data?.faculty?.length === 1 &&
        adminInactiveRes.body.data.faculty[0].facultyId === 'FAC-EC-101' &&
        adminInactiveRes.body.data.faculty[0].passwordHash === undefined,
      'Admin inactive filter returns only deactivated Faculty without passwordHash'
    );

    const dirRes = await studentClient.request('/api/v1/faculty/directory');
    assert(
      dirRes.status === 200 && dirRes.body?.data?.faculty?.length === 1,
      'Faculty directory returns ONLY active Faculty and excludes deactivated Faculty, Admins, Students'
    );

    const dirEntry = dirRes.body.data.faculty[0];
    const dirKeys = Object.keys(dirEntry).sort().join(',');
    assert(
      dirEntry._id === secondFaculty.id &&
        dirEntry.name === 'Prof. Meera Rao' &&
        dirEntry.facultyId === 'FAC-EC-102' &&
        dirEntry.department === 'VLSI Design' &&
        dirEntry.designation === 'Assistant Professor' &&
        dirKeys === '_id,department,designation,facultyId,name' &&
        dirEntry.email === undefined &&
        dirEntry.passwordHash === undefined &&
        dirEntry.isActive === undefined &&
        dirEntry.isEmailVerified === undefined,
      'Faculty directory returns strictly _id, name, facultyId, department, designation (zero email/hash/PII)'
    );

    // Re-activating faculty restores directory inclusion & login
    const reactivateRes = await adminClient.request(`/api/v1/admin/faculty/${createdFaculty.id}`, {
      method: 'PATCH',
      body: { isActive: true },
    });
    assert(
      reactivateRes.status === 200 && reactivateRes.body?.data?.faculty?.isActive === true,
      'Admin can reactivate a Faculty account cleanly'
    );

    const dirAfterReactivate = await studentClient.request('/api/v1/faculty/directory');
    assert(
      dirAfterReactivate.status === 200 && dirAfterReactivate.body?.data?.faculty?.length === 2,
      'Reactivated Faculty reappears in active directory'
    );

    const reactivatedLoginRes = await deactivatedLoginClient.login(
      'aniket.tiwari@eclab.edu',
      'FacultyPassword123'
    );
    assert(reactivatedLoginRes.status === 200, 'Reactivated Faculty can authenticate again (200)');

    console.log('\n================================================================');
    console.log(`Faculty Provisioning API Test Summary: ${passedAssertions}/${totalAssertions} passed.`);
    console.log('================================================================');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      if (
        mongoose.connection.readyState === 1 &&
        mongoose.connection.name.startsWith('eclab_faculty_api_test_')
      ) {
        await mongoose.connection.db.dropDatabase();
      }
    } catch (cleanupErr) {
      console.error('Warning: ephemeral DB cleanup error:', cleanupErr.message);
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

runTests().catch((err) => {
  console.error('\n❌ Faculty Provisioning API Test Suite Failed:', err.message);
  process.exit(1);
});

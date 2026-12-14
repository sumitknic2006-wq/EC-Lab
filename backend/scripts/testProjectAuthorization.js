/**
 * EC LAB — Phase 2 Step 3B: Strict Faculty ObjectId Assignment & Authorization Test Suite
 *
 * Isolation Guarantees:
 * - Strictly sets NODE_ENV='test' and targets an isolated local MongoDB URI (`127.0.0.1:27017`)
 *   with database prefix `eclab_project_authz_test_`.
 * - Calls validateTestMongoUri() BEFORE dynamically importing app.js or User/Project models.
 * - Drops ONLY its own ephemeral local test database in `finally`.
 */

import crypto from 'crypto';
import http from 'http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_DB_NAME = `eclab_project_authz_test_${RUN_ID}`;
const EPHEMERAL_TEST_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_DB_NAME}`;

process.env.NODE_ENV = 'test';
process.env.AWS_S3_MOCK = 'true';
process.env.MONGODB_URI = EPHEMERAL_TEST_URI;
process.env.SESSION_SECRET = 'isolated_authz_test_session_secret_minimum_32_characters_123';

const { default: connectDB, validateTestMongoUri } = await import('../src/config/db.js');
// Validate URI isolation BEFORE importing app.js (which initializes session store against db.js)
validateTestMongoUri(EPHEMERAL_TEST_URI);

const { default: User } = await import('../src/models/User.js');
const { default: Project } = await import('../src/models/Project.js');
const { default: ProjectAccess } = await import('../src/models/ProjectAccess.js');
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

function baseProjectPayload(overrides = {}) {
  return {
    title: `Verified Faculty Sensor Project ${crypto.randomBytes(3).toString('hex')}`,
    summary: 'Precision wireless telemetry system with hardware fault monitoring.',
    abstract:
      'Complete academic technical abstract describing hardware architecture, sensor calibration, firmware interrupts, and laboratory bench verification metrics.',
    academicYear: '2025-2026',
    semester: 7,
    laboratory: 'Embedded Systems Lab',
    category: 'Embedded Systems',
    tags: ['embedded', 'telemetry'],
    teamMembers: [{ name: 'Student Submitter', rollNumber: 'ECE2026001', contribution: 'Hardware' }],
    ...overrides,
  };
}

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 2 Step 3B: ObjectId Assignment & AuthZ Tests');
  console.log(`Target Ephemeral Local DB: ${EPHEMERAL_DB_NAME}`);
  console.log('================================================================\n');

  await connectDB();
  await User.init();
  await Project.init();
  await ProjectAccess.init();

  let server = null;
  try {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Seed isolated test accounts
    const passwordHash = await bcrypt.hash('StrongPass123', 12);
    const [
      adminUser,
      studentSubmitter,
      teamMemberStudent,
      externalRequester,
      facultyA,
      facultyB,
      facultyC,
      inactiveFaculty,
    ] = await User.create([
      {
        name: 'Lab System Admin',
        email: 'admin.authz@eclab.edu',
        passwordHash,
        role: 'admin',
        department: 'Administration',
        designation: 'System Administrator',
        isActive: true,
      },
      {
        name: 'Student Submitter',
        email: 'student.sub@eclab.edu',
        passwordHash,
        role: 'student',
        department: 'Electronics & Communication Engineering',
        rollNumber: 'ECE2026001',
        isActive: true,
      },
      {
        name: 'Student Teammate',
        email: 'student.team@eclab.edu',
        passwordHash,
        role: 'student',
        department: 'Electronics & Communication Engineering',
        rollNumber: 'ECE2026003',
        isActive: true,
      },
      {
        name: 'External Student Requester',
        email: 'student.ext@eclab.edu',
        passwordHash,
        role: 'student',
        department: 'VLSI Design',
        rollNumber: 'ECE2026002',
        isActive: true,
      },
      {
        name: 'Dr. Shared Name', // Deliberately same name as facultyB
        email: 'faculty.a@eclab.edu',
        passwordHash,
        role: 'faculty',
        facultyId: 'FAC-SHARED-A',
        department: 'Electronics & Communication Engineering',
        designation: 'Associate Professor',
        isActive: true,
      },
      {
        name: 'Dr. Shared Name', // Deliberately same name as facultyA
        email: 'faculty.b@eclab.edu',
        passwordHash,
        role: 'faculty',
        facultyId: 'FAC-SHARED-B',
        department: 'Signal Processing',
        designation: 'Assistant Professor',
        isActive: true,
      },
      {
        name: 'Prof. Third Guide',
        email: 'faculty.c@eclab.edu',
        passwordHash,
        role: 'faculty',
        facultyId: 'FAC-THIRD-C',
        department: 'Robotics & Automation',
        designation: 'Professor',
        isActive: true,
      },
      {
        name: 'Dr. Deactivated Faculty',
        email: 'faculty.inactive@eclab.edu',
        passwordHash,
        role: 'faculty',
        facultyId: 'FAC-INACTIVE-1',
        department: 'Embedded Systems',
        designation: 'Professor',
        isActive: false,
      },
    ]);

    const guestClient = new CookieHttpClient(baseUrl, 'guest-cli');
    const adminClient = new CookieHttpClient(baseUrl, 'admin-cli');
    const studentClient = new CookieHttpClient(baseUrl, 'student-cli');
    const teamClient = new CookieHttpClient(baseUrl, 'team-cli');
    const requesterClient = new CookieHttpClient(baseUrl, 'requester-cli');
    const facultyAClient = new CookieHttpClient(baseUrl, 'faculty-a-cli');
    const facultyBClient = new CookieHttpClient(baseUrl, 'faculty-b-cli');
    const facultyCClient = new CookieHttpClient(baseUrl, 'faculty-c-cli');
    const inactiveFacClient = new CookieHttpClient(baseUrl, 'inactive-fac-cli');

    await adminClient.login('admin.authz@eclab.edu', 'StrongPass123');
    await studentClient.login('student.sub@eclab.edu', 'StrongPass123');
    await teamClient.login('student.team@eclab.edu', 'StrongPass123');
    await requesterClient.login('student.ext@eclab.edu', 'StrongPass123');
    await facultyAClient.login('faculty.a@eclab.edu', 'StrongPass123');
    await facultyBClient.login('faculty.b@eclab.edu', 'StrongPass123');
    await facultyCClient.login('faculty.c@eclab.edu', 'StrongPass123');

    // -------------------------------------------------------------------------
    // 1. Project Submission Faculty Validation (Missing/Empty/>5/Bad IDs/Dupes)
    // -------------------------------------------------------------------------
    console.log('\n--- 1. Faculty Guide Submission Validation ---');
    const missingGuidesRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload(),
    });
    assert(missingGuidesRes.status === 400, 'Rejects missing facultyGuides (400)');

    const emptyGuidesRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({ facultyGuides: [] }),
    });
    assert(emptyGuidesRes.status === 400, 'Rejects empty facultyGuides array (400)');

    const tooManyGuidesRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [
          { faculty: facultyA._id.toString() },
          { faculty: facultyB._id.toString() },
          { faculty: facultyC._id.toString() },
          { faculty: new mongoose.Types.ObjectId().toString() },
          { faculty: new mongoose.Types.ObjectId().toString() },
          { faculty: new mongoose.Types.ObjectId().toString() },
        ],
      }),
    });
    assert(tooManyGuidesRes.status === 400, 'Rejects >5 facultyGuides entries (400)');

    const nameOnlyRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ name: 'Dr. Shared Name', designation: 'Professor', department: 'ECE' }],
      }),
    });
    assert(nameOnlyRes.status === 400, 'Rejects name-only facultyGuide missing ObjectId (400)');

    const badObjIdRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ faculty: 'abcdefghijkl' }], // 12-char fake BSON string
      }),
    });
    assert(badObjIdRes.status === 400, 'Rejects malformed/non-24-hex ObjectId string (400)');

    const studentAsGuideRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ faculty: externalRequester._id.toString() }],
      }),
    });
    assert(studentAsGuideRes.status === 400, 'Rejects assigning a Student User ID as faculty guide (400)');

    const adminAsGuideRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ faculty: adminUser._id.toString() }],
      }),
    });
    assert(adminAsGuideRes.status === 400, 'Rejects assigning an Admin User ID as faculty guide (400)');

    const inactiveAsGuideRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ faculty: inactiveFaculty._id.toString() }],
      }),
    });
    assert(inactiveAsGuideRes.status === 400, 'Rejects assigning an inactive Faculty ID (400)');

    const nonexistentAsGuideRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [{ faculty: new mongoose.Types.ObjectId().toString() }],
      }),
    });
    assert(nonexistentAsGuideRes.status === 400, 'Rejects nonexistent Faculty ObjectId (400)');

    const duplicateGuideRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        facultyGuides: [
          { faculty: facultyA._id.toString() },
          { faculty: facultyA._id.toString() },
        ],
      }),
    });
    assert(duplicateGuideRes.status === 400, 'Rejects duplicate Faculty ObjectIds in submission (400)');

    // -------------------------------------------------------------------------
    // 2. Server-Derived Metadata & Multiple Faculty Assignment
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Server-Derived Guide Identity & Multi-Guide Submission ---');
    const forgedSubmissionRes = await studentClient.request('/api/v1/projects', {
      method: 'POST',
      body: baseProjectPayload({
        title: 'Faculty A Supervised Telemetry Project',
        facultyGuides: [
          {
            faculty: facultyA._id.toString(),
            name: 'Forged Guide Name',
            designation: 'Forged Chancellor',
            department: 'Forged Department',
          },
          {
            faculty: facultyC._id.toString(),
            name: 'Forged Third Guide',
          },
        ],
      }),
    });
    assert(
      forgedSubmissionRes.status === 201,
      'Accepts submission with multiple verified active Faculty guides (201)'
    );

    const projectAId = forgedSubmissionRes.body.data.project.id;
    const dbProjectA = await Project.findById(projectAId).lean();
    assert(
      dbProjectA.facultyGuides.length === 2 &&
        String(dbProjectA.facultyGuides[0].faculty) === String(facultyA._id) &&
        dbProjectA.facultyGuides[0].name === 'Dr. Shared Name' &&
        dbProjectA.facultyGuides[0].designation === 'Associate Professor' &&
        dbProjectA.facultyGuides[0].department === 'Electronics & Communication Engineering' &&
        String(dbProjectA.facultyGuides[1].faculty) === String(facultyC._id) &&
        dbProjectA.facultyGuides[1].name === 'Prof. Third Guide',
      'Ignores forged client strings and derives guide name, designation, and department from verified Users'
    );

    // Attach dummy private file metadata & linked teammate directly in DB to verify checkProjectAccess boundaries cleanly
    await Project.updateOne(
      { _id: projectAId },
      {
        $push: {
          teamMembers: {
            user: teamMemberStudent._id,
            name: teamMemberStudent.name,
            rollNumber: teamMemberStudent.rollNumber,
            contribution: 'Firmware Verification',
          },
          privateFiles: {
            title: 'Test Bench Schematic',
            fileType: 'circuit_schematic',
            storageKey: `projects/${projectAId}/schematic.pdf`,
            originalFileName: 'schematic.pdf',
            mimeType: 'application/pdf',
            fileSizeBytes: 2048,
          },
        },
      }
    );

    // -------------------------------------------------------------------------
    // 3. Same-Name Faculty Isolation & Strict ObjectId Review Workflow
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Same-Name Faculty Isolation Across Review & Private Access ---');
    // Same-name Faculty B must NOT see Faculty A's project in review queue
    const facBQueueRes = await facultyBClient.request('/api/v1/projects/review-queue?status=all');
    assert(
      facBQueueRes.status === 200 && facBQueueRes.body.data.projects.length === 0,
      'Same-name Faculty B sees 0 projects in review queue (cannot hijack Faculty A assignment)'
    );

    // Faculty B must get 403 when trying to review Faculty A's project
    const facBReviewRes = await facultyBClient.request(`/api/v1/projects/${projectAId}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    assert(
      facBReviewRes.status === 403,
      'Same-name Faculty B receives 403 on review decision for Faculty A project'
    );

    // Faculty B must get 403 on private files list & denied on access-status
    const facBFilesRes = await facultyBClient.request(`/api/v1/projects/${projectAId}/files`);
    assert(facBFilesRes.status === 403, 'Same-name Faculty B receives 403 on private files endpoint');

    const facBAccessStatus = await facultyBClient.request(
      `/api/v1/projects/${projectAId}/access-status`
    );
    assert(
      facBAccessStatus.status === 200 &&
        facBAccessStatus.body.data.access.isAuthorized === false &&
        facBAccessStatus.body.data.access.canDownloadSchematicsAndCode === false &&
        facBAccessStatus.body.data.access.reason === 'project_not_approved',
      'Same-name Faculty B has zero inherent private file/download permission on submitted project'
    );

    // Pre-approval (submitted) private document authorization for reviewers vs non-members vs guests
    const facASubmittedStatus = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/access-status`
    );
    assert(
      facASubmittedStatus.status === 200 &&
        facASubmittedStatus.body.data.access.canViewPrivateDocs === true &&
        facASubmittedStatus.body.data.access.canDownloadSchematicsAndCode === true &&
        facASubmittedStatus.body.data.access.reason === 'faculty_guide',
      'Assigned Faculty A has DOWNLOAD_ALL faculty_guide access while project is submitted'
    );

    const facASubmittedFiles = await facultyAClient.request(`/api/v1/projects/${projectAId}/files`);
    assert(
      facASubmittedFiles.status === 200 &&
        facASubmittedFiles.body.data.files.length === 1 &&
        facASubmittedFiles.body.data.files[0].storageKey === undefined,
      'Assigned Faculty A accesses private file list on submitted project without storageKey leak (200)'
    );
    const submittedFileId = facASubmittedFiles.body.data.files[0].id;

    const facASubmittedDownload = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/files/${submittedFileId}/download`
    );
    assert(
      facASubmittedDownload.status === 200 &&
        typeof facASubmittedDownload.body?.data?.downloadUrl === 'string' &&
        facASubmittedDownload.body?.data?.expiresInSeconds === 300 &&
        facASubmittedDownload.body?.data?.file?.storageKey === undefined,
      'Assigned Faculty A downloads private file on submitted project (200, 300s expiry)'
    );

    const [
      adminSubmittedStatus,
      adminSubmittedFiles,
      adminSubmittedDownload,
      facBSubmittedDownload,
      extSubmittedStatus,
      extSubmittedFiles,
      extSubmittedDownload,
      guestSubmittedStatus,
      guestSubmittedFiles,
      guestSubmittedDownload,
    ] = await Promise.all([
      adminClient.request(`/api/v1/projects/${projectAId}/access-status`),
      adminClient.request(`/api/v1/projects/${projectAId}/files`),
      adminClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      facultyBClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      requesterClient.request(`/api/v1/projects/${projectAId}/access-status`),
      requesterClient.request(`/api/v1/projects/${projectAId}/files`),
      requesterClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      guestClient.request(`/api/v1/projects/${projectAId}/access-status`),
      guestClient.request(`/api/v1/projects/${projectAId}/files`),
      guestClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
    ]);

    assert(
      adminSubmittedStatus.status === 200 &&
        adminSubmittedStatus.body.data.access.canDownloadSchematicsAndCode === true &&
        adminSubmittedStatus.body.data.access.reason === 'admin' &&
        adminSubmittedFiles.status === 200 &&
        adminSubmittedFiles.body.data.files.length === 1 &&
        adminSubmittedDownload.status === 200 &&
        adminSubmittedDownload.body.data.expiresInSeconds === 300 &&
        adminSubmittedDownload.body.data.file?.storageKey === undefined,
      'Admin has full private access-status, file list, and download on non-self submitted project (200)'
    );
    assert(
      facBSubmittedDownload.status === 403,
      'Same-name Faculty B is denied private file download on submitted project (403)'
    );
    assert(
      extSubmittedStatus.status === 200 &&
        extSubmittedStatus.body.data.access.isAuthorized === false &&
        extSubmittedStatus.body.data.access.reason === 'project_not_approved' &&
        extSubmittedFiles.status === 403 &&
        extSubmittedDownload.status === 403,
      'Non-member external student is denied private list and download on submitted project (403)'
    );
    assert(
      guestSubmittedStatus.status === 401 &&
        guestSubmittedFiles.status === 401 &&
        guestSubmittedDownload.status === 401,
      'Unauthenticated guest is rejected (401) across access-status, files, and download on submitted project'
    );

    // Assigned Faculty A retains queue, review transitions, and private access
    const facAQueueRes = await facultyAClient.request('/api/v1/projects/review-queue');
    assert(
      facAQueueRes.status === 200 &&
        facAQueueRes.body.data.projects.some((p) => p.id === projectAId),
      'Assigned Faculty A sees Project A in review queue'
    );

    // Assigned co-guide Faculty C also sees Project A
    const facCQueueRes = await facultyCClient.request('/api/v1/projects/review-queue');
    assert(
      facCQueueRes.status === 200 &&
        facCQueueRes.body.data.projects.some((p) => p.id === projectAId),
      'Assigned co-guide Faculty C sees Project A in review queue'
    );

    const facAUnderReviewRes = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/review`,
      {
        method: 'PATCH',
        body: { status: 'under_review' },
      }
    );
    assert(
      facAUnderReviewRes.status === 200 &&
        facAUnderReviewRes.body.data.project.status === 'under_review',
      'Assigned Faculty A transitions Project A submitted -> under_review'
    );

    // Pre-approval (under_review) private document authorization for reviewers vs non-members vs guests
    const [
      facAUnderReviewStatus,
      facAUnderReviewFiles,
      facAUnderReviewDownload,
      adminUnderReviewStatus,
      adminUnderReviewFiles,
      adminUnderReviewDownload,
      facBUnderReviewFiles,
      facBUnderReviewDownload,
      extUnderReviewFiles,
      extUnderReviewDownload,
      guestUnderReviewFiles,
      guestUnderReviewDownload,
    ] = await Promise.all([
      facultyAClient.request(`/api/v1/projects/${projectAId}/access-status`),
      facultyAClient.request(`/api/v1/projects/${projectAId}/files`),
      facultyAClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      adminClient.request(`/api/v1/projects/${projectAId}/access-status`),
      adminClient.request(`/api/v1/projects/${projectAId}/files`),
      adminClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      facultyBClient.request(`/api/v1/projects/${projectAId}/files`),
      facultyBClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      requesterClient.request(`/api/v1/projects/${projectAId}/files`),
      requesterClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
      guestClient.request(`/api/v1/projects/${projectAId}/files`),
      guestClient.request(`/api/v1/projects/${projectAId}/files/${submittedFileId}/download`),
    ]);

    assert(
      facAUnderReviewStatus.status === 200 &&
        facAUnderReviewStatus.body.data.access.canDownloadSchematicsAndCode === true &&
        facAUnderReviewStatus.body.data.access.reason === 'faculty_guide' &&
        facAUnderReviewFiles.status === 200 &&
        facAUnderReviewFiles.body.data.files.length === 1 &&
        facAUnderReviewDownload.status === 200 &&
        facAUnderReviewDownload.body.data.expiresInSeconds === 300 &&
        facAUnderReviewDownload.body.data.file?.storageKey === undefined,
      'Assigned Faculty A accesses private file list and download while project is under_review (200)'
    );
    assert(
      adminUnderReviewStatus.status === 200 &&
        adminUnderReviewStatus.body.data.access.reason === 'admin' &&
        adminUnderReviewFiles.status === 200 &&
        adminUnderReviewDownload.status === 200 &&
        adminUnderReviewDownload.body.data.expiresInSeconds === 300,
      'Admin accesses private file list and download while non-self project is under_review (200)'
    );
    assert(
      facBUnderReviewFiles.status === 403 &&
        facBUnderReviewDownload.status === 403 &&
        extUnderReviewFiles.status === 403 &&
        extUnderReviewDownload.status === 403 &&
        guestUnderReviewFiles.status === 401 &&
        guestUnderReviewDownload.status === 401,
      'Unassigned same-name Faculty B (403), non-member Student (403), and Guest (401) remain blocked during under_review'
    );

    // Self-review restrictions remain intact even for assigned Faculty or Admin on own submission
    const [facSelfProject, adminSelfProject] = await Project.create([
      {
        title: 'Faculty Self Submission Guard Project',
        slug: `fac-self-${RUN_ID}`,
        academicYear: '2025-2026',
        semester: 7,
        department: 'Electronics & Communication Engineering',
        laboratory: 'Embedded Systems Lab',
        qrCodeIdentifier: `ECLAB-2026-FS-${RUN_ID.slice(-4)}`,
        summary: 'Self-submitted faculty record to validate review exclusion.',
        abstract: 'Verifies that an assigned faculty guide cannot review their own submitted project.',
        category: 'Embedded Systems',
        submittedBy: facultyA._id,
        status: 'submitted',
        facultyGuides: [
          {
            faculty: facultyA._id,
            name: facultyA.name,
            designation: facultyA.designation,
            department: facultyA.department,
          },
        ],
      },
      {
        title: 'Admin Self Submission Guard Project',
        slug: `adm-self-${RUN_ID}`,
        academicYear: '2025-2026',
        semester: 7,
        department: 'Administration',
        laboratory: 'Embedded Systems Lab',
        qrCodeIdentifier: `ECLAB-2026-AS-${RUN_ID.slice(-4)}`,
        summary: 'Self-submitted admin record to validate review exclusion.',
        abstract: 'Verifies that an administrator cannot review their own submitted project.',
        category: 'Embedded Systems',
        submittedBy: adminUser._id,
        status: 'submitted',
        facultyGuides: [
          {
            faculty: facultyA._id,
            name: facultyA.name,
            designation: facultyA.designation,
            department: facultyA.department,
          },
        ],
      },
    ]);

    const [facASelfQueueRes, facASelfReviewRes, adminSelfQueueRes, adminSelfReviewRes] =
      await Promise.all([
        facultyAClient.request('/api/v1/projects/review-queue?status=all'),
        facultyAClient.request(`/api/v1/projects/${facSelfProject._id}/review`, {
          method: 'PATCH',
          body: { status: 'under_review' },
        }),
        adminClient.request('/api/v1/projects/review-queue?status=all'),
        adminClient.request(`/api/v1/projects/${adminSelfProject._id}/review`, {
          method: 'PATCH',
          body: { status: 'under_review' },
        }),
      ]);

    assert(
      !facASelfQueueRes.body.data.projects.some((p) => p.id === String(facSelfProject._id)) &&
        facASelfReviewRes.status === 403 &&
        !adminSelfQueueRes.body.data.projects.some((p) => p.id === String(adminSelfProject._id)) &&
        adminSelfReviewRes.status === 403,
      'Self-review restriction excludes own submissions from queue and rejects PATCH review with 403 for both Faculty and Admin'
    );

    const facAApproveRes = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/review`,
      {
        method: 'PATCH',
        body: { status: 'approved', reviewFeedback: 'Verified telemetry bench accuracy.' },
      }
    );
    assert(
      facAApproveRes.status === 200 &&
        facAApproveRes.body.data.project.status === 'approved',
      'Assigned Faculty A approves Project A (under_review -> approved)'
    );

    const facAFilesRes = await facultyAClient.request(`/api/v1/projects/${projectAId}/files`);
    assert(
      facAFilesRes.status === 200 && facAFilesRes.body.data.files.length === 1,
      'Assigned Faculty A accesses private file list (200)'
    );

    const facAAccessStatus = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/access-status`
    );
    assert(
      facAAccessStatus.status === 200 &&
        facAAccessStatus.body.data.access.canDownloadSchematicsAndCode === true &&
        facAAccessStatus.body.data.access.reason === 'faculty_guide',
      'Assigned Faculty A retains DOWNLOAD_ALL inherent faculty_guide access'
    );

    // Verify exact inherent access reason tokens for owner, team_member, and admin
    const [ownerStatusRes, teamStatusRes, adminStatusRes] = await Promise.all([
      studentClient.request(`/api/v1/projects/${projectAId}/access-status`),
      teamClient.request(`/api/v1/projects/${projectAId}/access-status`),
      adminClient.request(`/api/v1/projects/${projectAId}/access-status`),
    ]);
    assert(
      ownerStatusRes.status === 200 && ownerStatusRes.body.data.access.reason === 'owner',
      'Access-status returns exact reason token "owner" for project owner'
    );
    assert(
      teamStatusRes.status === 200 && teamStatusRes.body.data.access.reason === 'team_member',
      'Access-status returns exact reason token "team_member" for linked team member'
    );
    assert(
      adminStatusRes.status === 200 && adminStatusRes.body.data.access.reason === 'admin',
      'Access-status returns exact reason token "admin" for system administrator'
    );

    // F-3: Private file download authorization runs BEFORE fileId subdocument lookup
    const validFileId = facAFilesRes.body.data.files[0].id;
    const nonexistentFileId = new mongoose.Types.ObjectId().toString();

    const facBFakeFileDownload = await facultyBClient.request(
      `/api/v1/projects/${projectAId}/files/${nonexistentFileId}/download`
    );
    assert(
      facBFakeFileDownload.status === 403,
      'Unauthorized Faculty B receives 403 before fileId lookup when requesting nonexistent fileId'
    );

    const extFakeFileDownload = await requesterClient.request(
      `/api/v1/projects/${projectAId}/files/${nonexistentFileId}/download`
    );
    assert(
      extFakeFileDownload.status === 403,
      'Unauthorized external student receives 403 before fileId lookup when requesting nonexistent fileId'
    );

    const facADownloadRes = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/files/${validFileId}/download`
    );
    assert(
      facADownloadRes.status === 200 &&
        typeof facADownloadRes.body?.data?.downloadUrl === 'string' &&
        facADownloadRes.body?.data?.expiresInSeconds === 300 &&
        facADownloadRes.body?.data?.file?.storageKey === undefined,
      'Authorized Faculty A preserves legitimate presigned download (200, 300s expiry, zero storageKey)'
    );

    const facAMissingFileDownload = await facultyAClient.request(
      `/api/v1/projects/${projectAId}/files/${nonexistentFileId}/download`
    );
    assert(
      facAMissingFileDownload.status === 404,
      'Authorized Faculty A retains 404 when requesting nonexistent fileId'
    );

    // -------------------------------------------------------------------------
    // 4. Access Request Queue & Decision Consistency (Same-Name Isolation)
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Access Request Queue & Decision ObjectId Consistency ---');
    const reqSubmitRes = await requesterClient.request(
      `/api/v1/projects/${projectAId}/access-requests`,
      {
        method: 'POST',
        body: {
          accessLevel: 'view_private_docs',
          purpose: 'Evaluating schematic layout for department lab replication.',
        },
      }
    );
    assert(reqSubmitRes.status === 201, 'External student submits private access request (201)');
    const accessReqId = reqSubmitRes.body.data.request.id;

    // Faculty B must NOT see Project A's access request in queue AND must get 403 on approve/reject
    const facBAccQueueRes = await facultyBClient.request('/api/v1/access-requests/queue?status=all');
    assert(
      facBAccQueueRes.status === 200 && facBAccQueueRes.body.data.requests.length === 0,
      'Same-name Faculty B sees 0 access requests in access-request queue'
    );

    const facBApproveAccRes = await facultyBClient.request(
      `/api/v1/access-requests/${accessReqId}/approve`,
      {
        method: 'PATCH',
        body: {},
      }
    );
    assert(
      facBApproveAccRes.status === 403,
      'Same-name Faculty B receives 403 when attempting to approve access request'
    );

    // Assigned Faculty A sees request in queue and can approve it
    const facAAccQueueRes = await facultyAClient.request('/api/v1/access-requests/queue');
    assert(
      facAAccQueueRes.status === 200 &&
        facAAccQueueRes.body.data.requests.some((r) => r.id === accessReqId),
      'Assigned Faculty A sees access request in queue'
    );

    const facAApproveAccRes = await facultyAClient.request(
      `/api/v1/access-requests/${accessReqId}/approve`,
      {
        method: 'PATCH',
        body: {},
      }
    );
    assert(
      facAApproveAccRes.status === 200 &&
        facAApproveAccRes.body.data.grant.status === 'approved',
      'Assigned Faculty A approves access request cleanly (200)'
    );

    // F-1 & F-2: Access request DTO emits createdAt (not requestedAt) & access-status emits "approved_grant"
    assert(
      Boolean(reqSubmitRes.body?.data?.request?.createdAt) &&
        !Number.isNaN(new Date(reqSubmitRes.body.data.request.createdAt).getTime()) &&
        reqSubmitRes.body.data.request.requestedAt === undefined,
      'Submitted access request DTO includes valid createdAt and omits requestedAt'
    );
    const queuedRequest = facAAccQueueRes.body.data.requests.find((r) => r.id === accessReqId);
    assert(
      Boolean(queuedRequest?.createdAt) &&
        !Number.isNaN(new Date(queuedRequest.createdAt).getTime()) &&
        queuedRequest.requestedAt === undefined,
      'Access request queue DTO includes valid createdAt and omits requestedAt'
    );

    const requesterAccessStatus = await requesterClient.request(
      `/api/v1/projects/${projectAId}/access-status`
    );
    assert(
      requesterAccessStatus.status === 200 &&
        requesterAccessStatus.body.data.access.reason === 'approved_grant' &&
        Boolean(requesterAccessStatus.body.data.access.activeRequest?.createdAt) &&
        requesterAccessStatus.body.data.access.activeRequest?.requestedAt === undefined,
      'Approved external grantee receives exact reason "approved_grant" and activeRequest.createdAt'
    );

    // View-only grantee also receives 403 (insufficient_access_level) before 404 on nonexistent fileId
    const viewOnlyFakeFileDownload = await requesterClient.request(
      `/api/v1/projects/${projectAId}/files/${nonexistentFileId}/download`
    );
    assert(
      viewOnlyFakeFileDownload.status === 403 &&
        viewOnlyFakeFileDownload.body.reason === 'insufficient_access_level',
      'View-only grantee receives 403 insufficient_access_level before fileId lookup on nonexistent fileId'
    );

    // -------------------------------------------------------------------------
    // 5. Legacy Unlinked Projects (faculty: null) & Admin Global Oversight
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Legacy Null-Faculty Projects & Admin Oversight ---');
    const [legacyPendingProject, legacyApprovedProject] = await Project.create([
      {
        title: 'Legacy Name-Only Pending Project',
        slug: `legacy-pending-${RUN_ID}`,
        academicYear: '2025-2026',
        semester: 6,
        department: 'Electronics & Communication Engineering',
        laboratory: 'Legacy Instrumentation Lab',
        qrCodeIdentifier: `ECLAB-2026-LEG1`,
        summary: 'Legacy project submitted with free-text guide name only.',
        abstract: 'Detailed legacy abstract covering analog signal conditioning and ADC interfacing.',
        category: 'Embedded Systems',
        submittedBy: studentSubmitter._id,
        status: 'submitted',
        facultyGuides: [
          {
            faculty: null,
            name: 'Dr. Shared Name', // Matches BOTH facultyA and facultyB by name!
            designation: 'Associate Professor',
            department: 'Electronics & Communication Engineering',
          },
        ],
      },
      {
        title: 'Legacy Approved QR Registry Project',
        slug: `legacy-approved-${RUN_ID}`,
        academicYear: '2025-2026',
        semester: 8,
        department: 'Electronics & Communication Engineering',
        laboratory: 'Legacy RF Lab',
        qrCodeIdentifier: `ECLAB-2026-LEG2`,
        summary: 'Legacy approved project preserving public QR verification.',
        abstract: 'Approved legacy project abstract for QR verification regression validation.',
        category: 'Communication & Signal Processing',
        submittedBy: studentSubmitter._id,
        status: 'approved',
        facultyGuides: [
          {
            faculty: null,
            name: 'Dr. Shared Name',
            designation: 'Professor',
            department: 'Electronics & Communication Engineering',
          },
        ],
        privateFiles: [
          {
            title: 'Legacy Confidential File',
            fileType: 'full_technical_report',
            storageKey: `projects/legacy-${RUN_ID}/report.pdf`,
            originalFileName: 'report.pdf',
            mimeType: 'application/pdf',
            fileSizeBytes: 1024,
          },
        ],
      },
    ]);

    const legacyAccessReq = await ProjectAccess.create({
      project: legacyApprovedProject._id,
      user: externalRequester._id,
      accessLevel: 'view_private_docs',
      purpose: 'Need legacy schematic reference.',
      status: 'pending',
    });

    // Neither Faculty A nor Faculty B can see or act on legacy faculty: null projects via name matching
    const facAQueueAfterLegacy = await facultyAClient.request('/api/v1/projects/review-queue?status=all');
    assert(
      !facAQueueAfterLegacy.body.data.projects.some(
        (p) => p.id === String(legacyPendingProject._id)
      ),
      'Faculty A does NOT see legacy faculty: null project in review queue despite matching name'
    );

    const facAReviewLegacyRes = await facultyAClient.request(
      `/api/v1/projects/${legacyPendingProject._id}/review`,
      {
        method: 'PATCH',
        body: { status: 'under_review' },
      }
    );
    assert(
      facAReviewLegacyRes.status === 403,
      'Faculty A receives 403 when attempting to review legacy faculty: null project'
    );

    const facAAccQueueAfterLegacy = await facultyAClient.request(
      '/api/v1/access-requests/queue?status=all'
    );
    assert(
      !facAAccQueueAfterLegacy.body.data.requests.some(
        (r) => r.id === String(legacyAccessReq._id)
      ),
      'Faculty A does NOT see access request for legacy faculty: null project in queue'
    );

    const facAFilesLegacyRes = await facultyAClient.request(
      `/api/v1/projects/${legacyApprovedProject._id}/files`
    );
    assert(
      facAFilesLegacyRes.status === 403,
      'Faculty A receives 403 on private files for legacy faculty: null project'
    );

    // Admin retains global oversight across BOTH ObjectId projects AND legacy faculty: null projects
    const adminQueueRes = await adminClient.request('/api/v1/projects/review-queue?status=all');
    assert(
      adminQueueRes.status === 200 &&
        adminQueueRes.body.data.projects.some((p) => p.id === projectAId) &&
        adminQueueRes.body.data.projects.some((p) => p.id === String(legacyPendingProject._id)),
      'Admin retains global review queue oversight across both assigned and legacy projects'
    );

    const adminReviewLegacy = await adminClient.request(
      `/api/v1/projects/${legacyPendingProject._id}/review`,
      {
        method: 'PATCH',
        body: { status: 'under_review' },
      }
    );
    assert(
      adminReviewLegacy.status === 200 &&
        adminReviewLegacy.body.data.project.status === 'under_review',
      'Admin can review legacy unlinked projects cleanly (200)'
    );

    const adminAccQueueRes = await adminClient.request('/api/v1/access-requests/queue?status=all');
    assert(
      adminAccQueueRes.status === 200 &&
        adminAccQueueRes.body.data.requests.some((r) => r.id === String(legacyAccessReq._id)),
      'Admin retains global access-request queue visibility across legacy projects'
    );

    // -------------------------------------------------------------------------
    // 6. Public QR Verification Behavior Preserved Unchanged
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Public QR Verification Compatibility ---');
    const qrResA = await requesterClient.request(
      `/api/v1/verify/qr/${encodeURIComponent(dbProjectA.qrCodeIdentifier)}`
    );
    assert(
      qrResA.status === 200 &&
        qrResA.body?.data?.verification?.verificationMethod === 'QR_REGISTRY_RECORD' &&
        qrResA.body?.data?.project?.facultyGuides?.[0]?.faculty === undefined &&
        qrResA.body?.data?.project?.facultyGuides?.[0]?.name === 'Dr. Shared Name',
      'Public QR verification works cleanly on approved ObjectId-assigned projects without leaking guide ObjectId'
    );

    const qrResLegacy = await requesterClient.request('/api/v1/verify/qr/ECLAB-2026-LEG2');
    assert(
      qrResLegacy.status === 200 &&
        qrResLegacy.body?.data?.project?.facultyGuides?.[0]?.name === 'Dr. Shared Name',
      'Public QR verification remains intact for legacy approved projects'
    );

    // -------------------------------------------------------------------------
    // 7. Inactive Faculty Blocking
    // -------------------------------------------------------------------------
    console.log('\n--- 7. Inactive Faculty Auth & Session Termination ---');
    const inactiveLogin = await inactiveFacClient.login('faculty.inactive@eclab.edu', 'StrongPass123');
    assert(inactiveLogin.status === 401, 'Inactive Faculty cannot log in (401)');

    // Deactivate Faculty C while logged in; verify immediate 401 across review & queue endpoints
    await User.updateOne({ _id: facultyC._id }, { $set: { isActive: false } });
    const deactivatedQueue = await facultyCClient.request('/api/v1/projects/review-queue');
    assert(
      deactivatedQueue.status === 401,
      'Newly deactivated Faculty session is rejected with 401 on review-queue'
    );
    const deactivatedFiles = await facultyCClient.request(`/api/v1/projects/${projectAId}/files`);
    assert(
      deactivatedFiles.status === 401,
      'Newly deactivated Faculty session is rejected with 401 on private files'
    );

    console.log('\n================================================================');
    console.log(`Project ObjectId AuthZ Test Summary: ${passedAssertions}/${totalAssertions} passed.`);
    console.log('================================================================');
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      if (
        mongoose.connection.readyState === 1 &&
        mongoose.connection.name.startsWith('eclab_project_authz_test_')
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
  console.error('\n❌ Project ObjectId AuthZ Test Suite Failed:', err.message);
  process.exit(1);
});

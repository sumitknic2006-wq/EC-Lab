import dotenv from 'dotenv';
dotenv.config();

import http from 'http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import User from '../src/models/User.js';
import Project from '../src/models/Project.js';

const PORT = process.env.PORT || 5001;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * Lightweight HTTP client that preserves cookies across requests.
 */
class TestClient {
  constructor(clientId = 'test-client') {
    this.cookies = [];
    this.clientId = clientId;
  }

  request({ method = 'GET', path, headers = {}, body = null }) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, BASE_URL);
      const reqHeaders = {
        'x-test-client-id': this.clientId,
        ...headers,
      };

      if (this.cookies.length > 0) {
        reqHeaders['Cookie'] = this.cookies.join('; ');
      }

      let payload = null;
      if (body) {
        payload = typeof body === 'string' ? body : JSON.stringify(body);
        if (!reqHeaders['Content-Type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
        reqHeaders['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = http.request(
        url,
        {
          method,
          headers: reqHeaders,
        },
        (res) => {
          // Track Set-Cookie headers
          const setCookieHeaders = res.headers['set-cookie'];
          if (setCookieHeaders) {
            setCookieHeaders.forEach((c) => {
              const cookiePart = c.split(';')[0];
              const cookieName = cookiePart.split('=')[0];
              this.cookies = this.cookies.filter((existing) => !existing.startsWith(`${cookieName}=`));
              this.cookies.push(cookiePart);
            });
          }

          let responseData = '';
          res.on('data', (chunk) => {
            responseData += chunk;
          });
          res.on('end', () => {
            let parsedBody = null;
            try {
              parsedBody = JSON.parse(responseData);
            } catch {
              parsedBody = responseData;
            }
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: parsedBody,
            });
          });
        }
      );

      req.on('error', reject);
      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }

  async login(email, password) {
    const csrfRes = await this.request({ method: 'GET', path: '/api/v1/auth/csrf-token' });
    const csrfToken = csrfRes.body?.data?.csrfToken;

    const loginRes = await this.request({
      method: 'POST',
      path: '/api/v1/auth/login',
      headers: { 'x-csrf-token': csrfToken },
      body: { email, password },
    });

    const newCsrf = loginRes.body?.data?.csrfToken || csrfToken;
    return { loginRes, csrfToken: newCsrf };
  }
}

async function runTests() {
  console.log('=== EC LAB Phase 6: Student Project Submission Foundation Tests ===\n');

  let studentA = null;
  let studentB = null;
  const createdProjectIds = [];
  const createdUserIds = [];

  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✓ Connected to MongoDB Atlas for test fixture management');

    // Setup Test Users
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('SecurePassword123!', salt);

    studentA = await User.create({
      name: 'Primary Test Student',
      email: `student.submission.a.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      rollNumber: 'ROLL-SUB-001',
    });
    createdUserIds.push(studentA._id);

    studentB = await User.create({
      name: 'Secondary Test Student',
      email: `student.submission.b.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      rollNumber: 'ROLL-SUB-002',
    });
    createdUserIds.push(studentB._id);

    const verifiedFaculty = await User.create({
      name: 'Prof. Guide One',
      email: `faculty.submission.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'faculty',
      facultyId: `FAC-SUB-${Date.now()}`,
      designation: 'Associate Professor',
      department: 'Electronics & Communication Engineering',
      isActive: true,
    });
    createdUserIds.push(verifiedFaculty._id);

    console.log('✓ Created controlled temporary student test users\n');

    // -------------------------------------------------------------
    // Test 1: Unauthenticated Rejection
    // -------------------------------------------------------------
    console.log('Test 1: Unauthenticated Rejection');
    const unauthClient = new TestClient('unauth-client');
    const unauthRes = await unauthClient.request({
      method: 'POST',
      path: '/api/v1/projects',
      body: { title: 'Unauthorized Project Title' },
    });
    if (unauthRes.status !== 401) {
      throw new Error(`Expected 401 for unauthenticated submission, got: ${unauthRes.status}`);
    }
    console.log('  ✓ PASS: Unauthenticated submission correctly rejected with 401');

    // -------------------------------------------------------------
    // Test 2: Missing CSRF Token on Authenticated Session
    // -------------------------------------------------------------
    console.log('\nTest 2: Missing CSRF Token on Authenticated Session');
    const clientA = new TestClient('client-a');
    await clientA.login(studentA.email, 'SecurePassword123!');

    const noCsrfRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      body: { title: 'Project Missing CSRF' },
    });
    if (noCsrfRes.status !== 403) {
      throw new Error(`Expected 403 for missing CSRF token, got: ${noCsrfRes.status}`);
    }
    console.log('  ✓ PASS: Authenticated request without CSRF rejected with 403 Forbidden');

    // Retrieve active CSRF token for student A
    const csrfData = await clientA.request({ method: 'GET', path: '/api/v1/auth/csrf-token' });
    const csrfTokenA = csrfData.body.data.csrfToken;

    // -------------------------------------------------------------
    // Test 3: Validation of Required Fields and Constraints
    // -------------------------------------------------------------
    console.log('\nTest 3: Payload Validation Controls');

    // 3a: Missing Title
    const noTitleRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: {
        summary: 'Valid summary with enough text to pass validation.',
        abstract: 'Valid abstract with enough technical depth to pass length constraints.',
        academicYear: '2025-2026',
        semester: 7,
        laboratory: 'IoT Lab',
        category: 'Embedded Systems',
      },
    });
    if (noTitleRes.status !== 400 || !noTitleRes.body.message.includes('title')) {
      throw new Error(`Expected 400 for missing title, got: ${noTitleRes.status}`);
    }
    console.log('  ✓ PASS: Missing title rejected with 400');

    // 3b: Invalid Category
    const invalidCatRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: {
        title: 'Valid Project Title',
        summary: 'Valid summary with enough text to pass validation.',
        abstract: 'Valid abstract with enough technical depth to pass length constraints.',
        academicYear: '2025-2026',
        semester: 7,
        laboratory: 'IoT Lab',
        category: 'NonExistentCategory',
      },
    });
    if (invalidCatRes.status !== 400 || !invalidCatRes.body.message.includes('Category must be one of')) {
      throw new Error(`Expected 400 for invalid category, got: ${invalidCatRes.status}`);
    }
    console.log('  ✓ PASS: Disallowed category rejected with 400');

    // 3c: Invalid Academic Year Format
    const invalidYearRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: {
        title: 'Valid Project Title',
        summary: 'Valid summary with enough text to pass validation.',
        abstract: 'Valid abstract with enough technical depth to pass length constraints.',
        academicYear: '2025/2026',
        semester: 7,
        laboratory: 'IoT Lab',
        category: 'Embedded Systems',
      },
    });
    if (invalidYearRes.status !== 400 || !invalidYearRes.body.message.includes('YYYY-YYYY')) {
      throw new Error(`Expected 400 for invalid academic year, got: ${invalidYearRes.status}`);
    }
    console.log('  ✓ PASS: Malformed academic year rejected with 400');

    // 3d: Out of Range Semester
    const invalidSemRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: {
        title: 'Valid Project Title',
        summary: 'Valid summary with enough text to pass validation.',
        abstract: 'Valid abstract with enough technical depth to pass length constraints.',
        academicYear: '2025-2026',
        semester: 10,
        laboratory: 'IoT Lab',
        category: 'Embedded Systems',
      },
    });
    if (invalidSemRes.status !== 400 || !invalidSemRes.body.message.includes('Semester is required and must be an integer between 1 and 8')) {
      throw new Error(`Expected 400 for invalid semester, got: ${invalidSemRes.status}`);
    }
    console.log('  ✓ PASS: Out-of-range semester rejected with 400');

    // -------------------------------------------------------------
    // Test 4: Valid Student Submission
    // -------------------------------------------------------------
    console.log('\nTest 4: Valid Student Project Submission');
    const validPayload = {
      title: 'Smart Solar Irrigation Node with LoRa Telemetry',
      summary: 'Autonomous solar-powered irrigation station utilizing soil moisture telemetry and long-range LoRa transmission.',
      abstract: 'This project implements an edge-deployed embedded node featuring an STM32 microcontroller and SX1262 transceiver. Soil telemetry is gathered periodically and transmitted over 868MHz to a central gateway, optimizing water consumption by 35% in simulated field trials.',
      academicYear: '2025-2026',
      semester: 7,
      laboratory: 'Advanced Embedded Systems Laboratory',
      category: 'IoT & Smart Systems',
      tags: ['stm32', 'lora', 'solar-energy', 'sensors'],
      publicDemoVideoUrl: 'https://youtube.com/watch?v=sample-demo-video',
      sourceCodeRepository: {
        url: 'https://github.com/eclab-demo/smart-irrigation',
        isPrivate: true,
        accessNotes: 'Available to department evaluators upon access request',
      },
      teamMembers: [
        { name: 'Primary Test Student', rollNumber: 'ROLL-SUB-001', contribution: 'Firmware & PCB' },
        { name: 'Teammate Two', rollNumber: 'ROLL-SUB-003', contribution: 'Sensor Calibration' },
      ],
      facultyGuides: [
        { faculty: verifiedFaculty._id.toString() },
      ],
    };

    const validSubmissionRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: validPayload,
    });

    if (validSubmissionRes.status !== 201) {
      throw new Error(`Expected 201 for valid submission, got: ${validSubmissionRes.status}: ${JSON.stringify(validSubmissionRes.body)}`);
    }

    const submittedProject = validSubmissionRes.body.data.project;
    createdProjectIds.push(submittedProject.id);

    if (submittedProject.status !== 'submitted') {
      throw new Error(`Expected initial status 'submitted', got: ${submittedProject.status}`);
    }
    if (submittedProject.submittedBy !== studentA._id.toString()) {
      throw new Error(`Expected submittedBy to match student A, got: ${submittedProject.submittedBy}`);
    }
    if (!submittedProject.qrCodeIdentifier.startsWith('ECLAB-2025-')) {
      throw new Error(`Expected qrCodeIdentifier prefix ECLAB-2025-, got: ${submittedProject.qrCodeIdentifier}`);
    }
    if (submittedProject.slug !== 'smart-solar-irrigation-node-with-lora-telemetry') {
      throw new Error(`Unexpected slug generated: ${submittedProject.slug}`);
    }
    console.log('  ✓ PASS: Project successfully submitted with status "submitted"');
    console.log(`  ✓ PASS: Submitter identity bound to student session (${submittedProject.submittedBy})`);
    console.log(`  ✓ PASS: Generated slug: ${submittedProject.slug}`);
    console.log(`  ✓ PASS: Generated QR Identifier: ${submittedProject.qrCodeIdentifier}`);

    // -------------------------------------------------------------
    // Test 5: Attempted Privilege Escalation & Field Tampering
    // -------------------------------------------------------------
    console.log('\nTest 5: Attempted Privilege Escalation Defense');
    const maliciousPayload = {
      title: 'Privilege Escalation Attempt Project',
      summary: 'Attempting to inject approved status and reviewer feedback from client.',
      abstract: 'Testing that client-supplied status, submittedBy, and reviewer metadata are strictly overridden by server-side invariants.',
      academicYear: '2025-2026',
      semester: 8,
      laboratory: 'Security Audit Lab',
      category: 'Other',
      facultyGuides: [
        { faculty: verifiedFaculty._id.toString() },
      ],
      // Attacker injections
      status: 'approved',
      submittedBy: studentB._id.toString(),
      reviewedBy: studentB._id.toString(),
      reviewedAt: new Date(),
      reviewFeedback: 'Hacked bypass: Approved by fake faculty reviewer',
      isApproved: true,
      nfcTagUrl: 'https://evil.corp/nfc-exploit',
      privateFiles: [
        {
          title: 'Fake Secret File',
          fileType: 'circuit_schematic',
          storageKey: 's3://illegal/hacked.pdf',
          originalFileName: 'hacked.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 1234,
        },
      ],
    };

    const escalationRes = await clientA.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': csrfTokenA },
      body: maliciousPayload,
    });

    if (escalationRes.status !== 201) {
      throw new Error(`Expected 201 with sanitized fields, got: ${escalationRes.status}`);
    }

    const escalationProjectId = escalationRes.body.data.project.id;
    createdProjectIds.push(escalationProjectId);

    // Verify direct database document values to confirm complete server-side enforcement
    const dbProject = await Project.findById(escalationProjectId).lean();
    if (dbProject.status !== 'submitted') {
      throw new Error(`SECURITY BREACH: Project status was set to ${dbProject.status} instead of 'submitted'`);
    }
    if (dbProject.submittedBy.toString() !== studentA._id.toString()) {
      throw new Error(`SECURITY BREACH: submittedBy spoofed to ${dbProject.submittedBy}`);
    }
    if (dbProject.reviewedBy !== null) {
      throw new Error('SECURITY BREACH: reviewedBy was not null');
    }
    if (dbProject.reviewedAt !== null) {
      throw new Error('SECURITY BREACH: reviewedAt was not null');
    }
    if (dbProject.reviewFeedback !== null) {
      throw new Error('SECURITY BREACH: reviewFeedback was not null');
    }
    if (dbProject.privateFiles.length !== 0) {
      throw new Error('SECURITY BREACH: privateFiles injected');
    }
    if (dbProject.nfcTagUrl !== null) {
      throw new Error('SECURITY BREACH: nfcTagUrl injected');
    }
    console.log('  ✓ PASS: Client-injected status: "approved" overridden to "submitted"');
    console.log('  ✓ PASS: Client-injected submittedBy spoofing thwarted');
    console.log('  ✓ PASS: Reviewer metadata (reviewedBy, reviewedAt, feedback) forced to null');
    console.log('  ✓ PASS: Injected privateFiles and nfcTagUrl stripped to empty/null');

    // -------------------------------------------------------------
    // Test 6: Public Repository Isolation Guarantee
    // -------------------------------------------------------------
    console.log('\nTest 6: Public Repository Isolation Guarantee');
    // 6a: Check public list endpoint (GET /api/v1/projects)
    const publicListRes = await unauthClient.request({
      method: 'GET',
      path: '/api/v1/projects',
    });
    if (publicListRes.status !== 200) {
      throw new Error(`Public list failed with status: ${publicListRes.status}`);
    }
    const publicProjectIds = publicListRes.body.data.projects.map((p) => p.id);
    if (publicProjectIds.includes(submittedProject.id) || publicProjectIds.includes(escalationProjectId)) {
      throw new Error('SECURITY FAILURE: Unapproved submitted project appeared in public repository list!');
    }
    console.log('  ✓ PASS: Unapproved submitted projects completely excluded from GET /api/v1/projects');

    // 6b: Check public detail endpoint (GET /api/v1/projects/:slug)
    const publicDetailRes = await unauthClient.request({
      method: 'GET',
      path: `/api/v1/projects/${submittedProject.slug}`,
    });
    if (publicDetailRes.status !== 404) {
      throw new Error(`Expected 404 for unapproved project detail, got: ${publicDetailRes.status}`);
    }
    console.log('  ✓ PASS: Unapproved project detail returns 404 Not Found on public API');

    // -------------------------------------------------------------
    // Test 7: Student Submissions Retrieval & Tenant Isolation
    // -------------------------------------------------------------
    console.log('\nTest 7: Student Submissions Retrieval & Tenant Isolation');
    // Student A checks their own submissions
    const mySubmissionsResA = await clientA.request({
      method: 'GET',
      path: '/api/v1/projects/my-submissions',
    });
    if (mySubmissionsResA.status !== 200) {
      throw new Error(`Expected 200 for my-submissions, got: ${mySubmissionsResA.status}`);
    }
    const submissionsA = mySubmissionsResA.body.data.submissions;
    if (submissionsA.length !== 2) {
      throw new Error(`Expected Student A to have 2 submissions, found: ${submissionsA.length}`);
    }
    console.log(`  ✓ PASS: Student A successfully retrieved their 2 submitted projects`);

    // Student B logs in and checks their submissions
    const clientB = new TestClient('client-b');
    await clientB.login(studentB.email, 'SecurePassword123!');
    const mySubmissionsResB = await clientB.request({
      method: 'GET',
      path: '/api/v1/projects/my-submissions',
    });
    if (mySubmissionsResB.status !== 200) {
      throw new Error(`Expected 200 for my-submissions, got: ${mySubmissionsResB.status}`);
    }
    const submissionsB = mySubmissionsResB.body.data.submissions;
    if (submissionsB.length !== 0) {
      throw new Error(`Tenant leak: Student B saw ${submissionsB.length} submissions belonging to Student A`);
    }
    console.log('  ✓ PASS: Student B cannot see Student A\'s private submissions (strict tenant isolation)');

    // -------------------------------------------------------------
    // Cleanup
    // -------------------------------------------------------------
    console.log('\nCleaning up temporary test records...');
    const delProj = await Project.deleteMany({ _id: { $in: createdProjectIds } });
    console.log(`  ✓ Removed ${delProj.deletedCount} temporary project record(s)`);

    const delUsers = await User.deleteMany({ _id: { $in: createdUserIds } });
    console.log(`  ✓ Removed ${delUsers.deletedCount} temporary student user record(s)`);

    console.log('\n=== ALL PHASE 6 SUBMISSION TESTS PASSED SUCCESSFULLY ===');
  } catch (error) {
    console.error('\n❌ Test failure:', error);
    // Attempt cleanup on failure
    try {
      if (createdProjectIds.length > 0) {
        await Project.deleteMany({ _id: { $in: createdProjectIds } });
      }
      if (createdUserIds.length > 0) {
        await User.deleteMany({ _id: { $in: createdUserIds } });
      }
    } catch {}
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB');
  }
}

runTests();

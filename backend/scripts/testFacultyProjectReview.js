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
  console.log('=== EC LAB Phase 6: Faculty & Admin Project Review API Tests ===\n');

  const createdUserIds = [];
  const createdProjectIds = [];

  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✓ Connected to MongoDB Atlas');

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('SecurePassword123!', salt);

    // 1. Setup Test Users
    // Student Submitter
    const studentUser = await User.create({
      name: 'Review Test Student',
      email: `student.rev.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      rollNumber: 'ROLL-REV-001',
    });
    createdUserIds.push(studentUser._id);

    // Faculty A (Assigned Guide on Project 1)
    const facultyA = await User.create({
      name: 'Prof. Alice Guide',
      email: `faculty.alice.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'faculty',
      department: 'Electronics & Communication Engineering',
    });
    createdUserIds.push(facultyA._id);

    // Faculty B (Assigned Guide on Project 2)
    const facultyB = await User.create({
      name: 'Prof. Bob Evaluator',
      email: `faculty.bob.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'faculty',
      department: 'Electronics & Communication Engineering',
    });
    createdUserIds.push(facultyB._id);

    // Admin User
    const adminUser = await User.create({
      name: 'System Admin Evaluator',
      email: `admin.rev.${Date.now()}@eclab.edu`,
      passwordHash,
      role: 'admin',
      department: 'Administration',
    });
    createdUserIds.push(adminUser._id);

    console.log('✓ Created controlled test users: Student, Faculty A, Faculty B, Admin\n');

    // Setup Test Clients and Logins
    const studentClient = new TestClient('student-client');
    const { csrfToken: studentCsrf } = await studentClient.login(studentUser.email, 'SecurePassword123!');

    const facultyClientA = new TestClient('faculty-a-client');
    const { csrfToken: facultyACsrf } = await facultyClientA.login(facultyA.email, 'SecurePassword123!');

    const facultyClientB = new TestClient('faculty-b-client');
    const { csrfToken: facultyBCsrf } = await facultyClientB.login(facultyB.email, 'SecurePassword123!');

    const adminClient = new TestClient('admin-client');
    const { csrfToken: adminCsrf } = await adminClient.login(adminUser.email, 'SecurePassword123!');

    const unauthClient = new TestClient('unauth-client');

    // -------------------------------------------------------------
    // Scenario 1: Unauthorized Unauthenticated Access
    // -------------------------------------------------------------
    console.log('Scenario 1: Unauthorized Unauthenticated Access');
    const unauthQueueRes = await unauthClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    if (unauthQueueRes.status !== 401) {
      throw new Error(`Expected 401 for unauth review-queue, got: ${unauthQueueRes.status}`);
    }
    console.log('  ✓ PASS: GET /api/v1/projects/review-queue rejected with 401');

    const fakeId = new mongoose.Types.ObjectId();
    const unauthReviewRes = await unauthClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${fakeId}/review`,
      body: { status: 'under_review' },
    });
    if (unauthReviewRes.status !== 401) {
      throw new Error(`Expected 401 for unauth review patch, got: ${unauthReviewRes.status}`);
    }
    console.log('  ✓ PASS: PATCH /api/v1/projects/:id/review rejected with 401');

    // -------------------------------------------------------------
    // Scenario 2: Student Access Denial
    // -------------------------------------------------------------
    console.log('\nScenario 2: Student Access Denial');
    const studentQueueRes = await studentClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    if (studentQueueRes.status !== 403) {
      throw new Error(`Expected 403 for student review-queue, got: ${studentQueueRes.status}`);
    }
    console.log('  ✓ PASS: Student denied GET /api/v1/projects/review-queue with 403');

    const studentReviewRes = await studentClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${fakeId}/review`,
      headers: { 'x-csrf-token': studentCsrf },
      body: { status: 'approved' },
    });
    if (studentReviewRes.status !== 403) {
      throw new Error(`Expected 403 for student review patch, got: ${studentReviewRes.status}`);
    }
    console.log('  ✓ PASS: Student denied PATCH /api/v1/projects/:id/review with 403');

    // -------------------------------------------------------------
    // Scenario 3: CSRF Defense on Review Endpoint
    // -------------------------------------------------------------
    console.log('\nScenario 3: CSRF Defense on Review Endpoint');
    const noCsrfRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${fakeId}/review`,
      body: { status: 'under_review' },
    });
    if (noCsrfRes.status !== 403) {
      throw new Error(`Expected 403 for missing CSRF on review, got: ${noCsrfRes.status}`);
    }
    console.log('  ✓ PASS: Faculty review request without CSRF token rejected with 403');

    // -------------------------------------------------------------
    // Setup Projects for Workflow Testing
    // -------------------------------------------------------------
    console.log('\n--- Setting up test projects via Student Submission API ---');
    // Project 1 (Guided by Faculty A)
    const p1Payload = {
      title: 'Automated Microgrid Inverter Control via CAN Bus',
      summary: 'Decentralized inverter phase synchronization utilizing CAN 2.0B bus and STM32 microcontroller.',
      abstract: 'This project addresses renewable microgrid stability with an autonomous inverter synchronization architecture. Results demonstrate harmonic distortion reduction to below 2.8%.',
      academicYear: '2025-2026',
      semester: 7,
      laboratory: 'Power Electronics Laboratory',
      category: 'Power Electronics & Renewable Energy',
      tags: ['microgrid', 'inverter', 'can-bus'],
      facultyGuides: [
        { faculty: facultyA._id.toString(), name: 'Prof. Alice Guide', designation: 'Professor', department: 'Electronics & Communication Engineering' },
      ],
    };
    const p1Res = await studentClient.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': studentCsrf },
      body: p1Payload,
    });
    if (p1Res.status !== 201) {
      throw new Error(`Project 1 submission failed: ${p1Res.status}`);
    }
    const project1 = p1Res.body.data.project;
    createdProjectIds.push(project1.id);

    // Project 2 (Guided by Faculty B)
    const p2Payload = {
      title: 'Neuromorphic Edge Accelerator for Ultrasonic Sonar',
      summary: 'FPGA-accelerated spiked neural network processing low-power ultrasonic sonar reflections.',
      abstract: 'This project proposes a spatial mapping node using Xilinx Artix-7 FPGA and spiking neural networks, reducing inference latency by 4.2x compared to Cortex-M4.',
      academicYear: '2025-2026',
      semester: 8,
      laboratory: 'VLSI Design & Embedded Architecture Lab',
      category: 'VLSI & Microelectronics',
      tags: ['fpga', 'neuromorphic', 'sonar'],
      facultyGuides: [
        { faculty: facultyB._id.toString(), name: 'Prof. Bob Evaluator', designation: 'Associate Professor', department: 'Electronics & Communication Engineering' },
      ],
    };
    const p2Res = await studentClient.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': studentCsrf },
      body: p2Payload,
    });
    if (p2Res.status !== 201) {
      throw new Error(`Project 2 submission failed: ${p2Res.status}`);
    }
    const project2 = p2Res.body.data.project;
    createdProjectIds.push(project2.id);

    console.log(`✓ Project 1 created (ID: ${project1.id}, Guide: Faculty A)`);
    console.log(`✓ Project 2 created (ID: ${project2.id}, Guide: Faculty B)`);

    // -------------------------------------------------------------
    // Scenario 4: Faculty Scoped Review Queue & Authorization Boundaries
    // -------------------------------------------------------------
    console.log('\nScenario 4: Faculty Authorization Boundaries & Queue Scoping');
    // Faculty A queue
    const queueARes = await facultyClientA.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    if (queueARes.status !== 200) {
      throw new Error(`Faculty A queue failed with status: ${queueARes.status}`);
    }
    const queueAIds = queueARes.body.data.projects.map((p) => p.id);
    if (!queueAIds.includes(project1.id)) {
      throw new Error('Project 1 missing from Faculty A queue!');
    }
    if (queueAIds.includes(project2.id)) {
      throw new Error('SECURITY VIOLATION: Project 2 (guided by Faculty B) leaked into Faculty A queue!');
    }
    console.log('  ✓ PASS: Faculty A review queue only contains Project 1 (scoped authorization)');

    // Faculty B queue
    const queueBRes = await facultyClientB.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    if (queueBRes.status !== 200) {
      throw new Error(`Faculty B queue failed with status: ${queueBRes.status}`);
    }
    const queueBIds = queueBRes.body.data.projects.map((p) => p.id);
    if (!queueBIds.includes(project2.id)) {
      throw new Error('Project 2 missing from Faculty B queue!');
    }
    if (queueBIds.includes(project1.id)) {
      throw new Error('SECURITY VIOLATION: Project 1 (guided by Faculty A) leaked into Faculty B queue!');
    }
    console.log('  ✓ PASS: Faculty B review queue only contains Project 2');

    // Admin queue (sees both)
    const adminQueueRes = await adminClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    if (adminQueueRes.status !== 200) {
      throw new Error(`Admin queue failed: ${adminQueueRes.status}`);
    }
    const adminQueueIds = adminQueueRes.body.data.projects.map((p) => p.id);
    if (!adminQueueIds.includes(project1.id) || !adminQueueIds.includes(project2.id)) {
      throw new Error('Admin queue missing submitted projects!');
    }
    console.log('  ✓ PASS: Admin review queue contains both Project 1 and Project 2 (global institutional scope)');

    // Faculty A attempts to review Project 2 (guided by Faculty B) -> MUST BE REJECTED
    const crossReviewRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'under_review' },
    });
    if (crossReviewRes.status !== 403) {
      throw new Error(`Expected 403 for unauthorized cross-faculty review, got: ${crossReviewRes.status}`);
    }
    console.log('  ✓ PASS: Unauthorized cross-faculty review rejected with 403');

    // -------------------------------------------------------------
    // Scenario 5: Self-Review Prevention
    // -------------------------------------------------------------
    console.log('\nScenario 5: Self-Review Prevention');
    // Admin submits their own project
    const adminSelfProjPayload = {
      title: 'Admin Submitted Research Project',
      summary: 'Self-submitted project by administrator to test self-review prohibition.',
      abstract: 'Testing that even an administrator or faculty guide cannot approve or advance their own submitted projects.',
      academicYear: '2025-2026',
      semester: 6,
      laboratory: 'Administration Test Lab',
      category: 'Other',
    };
    const adminProjRes = await adminClient.request({
      method: 'POST',
      path: '/api/v1/projects',
      headers: { 'x-csrf-token': adminCsrf },
      body: adminSelfProjPayload,
    });
    if (adminProjRes.status !== 201) {
      throw new Error(`Admin self project submission failed: ${adminProjRes.status}`);
    }
    const selfProject = adminProjRes.body.data.project;
    createdProjectIds.push(selfProject.id);

    // Admin attempts to review their own project
    const adminSelfReviewRes = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${selfProject.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: { status: 'under_review' },
    });
    if (adminSelfReviewRes.status !== 403) {
      throw new Error(`Expected 403 for self-review attempt, got: ${adminSelfReviewRes.status}`);
    }
    console.log('  ✓ PASS: Project owner self-review strictly rejected with 403');

    // Check that self-submitted project is excluded from their review queue
    const adminQueueAfterRes = await adminClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue',
    });
    const adminQueueAfterIds = adminQueueAfterRes.body.data.projects.map((p) => p.id);
    if (adminQueueAfterIds.includes(selfProject.id)) {
      throw new Error('Self-submitted project appeared in owner review queue!');
    }
    console.log('  ✓ PASS: Self-submitted projects excluded from review queue');

    // -------------------------------------------------------------
    // Scenario 6: Invalid State Transitions & Duplicate Decisions
    // -------------------------------------------------------------
    console.log('\nScenario 6: Invalid Transitions & Duplicate Decision Defense');
    // Direct jump from 'submitted' to 'approved' without 'under_review' -> REJECTED
    const directApproveRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'approved' },
    });
    if (directApproveRes.status !== 400 || !directApproveRes.body.message.includes('Invalid state transition')) {
      throw new Error(`Expected 400 for direct jump submitted->approved, got: ${directApproveRes.status}`);
    }
    console.log('  ✓ PASS: Direct jump from "submitted" to "approved" rejected with 400');

    // Direct jump from 'submitted' to 'rejected' without 'under_review' -> REJECTED
    const directRejectRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'rejected', reviewFeedback: 'Direct rejection attempt without review' },
    });
    if (directRejectRes.status !== 400 || !directRejectRes.body.message.includes('Invalid state transition')) {
      throw new Error(`Expected 400 for direct jump submitted->rejected, got: ${directRejectRes.status}`);
    }
    console.log('  ✓ PASS: Direct jump from "submitted" to "rejected" rejected with 400');

    // Duplicate decision: project is 'submitted', requesting 'submitted' -> REJECTED
    const dupSubmittedRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'submitted' },
    });
    if (dupSubmittedRes.status !== 400) {
      throw new Error(`Expected 400 for duplicate submitted status, got: ${dupSubmittedRes.status}`);
    }
    console.log('  ✓ PASS: Duplicate state request rejected with 400');

    // -------------------------------------------------------------
    // Scenario 7: Valid Review Pipeline (submitted -> under_review -> approved)
    // -------------------------------------------------------------
    console.log('\nScenario 7: Valid Review Pipeline: submitted -> under_review -> approved');
    // Step 7a: Move Project 1 to 'under_review'
    const startReviewRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'under_review' },
    });
    if (startReviewRes.status !== 200) {
      throw new Error(`Failed to move to under_review: ${startReviewRes.status}`);
    }
    const reviewedProj1 = startReviewRes.body.data.project;
    if (reviewedProj1.status !== 'under_review') {
      throw new Error(`Expected status under_review, got: ${reviewedProj1.status}`);
    }
    if (reviewedProj1.reviewedBy?.id !== facultyA._id.toString()) {
      throw new Error(`Expected reviewedBy to match Faculty A, got: ${reviewedProj1.reviewedBy?.id}`);
    }
    console.log('  ✓ PASS: Project 1 transitioned to "under_review" with reviewer bound to server session');

    // Step 7b: Verify Public API isolation while 'under_review'
    const publicListRes1 = await unauthClient.request({ method: 'GET', path: '/api/v1/projects' });
    const publicIds1 = publicListRes1.body.data.projects.map((p) => p.id);
    if (publicIds1.includes(project1.id)) {
      throw new Error('Project under_review leaked into public repository list!');
    }
    const publicDetailRes1 = await unauthClient.request({ method: 'GET', path: `/api/v1/projects/${project1.slug}` });
    if (publicDetailRes1.status !== 404) {
      throw new Error(`Expected 404 on public slug while under_review, got: ${publicDetailRes1.status}`);
    }
    console.log('  ✓ PASS: Project under_review strictly isolated from public repository (404 Not Found)');

    // Step 7c: Approve Project 1 (under_review -> approved)
    const approveRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'approved', reviewFeedback: 'Exceptional inverter design and simulation data. Approved.' },
    });
    if (approveRes.status !== 200) {
      throw new Error(`Failed to approve project: ${approveRes.status}`);
    }
    const approvedProj1 = approveRes.body.data.project;
    if (approvedProj1.status !== 'approved') {
      throw new Error(`Expected status approved, got: ${approvedProj1.status}`);
    }
    console.log('  ✓ PASS: Project 1 transitioned to "approved"');

    // Step 7d: Verify Public API accessibility once 'approved'
    const publicListRes2 = await unauthClient.request({ method: 'GET', path: '/api/v1/projects' });
    const publicIds2 = publicListRes2.body.data.projects.map((p) => p.id);
    if (!publicIds2.includes(project1.id)) {
      throw new Error('Approved project missing from public repository list!');
    }
    const publicDetailRes2 = await unauthClient.request({ method: 'GET', path: `/api/v1/projects/${project1.slug}` });
    if (publicDetailRes2.status !== 200) {
      throw new Error(`Expected 200 on public slug once approved, got: ${publicDetailRes2.status}`);
    }
    console.log('  ✓ PASS: Approved project immediately accessible via GET /api/v1/projects and /api/v1/projects/:slug');

    // Step 7e: Verify duplicate decision on approved project is rejected
    const dupApproveRes = await facultyClientA.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project1.id}/review`,
      headers: { 'x-csrf-token': facultyACsrf },
      body: { status: 'approved' },
    });
    if (dupApproveRes.status !== 400) {
      throw new Error(`Expected 400 for duplicate approval, got: ${dupApproveRes.status}`);
    }
    console.log('  ✓ PASS: Duplicate approval attempt on already approved project rejected with 400');

    // -------------------------------------------------------------
    // Scenario 8: Rejection Validation & Pipeline (submitted -> under_review -> rejected)
    // -------------------------------------------------------------
    console.log('\nScenario 8: Rejection Validation & Pipeline on Project 2');
    // Step 8a: Admin transitions Project 2 to under_review
    const startReviewP2 = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: { status: 'under_review' },
    });
    if (startReviewP2.status !== 200) {
      throw new Error(`Admin failed to set Project 2 under_review: ${startReviewP2.status}`);
    }
    console.log('  ✓ PASS: Admin set Project 2 to "under_review"');

    // Step 8b: Attempt to reject without reviewFeedback -> REJECTED
    const rejectNoFeedbackRes = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: { status: 'rejected' },
    });
    if (rejectNoFeedbackRes.status !== 400 || !rejectNoFeedbackRes.body.message.includes('feedback')) {
      throw new Error(`Expected 400 for rejection without feedback, got: ${rejectNoFeedbackRes.status}`);
    }
    console.log('  ✓ PASS: Rejection without feedback rejected with 400');

    // Step 8c: Attempt to reject with too short feedback (< 10 chars) -> REJECTED
    const rejectShortFeedbackRes = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: { status: 'rejected', reviewFeedback: 'Bad idea' },
    });
    if (rejectShortFeedbackRes.status !== 400 || !rejectShortFeedbackRes.body.message.includes('feedback')) {
      throw new Error(`Expected 400 for rejection with short feedback, got: ${rejectShortFeedbackRes.status}`);
    }
    console.log('  ✓ PASS: Rejection with feedback shorter than 10 characters rejected with 400');

    // Step 8d: Reject with meaningful feedback -> SUCCESS
    const rejectRes = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: {
        status: 'rejected',
        reviewFeedback: 'The FPGA timing constraints and clock domain crossings require revision before lab deployment.',
      },
    });
    if (rejectRes.status !== 200) {
      throw new Error(`Expected 200 for valid rejection, got: ${rejectRes.status}`);
    }
    const rejectedProj2 = rejectRes.body.data.project;
    if (rejectedProj2.status !== 'rejected') {
      throw new Error(`Expected status 'rejected', got: ${rejectedProj2.status}`);
    }
    if (!rejectedProj2.reviewFeedback.includes('timing constraints')) {
      throw new Error(`Feedback not persisted correctly: ${rejectedProj2.reviewFeedback}`);
    }
    console.log('  ✓ PASS: Project 2 successfully rejected with meaningful review feedback recorded');

    // Step 8e: Verify Rejected project remains isolated from public repository
    const publicDetailRes3 = await unauthClient.request({ method: 'GET', path: `/api/v1/projects/${project2.slug}` });
    if (publicDetailRes3.status !== 404) {
      throw new Error(`Expected 404 on public slug for rejected project, got: ${publicDetailRes3.status}`);
    }
    console.log('  ✓ PASS: Rejected project remains excluded from public repository (404 Not Found)');

    // Step 8f: Verify Student sees the rejection and review feedback in my-submissions
    const mySubmissionsRes = await studentClient.request({ method: 'GET', path: '/api/v1/projects/my-submissions' });
    const studentSubmissions = mySubmissionsRes.body.data.submissions;
    const foundRejected = studentSubmissions.find((s) => s.id === project2.id);
    if (!foundRejected || foundRejected.status !== 'rejected' || !foundRejected.reviewFeedback) {
      throw new Error('Student cannot see rejection status or feedback in my-submissions!');
    }
    console.log('  ✓ PASS: Student successfully retrieves rejection status and reviewFeedback via my-submissions');

    // Step 8g: Attempt to transition rejected project to approved -> REJECTED
    const postRejectTransitionRes = await adminClient.request({
      method: 'PATCH',
      path: `/api/v1/projects/${project2.id}/review`,
      headers: { 'x-csrf-token': adminCsrf },
      body: { status: 'approved' },
    });
    if (postRejectTransitionRes.status !== 400) {
      throw new Error(`Expected 400 for modifying finalized rejected project, got: ${postRejectTransitionRes.status}`);
    }
    console.log('  ✓ PASS: Modifying finalized rejected project rejected with 400');

    // -------------------------------------------------------------
    // Scenario 9: Review Queue Filtering
    // -------------------------------------------------------------
    console.log('\nScenario 9: Review Queue Status & Department Filtering');
    // Query approved only
    const approvedQueueRes = await adminClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue?status=approved',
    });
    const approvedIds = approvedQueueRes.body.data.projects.map((p) => p.id);
    if (!approvedIds.includes(project1.id) || approvedIds.includes(project2.id)) {
      throw new Error('Status filter ?status=approved returned unexpected project IDs');
    }
    console.log('  ✓ PASS: Queue filter ?status=approved returned approved projects only');

    // Query rejected only
    const rejectedQueueRes = await adminClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue?status=rejected',
    });
    const rejectedIds = rejectedQueueRes.body.data.projects.map((p) => p.id);
    if (!rejectedIds.includes(project2.id) || rejectedIds.includes(project1.id)) {
      throw new Error('Status filter ?status=rejected returned unexpected project IDs');
    }
    console.log('  ✓ PASS: Queue filter ?status=rejected returned rejected projects only');

    // Query non-existent department
    const emptyDeptQueueRes = await adminClient.request({
      method: 'GET',
      path: '/api/v1/projects/review-queue?status=all&department=Mechanical%20Engineering',
    });
    if (emptyDeptQueueRes.body.data.projects.length !== 0) {
      throw new Error('Department filter should have returned 0 results');
    }
    console.log('  ✓ PASS: Queue filter ?department correctly filters by academic department');

    // -------------------------------------------------------------
    // Cleanup
    // -------------------------------------------------------------
    console.log('\nCleaning up temporary test records...');
    const delProj = await Project.deleteMany({ _id: { $in: createdProjectIds } });
    console.log(`  ✓ Removed ${delProj.deletedCount} temporary project record(s)`);

    const delUsers = await User.deleteMany({ _id: { $in: createdUserIds } });
    console.log(`  ✓ Removed ${delUsers.deletedCount} temporary user record(s)`);

    console.log('\n=== ALL FACULTY & ADMIN PROJECT REVIEW TESTS PASSED SUCCESSFULLY ===');
  } catch (error) {
    console.error('\n❌ Test failure:', error);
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

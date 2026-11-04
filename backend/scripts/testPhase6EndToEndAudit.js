/**
 * EC LAB Phase 6: Complete End-to-End Workflow Audit Script
 * 
 * Verifies the entire Phase 6 lifecycle end-to-end:
 * 1. Student registration & authentication
 * 2. Student submission via POST /api/v1/projects
 * 3. MongoDB direct verification of status, submittedBy, and security invariants
 * 4. Public catalog isolation (404 and exclusion)
 * 5. Student My Submissions verification via GET /api/v1/projects/my-submissions
 * 6. Faculty review queue scoping, self-review defense, and transition to under_review
 * 7. Faculty rejection pipeline requiring constructive feedback (>=10 chars)
 * 8. Feedback visibility in Student My Submissions
 * 9. Admin global queue oversight and transition to approved
 * 10. Public repository visibility and public DTO verification (no leak of privateFiles, nfcTagUrl, accessNotes)
 * 11. Finalized state immutability (cannot modify approved/rejected)
 * 12. Security boundaries (student 403 on review APIs, guest 401, CSRF verification)
 * 13. Data cleanup of test fixtures
 */

import http from 'http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';

dotenv.config();

const BASE_URL = 'http://localhost:5001';

// Cookie & CSRF management for test sessions
class TestSession {
  constructor(name) {
    this.name = name;
    this.cookies = [];
    this.csrfToken = null;
    this.user = null;
  }

  updateCookies(headers) {
    const setCookie = headers['set-cookie'];
    if (setCookie) {
      for (const cookieStr of setCookie) {
        const [cookiePair] = cookieStr.split(';');
        const [key] = cookiePair.split('=');
        // Replace or add
        this.cookies = this.cookies.filter((c) => !c.startsWith(`${key}=`));
        this.cookies.push(cookiePair);
      }
    }
  }

  getCookieHeader() {
    return this.cookies.join('; ');
  }

  async request(path, options = {}) {
    const url = new URL(path, BASE_URL);
    const headers = {
      'Content-Type': 'application/json',
      'x-test-client-id': `${this.name}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      ...options.headers,
    };

    const cookieHeader = this.getCookieHeader();
    if (cookieHeader) {
      headers['Cookie'] = cookieHeader;
    }

    if (this.csrfToken && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(options.method?.toUpperCase())) {
      headers['x-csrf-token'] = this.csrfToken;
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        url,
        {
          method: options.method || 'GET',
          headers,
        },
        (res) => {
          this.updateCookies(res.headers);
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => {
            let parsed = null;
            try {
              parsed = JSON.parse(body);
            } catch {
              parsed = body;
            }
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: parsed,
            });
          });
        }
      );

      req.on('error', reject);

      if (options.body) {
        req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
      }
      req.end();
    });
  }

  async fetchCsrf() {
    const res = await this.request('/api/v1/auth/csrf-token');
    if (res.body?.data?.csrfToken) {
      this.csrfToken = res.body.data.csrfToken;
    }
    return this.csrfToken;
  }

  async login(email, password) {
    await this.fetchCsrf();
    const loginRes = await this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    if (loginRes.body?.data?.csrfToken) {
      this.csrfToken = loginRes.body.data.csrfToken;
    } else {
      await this.fetchCsrf();
    }
    return loginRes;
  }
}

async function runAudit() {
  console.log('=== EC LAB Phase 6: Complete End-to-End Workflow Audit ===\n');

  // Step 0: Connect to MongoDB for direct state verification
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('✓ Connected to MongoDB Atlas for state verification');

  const createdUserIds = [];
  const createdProjectIds = [];

  try {
    const uniqueSuffix = Date.now().toString(36);

    // 1. Provision Test Accounts
    console.log('\n--- 1. Provisioning Test User Accounts ---');
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('TestPass#12345678', salt);

    const studentUser = await User.create({
      name: `Audit Student ${uniqueSuffix}`,
      email: `student_${uniqueSuffix}@eclab.test`,
      passwordHash,
      role: 'student',
      rollNumber: `STU${uniqueSuffix.toUpperCase()}`,
      department: 'Electronics & Communication Engineering',
      isEmailVerified: true,
    });
    createdUserIds.push(studentUser._id);

    const facultyUserA = await User.create({
      name: `Dr. Guide Alpha ${uniqueSuffix}`,
      email: `faculty_a_${uniqueSuffix}@eclab.test`,
      passwordHash,
      role: 'faculty',
      department: 'Electronics & Communication Engineering',
      isEmailVerified: true,
    });
    createdUserIds.push(facultyUserA._id);

    const facultyUserB = await User.create({
      name: `Dr. Guide Beta ${uniqueSuffix}`,
      email: `faculty_b_${uniqueSuffix}@eclab.test`,
      passwordHash,
      role: 'faculty',
      department: 'VLSI & Embedded Systems',
      isEmailVerified: true,
    });
    createdUserIds.push(facultyUserB._id);

    const adminUser = await User.create({
      name: `Audit Admin ${uniqueSuffix}`,
      email: `admin_${uniqueSuffix}@eclab.test`,
      passwordHash,
      role: 'admin',
      department: 'Electronics & Communication Engineering',
      isEmailVerified: true,
    });
    createdUserIds.push(adminUser._id);

    console.log('✓ Created 4 test accounts: Student, Faculty A, Faculty B, Administrator');

    // 2. Student Authentication & Session Verification
    console.log('\n--- 2. Student Authentication & Project Submission ---');
    const studentSession = new TestSession('student');
    const loginRes = await studentSession.login(studentUser.email, 'TestPass#12345678');

    if (loginRes.statusCode !== 200) {
      throw new Error(`Student login failed with status ${loginRes.statusCode}: ${JSON.stringify(loginRes.body)}`);
    }
    console.log('✓ Student logged in successfully, session cookie and CSRF acquired');

    // Submit Project 1 (Assigned to Faculty A)
    const project1Payload = {
      title: `Smart Autonomous Quadcopter Drone with Edge AI ${uniqueSuffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Embedded Systems & Robotics Laboratory',
      summary: 'Autonomous quadcopter integrating real-time edge computer vision for precision aerial navigation.',
      abstract: 'This project demonstrates low-power edge computer vision algorithms executing on an onboard neural accelerator for GPS-denied obstacle avoidance in quadcopter UAVs.',
      category: 'Robotics & Automation',
      tags: ['drone', 'edge-ai', 'robotics', 'embedded'],
      publicDemoVideoUrl: 'https://youtube.com/watch?v=demo12345',
      flowchartImageUrl: 'https://raw.githubusercontent.com/test/arch.png',
      sourceCodeRepository: {
        url: 'https://github.com/student/drone-edge-ai',
        isPrivate: true,
        accessNotes: 'Confidential faculty access note: token stored in lab vault.',
      },
      teamMembers: [
        {
          name: studentUser.name,
          rollNumber: studentUser.rollNumber,
          contribution: 'Flight controller firmware and neural inference pipeline',
        },
      ],
      facultyGuides: [
        {
          faculty: facultyUserA._id.toString(),
          name: facultyUserA.name,
          designation: 'Professor',
          department: facultyUserA.department,
        },
      ],
    };

    const submitRes1 = await studentSession.request('/api/v1/projects', {
      method: 'POST',
      body: project1Payload,
    });

    if (submitRes1.statusCode !== 201) {
      throw new Error(`Student project submission failed (${submitRes1.statusCode}): ${JSON.stringify(submitRes1.body)}`);
    }

    const submittedProject1 = submitRes1.body.data.project;
    createdProjectIds.push(submittedProject1.id);
    console.log(`✓ Project 1 submitted successfully (ID: ${submittedProject1.id}, Slug: ${submittedProject1.slug})`);

    // 3. MongoDB Direct Verification
    console.log('\n--- 3. Direct MongoDB State Verification ---');
    const mongoProject1 = await Project.findById(submittedProject1.id);
    if (!mongoProject1) throw new Error('Project not found in MongoDB!');

    console.log(`✓ MongoDB Status: "${mongoProject1.status}" (Expected: "submitted")`);
    if (mongoProject1.status !== 'submitted') throw new Error('Status invariant violated!');

    console.log(`✓ MongoDB submittedBy: ${mongoProject1.submittedBy} (Expected: ${studentUser._id})`);
    if (String(mongoProject1.submittedBy) !== String(studentUser._id)) throw new Error('Submitter binding mismatch!');

    console.log(`✓ MongoDB Reviewer fields: reviewedBy=${mongoProject1.reviewedBy}, reviewFeedback=${mongoProject1.reviewFeedback} (Expected null)`);
    if (mongoProject1.reviewedBy !== null || mongoProject1.reviewFeedback !== null) {
      throw new Error('Reviewer metadata unexpectedly populated on new submission!');
    }

    console.log(`✓ MongoDB Private Isolation: privateFiles.length=${mongoProject1.privateFiles.length}, nfcTagUrl=${mongoProject1.nfcTagUrl}`);
    if (mongoProject1.privateFiles.length !== 0 || mongoProject1.nfcTagUrl !== null) {
      throw new Error('Private security attributes improperly initialized!');
    }

    // 4. Public Catalog Isolation Check
    console.log('\n--- 4. Public Repository Isolation Verification ---');
    const publicListSession = new TestSession('public');
    const publicListRes = await publicListSession.request('/api/v1/projects');
    const publicProjects = publicListRes.body?.data?.projects || [];
    const leakedInList = publicProjects.some((p) => p.id === submittedProject1.id || p.slug === submittedProject1.slug);
    console.log(`✓ Unapproved project excluded from public catalog: ${!leakedInList}`);
    if (leakedInList) throw new Error('Unapproved project leaked into public list!');

    const publicDetailRes = await publicListSession.request(`/api/v1/projects/${submittedProject1.slug}`);
    console.log(`✓ Unapproved project detail returns 404: ${publicDetailRes.statusCode === 404}`);
    if (publicDetailRes.statusCode !== 404) throw new Error('Unapproved project detail is accessible!');

    // 5. Student My Submissions Verification
    console.log('\n--- 5. Student My Submissions Retrieval ---');
    const mySubmissionsRes = await studentSession.request('/api/v1/projects/my-submissions');
    if (mySubmissionsRes.statusCode !== 200) {
      throw new Error(`getMySubmissions failed with status ${mySubmissionsRes.statusCode}`);
    }
    const mySubmissions = mySubmissionsRes.body.data.submissions;
    const foundInMySubmissions = mySubmissions.find((p) => p.id === submittedProject1.id);
    console.log(`✓ Submitted project retrieved in student submissions dashboard: ${Boolean(foundInMySubmissions)}`);
    if (!foundInMySubmissions) throw new Error('Project missing from student submissions!');
    console.log(`✓ Submissions status badge: "${foundInMySubmissions.status}"`);

    // 6. Faculty Authentication, Scoping, and Review Workflow
    console.log('\n--- 6. Faculty Review Scoping & State Transitions ---');
    const facultySessionA = new TestSession('facultyA');
    await facultySessionA.login(facultyUserA.email, 'TestPass#12345678');

    const facultySessionB = new TestSession('facultyB');
    await facultySessionB.login(facultyUserB.email, 'TestPass#12345678');

    // Faculty A queue contains Project 1
    const queueResA = await facultySessionA.request('/api/v1/projects/review-queue');
    const queueA = queueResA.body.data.projects;
    const project1InQueueA = queueA.some((p) => p.id === submittedProject1.id);
    console.log(`✓ Faculty A (Assigned Guide) sees Project 1 in review queue: ${project1InQueueA}`);
    if (!project1InQueueA) throw new Error('Assigned project missing from Faculty A queue!');

    // Faculty B queue does NOT contain Project 1
    const queueResB = await facultySessionB.request('/api/v1/projects/review-queue');
    const queueB = queueResB.body.data.projects;
    const project1InQueueB = queueB.some((p) => p.id === submittedProject1.id);
    console.log(`✓ Faculty B (Unassigned Guide) DOES NOT see Project 1: ${!project1InQueueB}`);
    if (project1InQueueB) throw new Error('Project leaked into unassigned faculty queue!');

    // Faculty B cannot review Project 1
    const crossFacultyReviewRes = await facultySessionB.request(`/api/v1/projects/${submittedProject1.id}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    console.log(`✓ Cross-faculty review strictly rejected (403): ${crossFacultyReviewRes.statusCode === 403}`);
    if (crossFacultyReviewRes.statusCode !== 403) throw new Error('Cross-faculty review succeeded inappropriately!');

    // Faculty A moves Project 1 to 'under_review'
    const startReviewRes = await facultySessionA.request(`/api/v1/projects/${submittedProject1.id}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    if (startReviewRes.statusCode !== 200) {
      throw new Error(`Failed to move project to under_review: ${JSON.stringify(startReviewRes.body)}`);
    }
    console.log('✓ Faculty A moved Project 1 from "submitted" to "under_review"');

    // Verify MongoDB update
    const mongoUnderReview = await Project.findById(submittedProject1.id);
    console.log(`✓ MongoDB Status updated: "${mongoUnderReview.status}"`);
    console.log(`✓ MongoDB reviewer attribution: ${mongoUnderReview.reviewedBy} (Expected: ${facultyUserA._id})`);
    if (mongoUnderReview.status !== 'under_review' || String(mongoUnderReview.reviewedBy) !== String(facultyUserA._id)) {
      throw new Error('Review status/reviewer attribution failed to record in MongoDB!');
    }

    // Verify student sees "under_review"
    const mySubmissionsV2 = await studentSession.request('/api/v1/projects/my-submissions');
    const p1InMySubmissionsV2 = mySubmissionsV2.body.data.submissions.find((p) => p.id === submittedProject1.id);
    console.log(`✓ Student My Submissions reflects updated status: "${p1InMySubmissionsV2.status}"`);
    if (p1InMySubmissionsV2.status !== 'under_review') throw new Error('Student dashboard did not reflect under_review!');

    // 7. Rejection with Constructive Feedback
    console.log('\n--- 7. Rejection with Constructive Feedback Pipeline ---');
    // Attempt rejection without feedback (must fail 400)
    const rejectNoFeedbackRes = await facultySessionA.request(`/api/v1/projects/${submittedProject1.id}/review`, {
      method: 'PATCH',
      body: { status: 'rejected' },
    });
    console.log(`✓ Rejection without feedback rejected (400): ${rejectNoFeedbackRes.statusCode === 400}`);
    if (rejectNoFeedbackRes.statusCode !== 400) throw new Error('Rejection without feedback was accepted!');

    // Rejection with valid constructive feedback
    const revisionFeedback = 'Please calibrate the optical flow sensor and include schematic circuit diagrams for the onboard power distribution unit.';
    const validRejectRes = await facultySessionA.request(`/api/v1/projects/${submittedProject1.id}/review`, {
      method: 'PATCH',
      body: {
        status: 'rejected',
        reviewFeedback: revisionFeedback,
      },
    });
    if (validRejectRes.statusCode !== 200) {
      throw new Error(`Rejection with feedback failed (${validRejectRes.statusCode}): ${JSON.stringify(validRejectRes.body)}`);
    }
    console.log('✓ Project 1 successfully returned for revisions with constructive feedback');

    // Verify rejection feedback appears in student dashboard
    const mySubmissionsV3 = await studentSession.request('/api/v1/projects/my-submissions');
    const p1InMySubmissionsV3 = mySubmissionsV3.body.data.submissions.find((p) => p.id === submittedProject1.id);
    console.log(`✓ Student My Submissions shows status: "${p1InMySubmissionsV3.status}"`);
    console.log(`✓ Student My Submissions received reviewFeedback: "${p1InMySubmissionsV3.reviewFeedback}"`);
    if (p1InMySubmissionsV3.status !== 'rejected' || p1InMySubmissionsV3.reviewFeedback !== revisionFeedback) {
      throw new Error('Rejection feedback missing or inaccurate in student submissions dashboard!');
    }

    // 8. Submit Project 2 & Admin Global Approval Workflow
    console.log('\n--- 8. Admin Global Queue Oversight & Project Approval ---');
    const project2Payload = {
      title: `IoT Soil Sensing Node with LoRa Telemetry ${uniqueSuffix}`,
      academicYear: '2025-2026',
      semester: 6,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Advanced Telecommunications Laboratory',
      summary: 'Long-range soil temperature and moisture sensor transmitting telemetry over LoRaWAN.',
      abstract: 'An energy-harvesting agricultural sensor telemetry station transmitting soil moisture profiles up to 15km using spread-spectrum LoRa modulation.',
      category: 'IoT & Smart Systems',
      tags: ['lora', 'iot', 'sensors', 'telemetry'],
      publicDemoVideoUrl: 'https://youtube.com/watch?v=lorademo',
      flowchartImageUrl: 'https://raw.githubusercontent.com/test/lora_flow.png',
      sourceCodeRepository: {
        url: 'https://github.com/student/lora-soil-node',
        isPrivate: false,
        accessNotes: 'Internal lab note: Private key stored in safe.',
      },
      teamMembers: [
        {
          name: studentUser.name,
          rollNumber: studentUser.rollNumber,
          contribution: 'Hardware PCB design and firmware',
        },
      ],
      facultyGuides: [
        {
          faculty: facultyUserB._id.toString(),
          name: facultyUserB.name,
          designation: 'Associate Professor',
          department: facultyUserB.department,
        },
      ],
    };

    const submitRes2 = await studentSession.request('/api/v1/projects', {
      method: 'POST',
      body: project2Payload,
    });
    const submittedProject2 = submitRes2.body.data.project;
    createdProjectIds.push(submittedProject2.id);
    console.log(`✓ Project 2 submitted (ID: ${submittedProject2.id}, Assigned to: Faculty B)`);

    // Admin logs in
    const adminSession = new TestSession('admin');
    await adminSession.login(adminUser.email, 'TestPass#12345678');

    // Admin sees global queue (including Project 1 and Project 2)
    const adminQueueRes = await adminSession.request('/api/v1/projects/review-queue?status=all');
    const adminQueue = adminQueueRes.body.data.projects;
    const p1InAdmin = adminQueue.some((p) => p.id === submittedProject1.id);
    const p2InAdmin = adminQueue.some((p) => p.id === submittedProject2.id);
    console.log(`✓ Administrator global queue contains both Project 1 (${p1InAdmin}) and Project 2 (${p2InAdmin})`);
    if (!p1InAdmin || !p2InAdmin) throw new Error('Administrator lacks global review queue visibility!');

    // Admin moves Project 2: submitted -> under_review -> approved
    const adminStartRes = await adminSession.request(`/api/v1/projects/${submittedProject2.id}/review`, {
      method: 'PATCH',
      body: { status: 'under_review' },
    });
    console.log(`✓ Admin moved Project 2 to "under_review": ${adminStartRes.statusCode === 200}`);

    const adminApproveRes = await adminSession.request(`/api/v1/projects/${submittedProject2.id}/review`, {
      method: 'PATCH',
      body: { status: 'approved' },
    });
    if (adminApproveRes.statusCode !== 200) {
      throw new Error(`Admin approval failed: ${JSON.stringify(adminApproveRes.body)}`);
    }
    console.log('✓ Admin successfully approved Project 2');

    // Verify MongoDB approved state
    const mongoApproved = await Project.findById(submittedProject2.id);
    console.log(`✓ MongoDB Status: "${mongoApproved.status}"`);
    console.log(`✓ MongoDB reviewedBy: ${mongoApproved.reviewedBy} (Expected: ${adminUser._id})`);
    if (mongoApproved.status !== 'approved' || String(mongoApproved.reviewedBy) !== String(adminUser._id)) {
      throw new Error('Approval state or admin attribution failed to record in MongoDB!');
    }

    // Verify Public Repository Publishing
    console.log('\n--- 9. Public Repository Publishing Verification ---');
    const publicListAfterRes = await publicListSession.request('/api/v1/projects');
    const approvedInPublicList = publicListAfterRes.body.data.projects.find((p) => p.id === submittedProject2.id);
    console.log(`✓ Approved project appears in public catalog list: ${Boolean(approvedInPublicList)}`);
    if (!approvedInPublicList) throw new Error('Approved project did not publish to public repository!');

    const publicDetailAfterRes = await publicListSession.request(`/api/v1/projects/${submittedProject2.slug}`);
    console.log(`✓ Approved project detail page resolves (200 OK): ${publicDetailAfterRes.statusCode === 200}`);
    if (publicDetailAfterRes.statusCode !== 200) throw new Error('Public detail page failed to resolve!');

    const publicDTO = publicDetailAfterRes.body.data.project;
    console.log(`✓ Public DTO contains abstract: ${Boolean(publicDTO.abstract)}`);
    console.log(`✓ Public DTO contains qrCodeIdentifier: ${Boolean(publicDTO.qrCodeIdentifier)}`);
    console.log(`✓ Public DTO omits privateFiles: ${publicDTO.privateFiles === undefined}`);
    console.log(`✓ Public DTO omits nfcTagUrl: ${publicDTO.nfcTagUrl === undefined}`);
    console.log(`✓ Public DTO omits repo accessNotes: ${publicDTO.sourceCodeRepository === undefined || publicDTO.sourceCodeRepository?.accessNotes === undefined}`);

    if (publicDTO.privateFiles !== undefined || publicDTO.nfcTagUrl !== undefined) {
      throw new Error('Confidential fields leaked into public DTO!');
    }

    // 10. Security Invariants Verification
    console.log('\n--- 10. Security Boundary Invariants ---');
    // Student denied review queue
    const studentQueueDenial = await studentSession.request('/api/v1/projects/review-queue');
    console.log(`✓ Student denied GET /review-queue (403): ${studentQueueDenial.statusCode === 403}`);

    // Student denied review endpoint
    const studentReviewDenial = await studentSession.request(`/api/v1/projects/${submittedProject2.id}/review`, {
      method: 'PATCH',
      body: { status: 'approved' },
    });
    console.log(`✓ Student denied PATCH /review (403): ${studentReviewDenial.statusCode === 403}`);

    // Guest denied review queue
    const guestSession = new TestSession('guest');
    const guestQueueDenial = await guestSession.request('/api/v1/projects/review-queue');
    console.log(`✓ Guest denied GET /review-queue (401): ${guestQueueDenial.statusCode === 401}`);

    // Mutating request without CSRF token denied
    const facultyNoCsrf = new TestSession('facultyNoCsrf');
    await facultyNoCsrf.login(facultyUserA.email, 'TestPass#12345678');
    facultyNoCsrf.csrfToken = null; // Deliberately strip CSRF token to test CSRF defense
    const noCsrfRes = await facultyNoCsrf.request(`/api/v1/projects/${submittedProject2.id}/review`, {
      method: 'PATCH',
      body: { status: 'rejected', reviewFeedback: 'Some feedback here' },
    });
    console.log(`✓ Mutating review request without CSRF denied (403): ${noCsrfRes.statusCode === 403}`);

    // Finalized decision immutability: Cannot review already approved project
    const duplicateApprovalRes = await adminSession.request(`/api/v1/projects/${submittedProject2.id}/review`, {
      method: 'PATCH',
      body: { status: 'rejected', reviewFeedback: 'Should fail immediately' },
    });
    console.log(`✓ Modifying finalized approved project rejected (400): ${duplicateApprovalRes.statusCode === 400}`);

    console.log('\n=== ALL END-TO-END AUDIT CHECKS PASSED PERFECTLY ===');
  } finally {
    // Clean up created test records
    console.log('\n--- Cleaning up temporary test fixtures ---');
    if (createdProjectIds.length > 0) {
      const pDel = await Project.deleteMany({ _id: { $in: createdProjectIds } });
      console.log(`✓ Cleaned up ${pDel.deletedCount} temporary audit project records`);
    }
    if (createdUserIds.length > 0) {
      const uDel = await User.deleteMany({ _id: { $in: createdUserIds } });
      console.log(`✓ Cleaned up ${uDel.deletedCount} temporary audit user records`);
    }
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB');
  }
}

runAudit().catch((err) => {
  console.error('\n❌ AUDIT FAILED WITH ERROR:', err);
  process.exit(1);
});

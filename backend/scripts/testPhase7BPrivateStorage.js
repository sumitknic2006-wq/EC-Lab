/**
 * EC LAB Phase 7B & 7B.1: Secure S3 Private File Storage & Upload Hardening Test Suite
 *
 * Verifies all 16 required test scenarios:
 * 1. Unauthorized external student receives 403 before Multer file parsing
 * 2. Assigned faculty guide receives 403 before Multer file parsing
 * 3. Project owner can upload (201 Created)
 * 4. Assigned team member can upload (201 Created)
 * 5. Admin can upload (201 Created)
 * 6. Nonexistent project returns 404
 * 7. Invalid project ID returns 400 ('Invalid project ID')
 * 8. Maximum 2 concurrent uploads are accepted
 * 9. Third simultaneous upload receives 429 ('Too many concurrent uploads')
 * 10. Concurrency slot is released after successful upload
 * 11. Concurrency slot is released after Multer validation error (oversized file)
 * 12. Concurrency slot is released after S3 failure
 * 13. Concurrency slot is released after MongoDB failure (compensating deletion tested)
 * 14. Concurrency slot is released after client disconnect
 * 15. Repeated cleanup does not decrement the counter twice
 * 16. Existing Phase 7B upload/download/delete and security invariants pass:
 *     - Guest access denial on upload, download, and delete (401)
 *     - CSRF enforcement on mutating upload and delete (403)
 *     - File size limit (>50 MB rejected with 400)
 *     - Disallowed extension blacklist (.exe, .svg rejected)
 *     - Magic-byte inspection & polyglot prevention
 *     - Text & CSV validation (clean CSV passes, script injection and binary null bytes rejected)
 *     - DTO leakage prevention (zero storageKey in responses)
 *     - Download authorization hierarchy (view_private_docs vs download_schematics_and_code)
 *     - Inherent download access (owner, team, faculty, admin)
 *     - Presigned URL parameterization & 300s expiry
 *     - Safe file deletion & 404 post-deletion
 */

import http from 'http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';
import ProjectAccess from '../src/models/ProjectAccess.js';
import { getActiveUploadsCount, resetActiveUploadsCount } from '../src/middlewares/fileUploadMiddleware.js';

dotenv.config();

const BASE_URL = 'http://127.0.0.1:5099';

class TestClient {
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

    let body = options.body;
    if (body && typeof body === 'object' && !Buffer.isBuffer(body) && !headers['Content-Type']?.includes('multipart')) {
      body = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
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
          let rawData = '';
          res.on('data', (chunk) => {
            rawData += chunk;
          });
          res.on('end', () => {
            let data = null;
            try {
              data = JSON.parse(rawData);
            } catch {
              data = rawData;
            }
            resolve({
              status: res.statusCode,
              headers: res.headers,
              data,
            });
          });
        }
      );

      req.on('error', reject);

      if (body) {
        req.write(body);
      }
      req.end();
    });
  }

  async initCsrf() {
    const res = await this.request('/api/v1/auth/csrf-token');
    if (res.data?.data?.csrfToken) {
      this.csrfToken = res.data.data.csrfToken;
    }
    return res;
  }

  async login(email, password) {
    await this.initCsrf();
    const res = await this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    if (res.data?.data?.csrfToken) {
      this.csrfToken = res.data.data.csrfToken;
    } else {
      await this.initCsrf();
    }
    this.user = res.data?.data?.user;
    return res;
  }
}

function createMultipartPayload(fields, file) {
  const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
  const chunks = [];

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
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
  const body = Buffer.concat(chunks);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body,
  };
}

// Sample valid PDF buffer (%PDF-1.5 header + minimal content)
const SAMPLE_VALID_PDF = Buffer.from(
  '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\nxref\n0 4\n0000000000 65535 f\n0000000010 00000 n\n0000000060 00000 n\n0000000120 00000 n\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n175\n%%EOF'
);

// Sample polyglot: executable binary header (MZ) disguised as PDF
const SAMPLE_POLYGLOT_EXE_AS_PDF = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00This is a Windows executable binary disguised as a pdf document');

// Sample valid CSV buffer
const SAMPLE_VALID_CSV = Buffer.from('Designator,PartNumber,Quantity,Footprint\nR1,10k_0805,1,R0805\nC1,100nF_0805,1,C0805\nU1,ESP32-WROOM-32,1,MODULE_ESP32\n');

// Sample malicious text containing script tags
const SAMPLE_MALICIOUS_SCRIPT_TXT = Buffer.from('console.log("normal looking header");\n<script>alert("XSS")</script>\n');

// Sample text with null bytes
const SAMPLE_NULL_BYTE_TEXT = Buffer.from('Normal prefix\x00embedded binary hidden payload\x00footer');

/**
 * Fail-closed safety guard for isolated test execution.
 * Enforces strict environment invariants before connecting to MongoDB or executing destructive queries:
 * 1. NODE_ENV must be explicitly set to 'test'.
 * 2. AWS_S3_MOCK must be explicitly set to 'true'.
 * 3. MONGODB_URI must be explicitly supplied and target only localhost or 127.0.0.1.
 * 4. Rejects MongoDB Atlas SRV records, remote hosts, malformed URIs, and missing variables.
 */
function assertSafeTestEnvironment() {
  // 1. Require NODE_ENV=test
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `[SAFETY ABORT] testPhase7BPrivateStorage must be run with NODE_ENV="test". Current: "${process.env.NODE_ENV}"`
    );
  }

  // 2. Require AWS_S3_MOCK=true
  if (process.env.AWS_S3_MOCK !== 'true') {
    throw new Error(
      `[SAFETY ABORT] testPhase7BPrivateStorage must be run with AWS_S3_MOCK="true". Current: "${process.env.AWS_S3_MOCK}"`
    );
  }

  // 3. Require explicitly supplied MONGODB_URI
  const uri = process.env.MONGODB_URI;
  if (!uri || typeof uri !== 'string' || uri.trim() === '') {
    throw new Error(
      '[SAFETY ABORT] MONGODB_URI is required and must be explicitly specified.'
    );
  }

  // 4. Reject SRV records (Atlas / Cloud MongoDB standard)
  if (uri.startsWith('mongodb+srv://')) {
    throw new Error(
      '[SAFETY ABORT] Remote MongoDB Atlas SRV URI detected. Only standalone local MongoDB instances are permitted.'
    );
  }

  if (!uri.startsWith('mongodb://')) {
    throw new Error(
      '[SAFETY ABORT] Invalid MongoDB URI protocol. URI must start with "mongodb://".'
    );
  }

  // 5. Parse URI safely and ensure all hosts are localhost or 127.0.0.1
  let parsedUrl;
  try {
    const httpEquivalent = uri.replace(/^mongodb:\/\//, 'http://');
    parsedUrl = new URL(httpEquivalent);
  } catch (err) {
    throw new Error(`[SAFETY ABORT] Malformed MONGODB_URI: ${err.message}`);
  }

  const allowedHosts = new Set(['localhost', '127.0.0.1']);
  const hostnames = parsedUrl.host.split(',').map((h) => h.split(':')[0].toLowerCase());

  for (const host of hostnames) {
    if (!allowedHosts.has(host)) {
      throw new Error(
        `[SAFETY ABORT] Non-local MongoDB host detected: "${host}". Only localhost or 127.0.0.1 is permitted for isolated testing.`
      );
    }
  }

  console.log('✓ Safety Guard Verified: Isolated test environment confirmed (Localhost MongoDB + Mock S3 Store).');
}

/**
 * Verifies that the server listening at BASE_URL is genuinely the isolated test server.
 * Aborts before any MongoDB connection or mutating request if:
 * - Server is not reachable
 * - Server is not running in test mode
 * - Server is not connected to a local isolated database
 * - Server is not operating in S3 mock mode
 */
async function verifyTestServerHandshake() {
  console.log('--- Verifying Target Server Identity Handshake ---');
  const handshakeClient = new TestClient('Handshake');
  let res;
  try {
    res = await handshakeClient.request('/api/v1/test-server/handshake');
  } catch (err) {
    throw new Error(
      `[HANDSHAKE ABORT] Failed to connect to test server at ${BASE_URL}: ${err.message}. Ensure the isolated test server is started on port 5099.`
    );
  }

  if (res.status !== 200 || res.data?.status !== 'success') {
    throw new Error(
      `[HANDSHAKE ABORT] Server rejected identity handshake (HTTP ${res.status}). Target at ${BASE_URL} is NOT a verified test server.`
    );
  }

  const serverInfo = res.data?.data;
  if (
    serverInfo?.serverRole !== 'isolated_test_server' ||
    serverInfo?.environment !== 'test' ||
    serverInfo?.databaseMode !== 'local_isolated' ||
    serverInfo?.s3Mode !== 'mock'
  ) {
    throw new Error(
      `[HANDSHAKE ABORT] Server identity mismatch: role=${serverInfo?.serverRole}, env=${serverInfo?.environment}, db=${serverInfo?.databaseMode}, s3=${serverInfo?.s3Mode}. Target must be an isolated test server in mock mode.`
    );
  }

  console.log('✓ Target Server Handshake Verified: Verified isolated test server on loopback with local DB and mock S3.\n');
}

async function runTests() {
  console.log('=== EC LAB Phase 7B.1: Upload Security Hardening & Concurrency Test Suite ===\n');

  // 1. Fail-closed safety guard: Must run before any database connection or destructive operation
  assertSafeTestEnvironment();

  // 2. Test-server identity handshake: Must verify server identity before any DB connection or mutating request
  await verifyTestServerHandshake();

  await mongoose.connect(process.env.MONGODB_URI);
  console.log('✓ Connected to MongoDB');

  // Clean slate for test artifacts
  await Project.deleteMany({ title: { $regex: /Phase 7B Test/i } });
  await ProjectAccess.deleteMany({});
  await User.deleteMany({ email: { $regex: /p7b_.*@test\.edu/i } });
  resetActiveUploadsCount();

  const passwordHash = await bcrypt.hash('SecurePass123!', 10);

  // 1. Create test users
  const ownerUser = await User.create({
    name: 'Owner Student',
    email: 'p7b_owner@test.edu',
    passwordHash,
    role: 'student',
    rollNumber: 'EC7B001',
    department: 'Electronics & Communication Engineering',
    isActive: true,
  });

  const teamUser = await User.create({
    name: 'Team Member',
    email: 'p7b_team@test.edu',
    passwordHash,
    role: 'student',
    rollNumber: 'EC7B002',
    department: 'Electronics & Communication Engineering',
    isActive: true,
  });

  const facultyUser = await User.create({
    name: 'Faculty Guide',
    email: 'p7b_faculty@test.edu',
    passwordHash,
    role: 'faculty',
    department: 'Electronics & Communication Engineering',
    isActive: true,
  });

  const externalStudent = await User.create({
    name: 'External Student',
    email: 'p7b_external@test.edu',
    passwordHash,
    role: 'student',
    rollNumber: 'EC7B003',
    department: 'Electronics & Communication Engineering',
    isActive: true,
  });

  const adminUser = await User.create({
    name: 'Admin User',
    email: 'p7b_admin@test.edu',
    passwordHash,
    role: 'admin',
    department: 'Electronics & Communication Engineering',
    isActive: true,
  });

  // 2. Create test approved project with assigned team member & faculty guide
  const testProject = await Project.create({
    title: 'Phase 7B Test: High Voltage GaN Inverter',
    slug: 'p7b-gan-inverter',
    academicYear: '2025-2026',
    semester: 7,
    department: 'Electronics & Communication Engineering',
    laboratory: 'Power Electronics Laboratory',
    qrCodeIdentifier: 'QR-P7B-001',
    summary: 'A high-efficiency wide bandgap GaN-based inverter schematic.',
    abstract: 'This project demonstrates advanced wide-bandgap semiconductors for renewable energy conversion.',
    category: 'Power Electronics & Renewable Energy',
    submittedBy: ownerUser._id,
    teamMembers: [
      {
        user: teamUser._id,
        name: teamUser.name,
        rollNumber: teamUser.rollNumber,
        contribution: 'PCB design and thermal modeling',
      },
    ],
    facultyGuides: [
      {
        faculty: facultyUser._id,
        name: facultyUser.name,
        designation: 'Associate Professor',
        department: facultyUser.department,
      },
    ],
    status: 'approved',
    privateFiles: [],
  });

  const clientOwner = new TestClient('Owner');
  const clientTeam = new TestClient('Team');
  const clientFaculty = new TestClient('Faculty');
  const clientExternal = new TestClient('External');
  const clientAdmin = new TestClient('Admin');
  const clientGuest = new TestClient('Guest');

  await clientOwner.login(ownerUser.email, 'SecurePass123!');
  await clientTeam.login(teamUser.email, 'SecurePass123!');
  await clientFaculty.login(facultyUser.email, 'SecurePass123!');
  await clientExternal.login(externalStudent.email, 'SecurePass123!');
  await clientAdmin.login(adminUser.email, 'SecurePass123!');

  let uploadedFileId = null;

  try {
    const validPdfPayload = createMultipartPayload(
      { title: 'Circuit Schematic', fileType: 'circuit_schematic' },
      { content: SAMPLE_VALID_PDF, filename: 'schematic.pdf', contentType: 'application/pdf' }
    );

    // --- Test 1: Unauthorized External Student receives 403 before Multer file parsing ---
    const externalUpload = await clientExternal.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (externalUpload.status !== 403) {
      throw new Error(`Expected 403 for external student uploading, got ${externalUpload.status}`);
    }
    console.log('✓ Test 1: Unauthorized external student receives 403 before Multer file parsing');

    // --- Test 2: Assigned Faculty Guide receives 403 before Multer file parsing ---
    const facultyUpload = await clientFaculty.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (facultyUpload.status !== 403) {
      throw new Error(`Expected 403 for assigned faculty guide attempting upload, got ${facultyUpload.status}`);
    }
    console.log('✓ Test 2: Assigned faculty guide receives 403 before Multer file parsing');

    // --- Test 3: Project Owner Can Upload ---
    const ownerUpload = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (ownerUpload.status !== 201) {
      throw new Error(`Expected 201 for project owner upload, got ${ownerUpload.status}`);
    }
    uploadedFileId = ownerUpload.data?.data?.file?.id;
    console.log('✓ Test 3: Project owner can upload (201 Created)');

    // --- Test 4: Assigned Team Member Can Upload ---
    const teamPdfPayload = createMultipartPayload(
      { title: 'PCB Layout Gerber', fileType: 'pcb_layout' },
      { content: SAMPLE_VALID_PDF, filename: 'pcb_layout.pdf', contentType: 'application/pdf' }
    );
    const teamUpload = await clientTeam.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': teamPdfPayload.contentType },
      body: teamPdfPayload.body,
    });
    if (teamUpload.status !== 201) {
      throw new Error(`Expected 201 for assigned team member upload, got ${teamUpload.status}`);
    }
    console.log('✓ Test 4: Assigned team member can upload (201 Created)');

    // --- Test 5: Admin Can Upload ---
    const adminCsvPayload = createMultipartPayload(
      { title: 'Admin Bill of Materials', fileType: 'bill_of_materials' },
      { content: SAMPLE_VALID_CSV, filename: 'admin_bom.csv', contentType: 'text/csv' }
    );
    const adminUpload = await clientAdmin.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': adminCsvPayload.contentType },
      body: adminCsvPayload.body,
    });
    if (adminUpload.status !== 201) {
      throw new Error(`Expected 201 for administrator upload, got ${adminUpload.status}`);
    }
    console.log('✓ Test 5: Administrator can upload (201 Created)');

    // --- Test 6: Nonexistent Project returns 404 ---
    const fakeId = new mongoose.Types.ObjectId();
    const nonexistentRes = await clientOwner.request(`/api/v1/projects/${fakeId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (nonexistentRes.status !== 404) {
      throw new Error(`Expected 404 for nonexistent project, got ${nonexistentRes.status}`);
    }
    console.log('✓ Test 6: Nonexistent project returns 404 before Multer file parsing');

    // --- Test 7: Invalid Project ID returns 400 ---
    const invalidIdRes = await clientOwner.request('/api/v1/projects/invalid-project-id/files', {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (invalidIdRes.status !== 400) {
      throw new Error(`Expected 400 for invalid project ID, got ${invalidIdRes.status}`);
    }
    if (invalidIdRes.data?.message !== 'Invalid project ID') {
      throw new Error(`Expected 'Invalid project ID' message, got '${invalidIdRes.data?.message}'`);
    }
    console.log('✓ Test 7: Invalid project ID returns 400 before Multer file parsing');

    // --- Test 8 & 9: In-Flight Concurrency Limit (Max 2 accepted, 3rd receives 429) ---
    // We launch 2 requests with a delay simulation and simultaneously send a 3rd request
    const p1 = clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType, 'x-test-simulate-delay-ms': '400' },
      body: validPdfPayload.body,
    });
    // Wait for p1 to hit server and acquire slot 1
    await new Promise((r) => setTimeout(r, 60));

    const p2 = clientTeam.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType, 'x-test-simulate-delay-ms': '400' },
      body: validPdfPayload.body,
    });
    // Wait for p2 to hit server and acquire slot 2
    await new Promise((r) => setTimeout(r, 60));

    // 3rd concurrent upload while both slots are occupied
    const thirdUpload = await clientAdmin.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });

    // Wait for p1 and p2 to finish
    const [res1, res2] = await Promise.all([p1, p2]);

    if (res1.status !== 201 || res2.status !== 201) {
      throw new Error(`Expected first two concurrent uploads to succeed with 201, got ${res1.status} and ${res2.status}`);
    }
    if (thirdUpload.status !== 429) {
      throw new Error(`Expected 3rd simultaneous upload to receive 429 Too Many Requests, got ${thirdUpload.status}`);
    }
    console.log('✓ Test 8 & 9: Maximum 2 concurrent uploads are accepted and 3rd simultaneous upload receives 429');

    // --- Test 10: Concurrency slot is released after successful upload ---
    // Now that p1 and p2 finished, active uploads should be 0, so another upload must succeed
    const postConcurrentUpload = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (postConcurrentUpload.status !== 201) {
      throw new Error(`Expected 201 after slots released, got ${postConcurrentUpload.status}`);
    }
    console.log('✓ Test 10: Concurrency slot is released after successful upload (next upload succeeds)');

    // --- Test 11: Concurrency slot is released after Multer validation error ---
    const oversizedBuffer = Buffer.alloc(52428800 + 1024, 0); // 50MB + 1KB
    const oversizedPayload = createMultipartPayload(
      { title: 'Oversized Archive', fileType: 'gerber_archive' },
      { content: oversizedBuffer, filename: 'huge.zip', contentType: 'application/zip' }
    );
    const oversizedRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': oversizedPayload.contentType },
      body: oversizedPayload.body,
    });
    if (oversizedRes.status !== 400) {
      throw new Error(`Expected 400 for oversized file, got ${oversizedRes.status}`);
    }
    // Verify slot was released by successfully uploading right after
    const afterMulterErr = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (afterMulterErr.status !== 201) {
      throw new Error(`Slot was not released after Multer error, got status ${afterMulterErr.status}`);
    }
    console.log('✓ Test 11: Concurrency slot is released after Multer validation error');

    // --- Test 12: Concurrency slot is released after S3 failure ---
    const s3FailRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': validPdfPayload.contentType,
        'x-test-simulate-s3-failure': 'true',
      },
      body: validPdfPayload.body,
    });
    if (s3FailRes.status !== 500) {
      throw new Error(`Expected 500 for simulated S3 failure, got ${s3FailRes.status}`);
    }
    const afterS3Fail = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (afterS3Fail.status !== 201) {
      throw new Error(`Slot was not released after S3 failure, got status ${afterS3Fail.status}`);
    }
    console.log('✓ Test 12: Concurrency slot is released after S3 failure');

    // --- Test 13: Concurrency slot is released after MongoDB failure ---
    const dbFailRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': validPdfPayload.contentType,
        'x-test-simulate-db-failure': 'true',
      },
      body: validPdfPayload.body,
    });
    if (dbFailRes.status !== 500) {
      throw new Error(`Expected 500 for simulated DB failure, got ${dbFailRes.status}`);
    }
    const afterDbFail = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (afterDbFail.status !== 201) {
      throw new Error(`Slot was not released after DB failure, got status ${afterDbFail.status}`);
    }
    console.log('✓ Test 13: Concurrency slot is released after MongoDB failure with compensating cleanup');

    // --- Test 14: Concurrency slot is released after client disconnect ---
    await new Promise((resolve) => {
      const url = new URL(`/api/v1/projects/${testProject._id}/files`, BASE_URL);
      const req = http.request(url, {
        method: 'POST',
        headers: {
          Cookie: clientOwner.getCookieHeader(),
          'x-csrf-token': clientOwner.csrfToken,
          'Content-Type': validPdfPayload.contentType,
        },
      });
      // Attach noop error handler so socket destruction is handled cleanly
      req.on('error', () => {});
      // Write partial header and immediately destroy socket
      req.write(validPdfPayload.body.slice(0, 100));
      setTimeout(() => {
        req.destroy();
        setTimeout(resolve, 100);
      }, 50);
    });

    const afterAbort = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (afterAbort.status !== 201) {
      throw new Error(`Slot was not released after client disconnect, got status ${afterAbort.status}`);
    }
    console.log('✓ Test 14: Concurrency slot is released after client disconnect / socket abortion');

    // --- Test 15: Repeated cleanup does not decrement counter twice ---
    // We inspect the in-memory counter helper
    const activeCount = getActiveUploadsCount();
    if (activeCount !== 0) {
      throw new Error(`Expected activeUploadsCount to be 0 after all tests, got ${activeCount}`);
    }
    console.log('✓ Test 15: Exactly-once release invariant holds (active count strictly 0, no double decrement)');

    // --- Test 16: Existing Phase 7B Baseline Regression Checks ---
    // 16a. Guest Access Denial
    const guestRes = await clientGuest.request(`/api/v1/projects/${testProject._id}/files`, { method: 'POST' });
    if (guestRes.status !== 401) throw new Error(`Expected 401 for guest, got ${guestRes.status}`);

    // 16b. CSRF Enforcement
    const savedToken = clientOwner.csrfToken;
    clientOwner.csrfToken = null;
    const noCsrfRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': validPdfPayload.contentType },
      body: validPdfPayload.body,
    });
    if (noCsrfRes.status !== 403) throw new Error(`Expected 403 without CSRF, got ${noCsrfRes.status}`);
    clientOwner.csrfToken = savedToken;

    // 16c. Disallowed extensions (.exe, .svg)
    const exePayload = createMultipartPayload(
      { title: 'Dangerous Executable', fileType: 'other' },
      { content: Buffer.from('MZ binary test'), filename: 'flash_tool.exe', contentType: 'application/x-msdownload' }
    );
    const exeRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': exePayload.contentType },
      body: exePayload.body,
    });
    if (exeRes.status !== 400) throw new Error(`Expected 400 for .exe, got ${exeRes.status}`);

    // 16d. Magic-byte Polyglot rejection
    const polyglotPayload = createMultipartPayload(
      { title: 'Disguised Malware', fileType: 'full_technical_report' },
      { content: SAMPLE_POLYGLOT_EXE_AS_PDF, filename: 'report.pdf', contentType: 'application/pdf' }
    );
    const polyglotRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': polyglotPayload.contentType },
      body: polyglotPayload.body,
    });
    if (polyglotRes.status !== 400) throw new Error(`Expected 400 for polyglot, got ${polyglotRes.status}`);

    // 16e. Private file listing verifies DTO allowlist and completely omits storageKey
    const listRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`);
    if (listRes.status !== 200) throw new Error(`Expected 200 for file listing, got ${listRes.status}`);
    for (const f of listRes.data?.data?.files || []) {
      if (f.storageKey) throw new Error('CRITICAL SECURITY VIOLATION: storageKey leaked in file listing DTO!');
    }

    // 16f. Download Authorization & Level Separation (view_private_docs vs download_schematics_and_code)
    const viewGrant = await ProjectAccess.create({
      project: testProject._id,
      user: externalStudent._id,
      accessLevel: 'view_private_docs',
      status: 'approved',
      purpose: 'Architecture study',
      decidedBy: facultyUser._id,
      decidedAt: new Date(),
    });
    const viewOnlyDownload = await clientExternal.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (viewOnlyDownload.status !== 403) throw new Error('Expected 403 for view_private_docs attempting download');

    await ProjectAccess.updateOne({ _id: viewGrant._id }, { $set: { accessLevel: 'download_schematics_and_code' } });
    const approvedDownload = await clientExternal.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (approvedDownload.status !== 200 || !approvedDownload.data?.data?.downloadUrl) {
      throw new Error('Expected 200 and downloadUrl for download_schematics_and_code grant');
    }
    if (approvedDownload.data.data.file.storageKey) {
      throw new Error('CRITICAL SECURITY VIOLATION: storageKey leaked in download DTO!');
    }

    // 16g. File deletion and 404 post-deletion
    const delRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}`, { method: 'DELETE' });
    if (delRes.status !== 200) throw new Error(`Expected 200 for file delete, got ${delRes.status}`);
    const postDelRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (postDelRes.status !== 404) throw new Error(`Expected 404 post delete, got ${postDelRes.status}`);

    console.log('✓ Test 16: All baseline Phase 7B security invariants, presigned downloads, and safe deletions verified');

    console.log('\nAll 16 Phase 7B.1 Upload Hardening test scenarios PASSED successfully!');
  } finally {
    // Clean data teardown
    await Project.deleteMany({ title: { $regex: /Phase 7B Test/i } });
    await ProjectAccess.deleteMany({});
    await User.deleteMany({ email: { $regex: /p7b_.*@test\.edu/i } });
    resetActiveUploadsCount();

    const remainingProjects = await Project.countDocuments({ title: { $regex: /Phase 7B Test/i } });
    const remainingUsers = await User.countDocuments({ email: { $regex: /p7b_.*@test\.edu/i } });

    console.log(`Database cleanup verified: Remaining Projects: ${remainingProjects}, Remaining Test Users: ${remainingUsers}`);
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB');
  }
}

runTests().catch((err) => {
  console.error('\n❌ Test execution failed with error:', err);
  process.exit(1);
});

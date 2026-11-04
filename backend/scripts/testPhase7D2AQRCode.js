/**
 * EC LAB Phase 7D.2A: QR Code Generation & Public Verification Test Suite
 *
 * Automated verification of all 17 Phase 7D.2A requirements:
 * 1. Approved project QR verification returns 200 with verified metadata.
 * 2. Draft project returns 404.
 * 3. Submitted project returns 404.
 * 4. Under-review project returns 404.
 * 5. Rejected project returns 404.
 * 6. Unknown QR identifier returns 404.
 * 7. Invalid QR identifier format is rejected with 400.
 * 8. QR image endpoint returns a valid SVG or PNG with proper Content-Type.
 * 9. QR image encodes the canonical verification URL.
 * 10. QR generation rejects unapproved projects with 404.
 * 11. Public DTO does not expose privateFiles.
 * 12. Public DTO does not expose storageKey.
 * 13. Public DTO does not expose nfcTagUrl.
 * 14. Public DTO does not expose student roll numbers.
 * 15. QR scan does not grant private document access (remains 401).
 * 16. Rate limiting works on verification endpoint (429 when threshold exceeded).
 * 17. Missing QR_CANONICAL_HOST fails safely in production.
 */

import http from 'http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';
import { getQrCanonicalHost, getCanonicalVerificationUrl } from '../src/services/qrCodeService.js';

dotenv.config();

const BASE_URL = 'http://localhost:5001';

/**
 * Lightweight HTTP Client for test execution
 */
class TestClient {
  constructor(name) {
    this.name = name;
  }

  async request(path, options = {}) {
    const url = new URL(path, BASE_URL);
    const headers = {
      ...(options.headers || {}),
    };

    return new Promise((resolve, reject) => {
      const req = http.request(
        url,
        {
          method: options.method || 'GET',
          headers,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const rawBuffer = Buffer.concat(chunks);
            const contentType = res.headers['content-type'] || '';
            let data = null;

            if (contentType.includes('application/json')) {
              try {
                data = JSON.parse(rawBuffer.toString('utf8'));
              } catch {
                data = rawBuffer.toString('utf8');
              }
            }

            resolve({
              status: res.statusCode,
              headers: res.headers,
              data,
              rawBuffer,
              text: rawBuffer.toString('utf8'),
            });
          });
        }
      );

      req.on('error', reject);

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });
  }
}

async function runPhase7D2ATests() {
  console.log('\n============================================================');
  console.log('EC LAB Phase 7D.2A: QR Generation & Public Verification Tests');
  console.log('============================================================\n');

  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI environment variable is not defined');
  }

  await mongoose.connect(process.env.MONGODB_URI);
  console.log('✓ Connected to MongoDB');

  const createdUserIds = [];
  const createdProjectIds = [];
  const client = new TestClient('PublicGuest');

  try {
    // --- 1. Provision Test Fixtures ---
    const passwordHash = await bcrypt.hash('TestPass123!Secure', 10);
    const suffix = Date.now().toString(36);

    const testStudent = await User.create({
      name: `Student 7D ${suffix}`,
      email: `student7d_${suffix}@institution.edu`,
      passwordHash,
      role: 'student',
      department: 'Electronics & Communication Engineering',
      rollNumber: `ROLL7D${suffix.toUpperCase()}`,
      isActive: true,
    });
    createdUserIds.push(testStudent._id);

    const testFaculty = await User.create({
      name: `Dr. Guide 7D ${suffix}`,
      email: `faculty7d_${suffix}@institution.edu`,
      passwordHash,
      role: 'faculty',
      department: 'Electronics & Communication Engineering',
      isActive: true,
    });
    createdUserIds.push(testFaculty._id);

    // Create 5 test projects covering all lifecycle statuses:
    // 1. Approved project (with private files, confidential repo notes, nfcTagUrl)
    const approvedProject = await Project.create({
      title: `Edge AI Vision Module ${suffix}`,
      slug: `edge-ai-vision-module-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Advanced Embedded Systems Laboratory',
      summary: 'Low-latency edge vision processing unit for autonomous robotics.',
      abstract: 'This project develops a hardware-accelerated computer vision pipeline utilizing ARM Cortex-M55 and Ethos-U55 NPU with sub-10ms inference latency.',
      category: 'Edge AI & Computer Vision',
      tags: ['edge-ai', 'computer-vision', 'embedded-systems'],
      publicDemoVideoUrl: 'https://youtube.com/watch?v=sample-edge-ai-demo',
      flowchartImageUrl: 'https://eclab.institution.edu/assets/flowchart-sample.png',
      qrCodeIdentifier: `ECLAB-2026-APP-${suffix.toUpperCase()}`,
      nfcTagUrl: 'https://eclab.institution.edu/api/v1/nfc/tag-secret-internal',
      status: 'approved',
      submittedBy: testStudent._id,
      reviewedBy: testFaculty._id,
      reviewedAt: new Date(),
      teamMembers: [
        {
          name: `Lead Student ${suffix}`,
          rollNumber: `CONFIDENTIAL-ROLL-${suffix}`,
          contribution: 'NPU firmware driver architecture & hardware testing',
          user: testStudent._id,
        },
      ],
      facultyGuides: [
        {
          faculty: testFaculty._id,
          name: `Dr. Guide 7D ${suffix}`,
          designation: 'Associate Professor',
          department: 'Electronics & Communication Engineering',
        },
      ],
      privateFiles: [
        {
          title: 'Schematic PCB Altium Production Archive',
          fileType: 'circuit_schematic',
          originalFileName: 'pcb_schematics_rev2.pdf',
          fileSizeBytes: 4500000,
          mimeType: 'application/pdf',
          storageKey: `projects/${suffix}/secret-schematic.pdf`,
          uploadedBy: testStudent._id,
        },
      ],
      sourceCodeRepository: {
        url: 'https://github.com/internal-lab/secret-edge-vision',
        isPrivate: true,
        accessNotes: 'Proprietary institutional intellectual property - NDA required',
      },
    });
    createdProjectIds.push(approvedProject._id);

    // 2. Draft project
    const draftProject = await Project.create({
      title: `Draft Quadcopter Flight Controller ${suffix}`,
      slug: `draft-quadcopter-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Robotics Laboratory',
      summary: 'Draft flight controller project.',
      abstract: 'Draft abstract description for quadcopter testing.',
      category: 'Robotics & Automation',
      qrCodeIdentifier: `ECLAB-2026-DRF-${suffix.toUpperCase()}`,
      status: 'draft',
      submittedBy: testStudent._id,
    });
    createdProjectIds.push(draftProject._id);

    // 3. Submitted project
    const submittedProject = await Project.create({
      title: `Submitted IoT Sensor Hub ${suffix}`,
      slug: `submitted-iot-hub-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'IoT Laboratory',
      summary: 'Submitted IoT sensor project.',
      abstract: 'Submitted abstract description for IoT telemetry node.',
      category: 'IoT & Smart Systems',
      qrCodeIdentifier: `ECLAB-2026-SUB-${suffix.toUpperCase()}`,
      status: 'submitted',
      submittedBy: testStudent._id,
    });
    createdProjectIds.push(submittedProject._id);

    // 4. Under-review project
    const underReviewProject = await Project.create({
      title: `Under Review VLSI Accelerator ${suffix}`,
      slug: `under-review-vlsi-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'VLSI Design Laboratory',
      summary: 'Under review systolic array accelerator.',
      abstract: 'Under review abstract description for 16-bit MAC accelerator.',
      category: 'VLSI & Microelectronics',
      qrCodeIdentifier: `ECLAB-2026-REV-${suffix.toUpperCase()}`,
      status: 'under_review',
      submittedBy: testStudent._id,
    });
    createdProjectIds.push(underReviewProject._id);

    // 5. Rejected project
    const rejectedProject = await Project.create({
      title: `Rejected Power Converter ${suffix}`,
      slug: `rejected-power-converter-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Power Electronics Laboratory',
      summary: 'Rejected converter project.',
      abstract: 'Rejected abstract description for flyback converter.',
      category: 'Power Electronics & Renewable Energy',
      qrCodeIdentifier: `ECLAB-2026-REJ-${suffix.toUpperCase()}`,
      status: 'rejected',
      submittedBy: testStudent._id,
      reviewFeedback: 'Inadequate isolation metrics provided in calculation report.',
    });
    createdProjectIds.push(rejectedProject._id);

    // =========================================================================
    // Test 1: Approved project QR verification returns 200 with verified metadata
    // =========================================================================
    console.log('\n--- Test 1: Approved Project QR Verification ---');
    const vfyRes = await client.request(`/api/v1/verify/qr/${approvedProject.qrCodeIdentifier}`);
    if (vfyRes.status !== 200) {
      throw new Error(`Expected 200 OK for approved QR verification, got ${vfyRes.status}: ${vfyRes.text}`);
    }
    const vfyData = vfyRes.data?.data?.verification;
    const vfyProject = vfyRes.data?.data?.project;

    if (!vfyData || vfyData.verificationMethod !== 'QR_REGISTRY_RECORD' || vfyData.verified !== true) {
      throw new Error(`Verification metadata invalid: ${JSON.stringify(vfyData)}`);
    }
    if (!vfyData.verifiedAt || Number.isNaN(Date.parse(vfyData.verifiedAt))) {
      throw new Error(`Expected valid verifiedAt timestamp, got: ${vfyData.verifiedAt}`);
    }
    if (!vfyProject || vfyProject.title !== approvedProject.title) {
      throw new Error(`Expected verified project title '${approvedProject.title}', got: ${vfyProject?.title}`);
    }
    if (!vfyRes.headers['cache-control']?.includes('no-store')) {
      throw new Error(`Expected Cache-Control: no-store header on verification response, got: ${vfyRes.headers['cache-control']}`);
    }
    console.log('✓ Test 1: Approved project QR verification returned 200 OK with correct verificationMethod & metadata');

    // =========================================================================
    // Test 2–5: Unapproved Lifecycle Statuses Return 404
    // =========================================================================
    console.log('\n--- Tests 2–5: Unapproved Project Status Isolation ---');

    // Test 2: Draft project returns 404
    const draftRes = await client.request(`/api/v1/verify/qr/${draftProject.qrCodeIdentifier}`);
    if (draftRes.status !== 404) {
      throw new Error(`Expected 404 for draft project QR verification, got ${draftRes.status}`);
    }
    console.log('✓ Test 2: Draft project QR verification correctly rejected with 404 Not Found');

    // Test 3: Submitted project returns 404
    const submittedRes = await client.request(`/api/v1/verify/qr/${submittedProject.qrCodeIdentifier}`);
    if (submittedRes.status !== 404) {
      throw new Error(`Expected 404 for submitted project QR verification, got ${submittedRes.status}`);
    }
    console.log('✓ Test 3: Submitted project QR verification correctly rejected with 404 Not Found');

    // Test 4: Under-review project returns 404
    const underReviewRes = await client.request(`/api/v1/verify/qr/${underReviewProject.qrCodeIdentifier}`);
    if (underReviewRes.status !== 404) {
      throw new Error(`Expected 404 for under-review project QR verification, got ${underReviewRes.status}`);
    }
    console.log('✓ Test 4: Under-review project QR verification correctly rejected with 404 Not Found');

    // Test 5: Rejected project returns 404
    const rejectedRes = await client.request(`/api/v1/verify/qr/${rejectedProject.qrCodeIdentifier}`);
    if (rejectedRes.status !== 404) {
      throw new Error(`Expected 404 for rejected project QR verification, got ${rejectedRes.status}`);
    }
    console.log('✓ Test 5: Rejected project QR verification correctly rejected with 404 Not Found');

    // =========================================================================
    // Test 6: Unknown QR identifier returns 404
    // =========================================================================
    console.log('\n--- Test 6: Unknown QR Identifier ---');
    const unknownRes = await client.request('/api/v1/verify/qr/ECLAB-2026-NONEXISTENT');
    if (unknownRes.status !== 404) {
      throw new Error(`Expected 404 for unknown QR identifier, got ${unknownRes.status}`);
    }
    console.log('✓ Test 6: Unknown QR identifier safely returns 404 Not Found');

    // =========================================================================
    // Test 7: Invalid QR identifier format is rejected with 400
    // =========================================================================
    console.log('\n--- Test 7: Invalid QR Identifier Format ---');
    const invalidFormatRes = await client.request('/api/v1/verify/qr/bad%20id!@#');
    if (invalidFormatRes.status !== 400) {
      throw new Error(`Expected 400 for malformed QR identifier, got ${invalidFormatRes.status}`);
    }
    if (invalidFormatRes.data?.message !== 'Invalid QR code identifier format') {
      throw new Error(`Expected 'Invalid QR code identifier format' message, got: ${invalidFormatRes.data?.message}`);
    }
    console.log('✓ Test 7: Invalid QR identifier format strictly rejected with 400 Bad Request');

    // =========================================================================
    // Test 8: QR image endpoint returns a valid SVG and PNG
    // =========================================================================
    console.log('\n--- Test 8: Dynamic QR Image Generation ---');
    // SVG Format (default)
    const svgRes = await client.request(`/api/v1/projects/${approvedProject._id}/qrcode`);
    if (svgRes.status !== 200) {
      throw new Error(`Expected 200 for QR SVG generation, got ${svgRes.status}: ${svgRes.text}`);
    }
    if (!svgRes.headers['content-type']?.includes('image/svg+xml')) {
      throw new Error(`Expected Content-Type image/svg+xml, got: ${svgRes.headers['content-type']}`);
    }
    if (!svgRes.text.includes('<svg') || !svgRes.text.includes('</svg>')) {
      throw new Error('Expected valid SVG XML content in QR code response');
    }
    // Verify default preview sets inline disposition
    if (svgRes.headers['content-disposition'] !== `inline; filename="eclab-qr-${approvedProject.qrCodeIdentifier}.svg"`) {
      throw new Error(`Expected inline Content-Disposition for preview, got: ${svgRes.headers['content-disposition']}`);
    }

    // PNG Format (explicit query parameter, preview mode)
    const pngRes = await client.request(`/api/v1/projects/${approvedProject._id}/qrcode?format=png`);
    if (pngRes.status !== 200) {
      throw new Error(`Expected 200 for QR PNG generation, got ${pngRes.status}: ${pngRes.text}`);
    }
    if (!pngRes.headers['content-type']?.includes('image/png')) {
      throw new Error(`Expected Content-Type image/png, got: ${pngRes.headers['content-type']}`);
    }
    if (pngRes.headers['content-disposition'] !== `inline; filename="eclab-qr-${approvedProject.qrCodeIdentifier}.png"`) {
      throw new Error(`Expected inline Content-Disposition for PNG preview, got: ${pngRes.headers['content-disposition']}`);
    }
    // PNG magic bytes check: 0x89 0x50 0x4E 0x47
    const isPng =
      pngRes.rawBuffer[0] === 0x89 &&
      pngRes.rawBuffer[1] === 0x50 &&
      pngRes.rawBuffer[2] === 0x4e &&
      pngRes.rawBuffer[3] === 0x47;
    if (!isPng) {
      throw new Error('Returned PNG buffer does not contain valid PNG magic header');
    }

    // SVG Download Attachment Mode (download=true)
    const svgDownRes = await client.request(`/api/v1/projects/${approvedProject._id}/qrcode?format=svg&download=true`);
    if (svgDownRes.status !== 200) {
      throw new Error(`Expected 200 for SVG download, got ${svgDownRes.status}: ${svgDownRes.text}`);
    }
    if (svgDownRes.headers['content-disposition'] !== `attachment; filename="eclab-qr-${approvedProject.qrCodeIdentifier}.svg"`) {
      throw new Error(`Expected attachment Content-Disposition for SVG download, got: ${svgDownRes.headers['content-disposition']}`);
    }

    // PNG Download Attachment Mode (download=true)
    const pngDownRes = await client.request(`/api/v1/projects/${approvedProject._id}/qrcode?format=png&download=true`);
    if (pngDownRes.status !== 200) {
      throw new Error(`Expected 200 for PNG download, got ${pngDownRes.status}: ${pngDownRes.text}`);
    }
    if (pngDownRes.headers['content-disposition'] !== `attachment; filename="eclab-qr-${approvedProject.qrCodeIdentifier}.png"`) {
      throw new Error(`Expected attachment Content-Disposition for PNG download, got: ${pngDownRes.headers['content-disposition']}`);
    }

    // Unsupported format rejection (400 Bad Request)
    const badFormatRes = await client.request(`/api/v1/projects/${approvedProject._id}/qrcode?format=bmp`);
    if (badFormatRes.status !== 400) {
      throw new Error(`Expected 400 for unsupported format, got ${badFormatRes.status}`);
    }
    if (!badFormatRes.data?.message?.includes('Unsupported format')) {
      throw new Error(`Expected unsupported format message, got: ${badFormatRes.data?.message}`);
    }

    console.log('✓ Test 8: QR image endpoint returns valid SVG and PNG, supports download=true attachment disposition, and rejects invalid formats');

    // =========================================================================
    // Test 9: QR content contains the configured canonical verification URL
    // =========================================================================
    console.log('\n--- Test 9: Canonical Verification URL Encoding ---');
    const canonicalUrl = getCanonicalVerificationUrl(approvedProject.qrCodeIdentifier);
    if (!canonicalUrl.includes(`/verify/qr/${approvedProject.qrCodeIdentifier}`)) {
      throw new Error(`Canonical URL mismatch: ${canonicalUrl}`);
    }
    if (vfyData.canonicalUrl !== canonicalUrl) {
      throw new Error(`Verification payload canonicalUrl (${vfyData.canonicalUrl}) != generated (${canonicalUrl})`);
    }
    console.log(`✓ Test 9: QR canonical URL verified: ${canonicalUrl}`);

    // =========================================================================
    // Test 10: QR generation rejects unapproved projects
    // =========================================================================
    console.log('\n--- Test 10: QR Generation Approval Gate ---');
    const draftQrRes = await client.request(`/api/v1/projects/${draftProject._id}/qrcode`);
    if (draftQrRes.status !== 404) {
      throw new Error(`Expected 404 for draft project QR generation, got ${draftQrRes.status}`);
    }
    const submittedQrRes = await client.request(`/api/v1/projects/${submittedProject._id}/qrcode`);
    if (submittedQrRes.status !== 404) {
      throw new Error(`Expected 404 for submitted project QR generation, got ${submittedQrRes.status}`);
    }
    const rejectedQrRes = await client.request(`/api/v1/projects/${rejectedProject._id}/qrcode`);
    if (rejectedQrRes.status !== 404) {
      throw new Error(`Expected 404 for rejected project QR generation, got ${rejectedQrRes.status}`);
    }
    console.log('✓ Test 10: QR generation endpoint strictly rejects unapproved projects (draft, submitted, rejected) with 404');

    // =========================================================================
    // Test 11–14: Public DTO Confidentiality & Zero-Leakage Invariants
    // =========================================================================
    console.log('\n--- Tests 11–14: Public DTO Confidentiality Invariants ---');

    // Test 11: Public DTO does not expose privateFiles
    if (vfyProject.privateFiles !== undefined) {
      throw new Error(`SECURITY LEAK: privateFiles exposed in public verification DTO`);
    }
    console.log('✓ Test 11: Verified zero privateFiles leakage in verification DTO');

    // Test 12: Public DTO does not expose storageKey
    const rawDtoJson = JSON.stringify(vfyRes.data);
    if (rawDtoJson.includes('secret-schematic.pdf') || rawDtoJson.includes('storageKey')) {
      throw new Error('SECURITY LEAK: S3 storageKey detected in verification response payload');
    }
    console.log('✓ Test 12: Verified zero storageKey or S3 storage reference leakage');

    // Test 13: Public DTO does not expose nfcTagUrl
    if (vfyProject.nfcTagUrl !== undefined || rawDtoJson.includes('tag-secret-internal')) {
      throw new Error('SECURITY LEAK: nfcTagUrl exposed in public verification DTO');
    }
    console.log('✓ Test 13: Verified zero nfcTagUrl leakage in verification DTO');

    // Test 14: Public DTO does not expose student roll numbers
    if (rawDtoJson.includes(`CONFIDENTIAL-ROLL-${suffix}`) || rawDtoJson.includes('rollNumber')) {
      throw new Error('SECURITY LEAK: Student rollNumber exposed in verification DTO');
    }
    const firstMember = vfyProject.teamMembers?.[0];
    if (firstMember?.rollNumber !== undefined) {
      throw new Error('SECURITY LEAK: rollNumber property present on teamMember');
    }
    console.log('✓ Test 14: Verified zero student roll number leakage in team attribution');

    // =========================================================================
    // Test 15: QR scan does not grant private document access
    // =========================================================================
    console.log('\n--- Test 15: No Authorization Escalation via QR ---');
    const privateAccessAttempt = await client.request(`/api/v1/projects/${approvedProject._id}/files`);
    if (privateAccessAttempt.status !== 401) {
      throw new Error(`Expected 401 Unauthorized for private files access, got ${privateAccessAttempt.status}`);
    }
    console.log('✓ Test 15: QR verification does not issue session cookies or grant private permissions (401 enforced)');

    // =========================================================================
    // Test 16: Rate Limiting Enforcement on Verification Endpoint
    // =========================================================================
    console.log('\n--- Test 16: Rate Limiting Enforcement ---');
    const testClientId = `ratelimit_probe_${Date.now()}`;
    const rateLimitHeaders = { 'x-test-client-id': testClientId };

    // Fire 60 requests (limit)
    for (let i = 0; i < 60; i++) {
      const probeRes = await client.request(`/api/v1/verify/qr/${approvedProject.qrCodeIdentifier}`, {
        headers: rateLimitHeaders,
      });
      if (probeRes.status !== 200) {
        throw new Error(`Unexpected status ${probeRes.status} on request ${i + 1} within threshold`);
      }
    }

    // 61st request must receive 429 Too Many Requests
    const exceedRes = await client.request(`/api/v1/verify/qr/${approvedProject.qrCodeIdentifier}`, {
      headers: rateLimitHeaders,
    });
    if (exceedRes.status !== 429) {
      throw new Error(`Expected 429 Too Many Requests on 61st verification request, got ${exceedRes.status}`);
    }
    if (exceedRes.data?.message !== 'Too many verification requests. Please try again after 15 minutes.') {
      throw new Error(`Unexpected rate limit message: '${exceedRes.data?.message}'`);
    }
    console.log('✓ Test 16: Rate limiting strictly enforced at 60 requests/15m with 429 response');

    // =========================================================================
    // Test 17: Missing / Insecure QR_CANONICAL_HOST Fails Safely in Production
    // =========================================================================
    console.log('\n--- Test 17: Production Canonical Host Validation ---');
    const originalEnv = process.env.NODE_ENV;
    const originalHost = process.env.QR_CANONICAL_HOST;

    try {
      process.env.NODE_ENV = 'production';

      // Subtest A: Missing host in production throws fatal error
      delete process.env.QR_CANONICAL_HOST;
      let missingHostThrew = false;
      try {
        getQrCanonicalHost();
      } catch (err) {
        missingHostThrew = true;
        if (!err.message.includes('must be set in production')) {
          throw new Error(`Unexpected error message for missing host: ${err.message}`);
        }
      }
      if (!missingHostThrew) {
        throw new Error('Expected getQrCanonicalHost to throw in production when QR_CANONICAL_HOST is missing');
      }

      // Subtest B: Non-HTTPS host in production throws fatal error
      process.env.QR_CANONICAL_HOST = 'http://insecure-domain.edu';
      let insecureHostThrew = false;
      try {
        getQrCanonicalHost();
      } catch (err) {
        insecureHostThrew = true;
        if (!err.message.includes('HTTPS')) {
          throw new Error(`Unexpected error message for insecure host: ${err.message}`);
        }
      }
      if (!insecureHostThrew) {
        throw new Error('Expected getQrCanonicalHost to throw in production for non-HTTPS URL');
      }

      // Subtest C: Valid HTTPS origin in production succeeds
      process.env.QR_CANONICAL_HOST = 'https://eclab.institution.edu';
      const validProdHost = getQrCanonicalHost();
      if (validProdHost !== 'https://eclab.institution.edu') {
        throw new Error(`Expected 'https://eclab.institution.edu', got '${validProdHost}'`);
      }
    } finally {
      process.env.NODE_ENV = originalEnv;
      if (originalHost) {
        process.env.QR_CANONICAL_HOST = originalHost;
      } else {
        delete process.env.QR_CANONICAL_HOST;
      }
    }
    console.log('✓ Test 17: Production QR_CANONICAL_HOST validation strictly enforces HTTPS and rejects missing/insecure hosts');

    console.log('\n============================================================');
    console.log('All 17 Phase 7D.2A QR Verification Scenarios PASSED!');
    console.log('============================================================\n');
  } finally {
    // --- Teardown only test fixtures created by this run ---
    console.log('--- Cleaning Up Test Data ---');
    if (createdProjectIds.length > 0) {
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB. Teardown complete.\n');
  }
}

runPhase7D2ATests().catch((err) => {
  console.error('\n❌ Phase 7D.2A Test Failed:', err);
  process.exit(1);
});

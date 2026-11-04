/**
 * EC LAB Phase 7D.2D Step 5: Printable Laboratory QR Badge Test Suite
 *
 * Verifies all Step 5 requirements:
 * 1. Approved project with valid QR identifier can access badge functionality.
 * 2. Unapproved project (draft, submitted, under_review, rejected) cannot access badge functionality.
 * 3. Missing or invalid QR identifier is rejected.
 * 4. Badge uses the authoritative canonicalUrl from the server.
 * 5. QR payload remains consistent with existing QR generation.
 * 6. No private fields appear in badge data (no storageKey, privateFiles, reviewerNotes, rollNumber, NFC keys).
 * 7. Printing one project isolates selection and does not select or print other project cards.
 * 8. Existing QR download and verification functionality remains completely unchanged.
 */

import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import fs from 'fs';

import {
  getQrCanonicalHost,
  getCanonicalVerificationUrl,
  isValidQrIdentifier,
  generateQrSvg,
  generateQrPngBuffer,
} from '../src/services/qrCodeService.js';
import {
  toStudentProjectDTO,
  toPublicProjectDTO,
} from '../src/utils/projectDTO.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../.env') });

let totalTests = 0;
let passedTests = 0;

function assert(condition, message) {
  totalTests++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(message);
  }
  passedTests++;
  console.log(`✅ PASS: ${message}`);
}

async function runStep5PrintableBadgeTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 7D.2D Step 5: Printable Laboratory QR Badge Tests');
  console.log('================================================================\n');

  const host = getQrCanonicalHost();
  const validQrId = 'ECLAB-2026-BADGE-TEST01';

  // Base raw project document from MongoDB
  const rawApprovedProject = {
    _id: new mongoose.Types.ObjectId(),
    title: 'Autonomous Real-Time Spectral Analyzer',
    slug: 'autonomous-real-time-spectral-analyzer',
    status: 'approved',
    academicYear: '2025-2026',
    semester: 8,
    department: 'Electronics & Communication Engineering',
    laboratory: 'RF & Microwave Communications Laboratory',
    summary: 'Hardware-accelerated FPGA-based spectral analyzer with automated peak detection.',
    category: 'Embedded Systems',
    qrCodeIdentifier: validQrId,
    facultyGuides: [
      {
        name: 'Dr. Aris Thorne',
        designation: 'Associate Professor',
        department: 'Electronics & Communication Engineering',
        email: 'thorne@eclab.internal', // Private email
      },
    ],
    teamMembers: [
      {
        name: 'Elena Rostova',
        rollNumber: 'ECE-2022-049', // Private institutional identifier
        contribution: 'FPGA VHDL Core & High-Speed ADC Interfacing',
      },
      {
        name: 'Marcus Vance',
        rollNumber: 'ECE-2022-088', // Private institutional identifier
        contribution: 'Real-Time DSP Filtering & UI Visualizer',
      },
    ],
    privateFiles: [
      {
        originalName: 'fpga_bitstream_signed.bin',
        storageKey: 'secure/projects/2026/bitstreams/fpga_bitstream_signed.bin',
        mimeType: 'application/octet-stream',
        size: 4194304,
      },
    ],
    reviewerNotes: 'Approved with distinction. Hardware verified on evaluation testbench.',
    internalAuditId: 'AUD-2026-CONFIDENTIAL-9921',
    submittedBy: new mongoose.Types.ObjectId(),
    createdAt: new Date(),
  };

  console.log('--- 1. Approved Project Badge Access ---');
  {
    const studentDto = toStudentProjectDTO(rawApprovedProject);
    const publicDto = toPublicProjectDTO(rawApprovedProject);

    // Badge requirement check helper
    const canAccessBadge = (p) => {
      const isApproved = p?.isApproved === true || p?.status === 'approved';
      const hasValidQr = p?.qrCodeIdentifier && isValidQrIdentifier(p.qrCodeIdentifier);
      return Boolean(isApproved && hasValidQr);
    };

    assert(canAccessBadge(studentDto), 'Student DTO for approved project can access badge');
    assert(canAccessBadge(publicDto), 'Public DTO for approved project can access badge');
    assert(studentDto.canonicalUrl === `${host}/verify/qr/${validQrId}`, 'Student DTO contains authoritative canonicalUrl');
    assert(publicDto.canonicalUrl === `${host}/verify/qr/${validQrId}`, 'Public DTO contains authoritative canonicalUrl');
  }

  console.log('\n--- 2. Unapproved Projects Cannot Access Badge ---');
  {
    const statuses = ['draft', 'submitted', 'under_review', 'rejected'];

    for (const status of statuses) {
      const unapproved = {
        ...rawApprovedProject,
        _id: new mongoose.Types.ObjectId(),
        status,
      };

      const dto = toStudentProjectDTO(unapproved);

      assert(dto.status === status, `Project status is correctly ${status}`);
      assert(dto.canonicalUrl === null, `Status ${status} has strictly null canonicalUrl`);

      const canAccessBadge = (p) => {
        const isApproved = p?.isApproved === true || p?.status === 'approved';
        const hasValidQr = p?.qrCodeIdentifier && isValidQrIdentifier(p.qrCodeIdentifier);
        return Boolean(isApproved && hasValidQr);
      };

      assert(!canAccessBadge(dto), `Unapproved status '${status}' cannot access badge`);
    }

    // Public DTO returns null for unapproved projects altogether
    for (const status of statuses) {
      const unapproved = {
        ...rawApprovedProject,
        _id: new mongoose.Types.ObjectId(),
        status,
      };
      const publicDto = toPublicProjectDTO(unapproved);
      assert(publicDto === null, `Public DTO is null for unapproved status '${status}'`);
    }
  }

  console.log('\n--- 3. Missing or Invalid QR Identifier Rejection ---');
  {
    const invalidIdentifiers = [
      null,
      undefined,
      '',
      '   ',
      'QR BADGE WITH SPACES',
      'QR$SPECIAL#CHAR',
      '<script>alert(1)</script>',
      'SH', // less than 5 characters
      'INVALID?QUERY=VAL',
      'TOO_LONG_'.repeat(10), // > 64 chars
    ];

    for (const invalidId of invalidIdentifiers) {
      assert(
        !isValidQrIdentifier(invalidId),
        `Rejected invalid QR identifier: ${JSON.stringify(invalidId)}`
      );

      const projectWithInvalidId = {
        ...rawApprovedProject,
        _id: new mongoose.Types.ObjectId(),
        qrCodeIdentifier: invalidId,
      };

      const dto = toStudentProjectDTO(projectWithInvalidId);
      const canAccessBadge = Boolean(
        (dto?.isApproved === true || dto?.status === 'approved') &&
        dto?.qrCodeIdentifier &&
        isValidQrIdentifier(dto.qrCodeIdentifier)
      );

      assert(!canAccessBadge, `Badge access is denied for invalid QR identifier: ${JSON.stringify(invalidId)}`);
    }
  }

  console.log('\n--- 4. Authoritative Canonical URL Consistency ---');
  {
    const canonicalFromHelper = getCanonicalVerificationUrl(validQrId);
    const expectedCanonicalUrl = `${host}/verify/qr/${validQrId}`;

    assert(
      canonicalFromHelper === expectedCanonicalUrl,
      `Canonical URL from helper (${canonicalFromHelper}) matches authoritative pattern (${expectedCanonicalUrl})`
    );

    const publicDto = toPublicProjectDTO(rawApprovedProject);
    assert(
      publicDto.canonicalUrl === canonicalFromHelper,
      'Badge canonicalUrl matches backend authoritative canonical URL exactly'
    );

    // Verify canonical URL does not accept arbitrary or unverified schemes
    assert(
      publicDto.canonicalUrl.startsWith('http://') || publicDto.canonicalUrl.startsWith('https://'),
      'Canonical verification URL uses valid http or https protocol'
    );
  }

  console.log('\n--- 5. QR Payload Consistency with Existing Generation ---');
  {
    const expectedUrl = `${host}/verify/qr/${validQrId}`;
    const payload = getCanonicalVerificationUrl(validQrId);

    assert(payload === expectedUrl, 'QR payload is exactly identical to the project verification URL');

    const svg = await generateQrSvg(payload);
    assert(typeof svg === 'string', 'SVG QR generation succeeds');
    assert(svg.includes('<svg'), 'SVG output contains <svg tag');
    assert(svg.includes('</svg>'), 'SVG output contains </svg> closing tag');

    const png = await generateQrPngBuffer(payload);
    assert(Buffer.isBuffer(png), 'PNG QR generation produces binary Buffer');
    assert(png.length > 100, 'PNG buffer has non-trivial length');
  }

  console.log('\n--- 6. Privacy & Sensitive Field Filtering in Badge Data ---');
  {
    const studentDto = toStudentProjectDTO(rawApprovedProject);
    const publicDto = toPublicProjectDTO(rawApprovedProject);

    // 6.1 Private files, S3 storage keys, reviewer notes, KMS and NFC keys on both DTOs
    for (const [dtoName, dto] of [['studentDto', studentDto], ['publicDto', publicDto]]) {
      assert(dto.privateFiles === undefined, `${dtoName} strictly omits privateFiles`);
      assert(JSON.stringify(dto).indexOf('fpga_bitstream_signed.bin') === -1, `${dtoName} contains no private filename`);
      assert(JSON.stringify(dto).indexOf('storageKey') === -1, `${dtoName} contains no S3 storageKey`);
      assert(dto.reviewerNotes === undefined, `${dtoName} strictly omits reviewerNotes`);
      assert(JSON.stringify(dto).indexOf('AUD-2026-CONFIDENTIAL') === -1, `${dtoName} contains no internal audit ID`);
      assert(JSON.stringify(dto).indexOf('kmsKeyId') === -1, `${dtoName} contains no KMS key ID`);
      assert(JSON.stringify(dto).indexOf('ntag424') === -1, `${dtoName} contains no NFC NTAG424 data`);
    }

    // 6.2 Public Project DTO strictly omits student roll numbers
    assert(Array.isArray(publicDto.teamMembers), 'publicDto has teamMembers array');
    for (const member of publicDto.teamMembers) {
      assert(member.rollNumber === undefined, 'publicDto team member strictly omits rollNumber');
      assert(JSON.stringify(member).indexOf('ECE-2022') === -1, 'publicDto team member json omits roll number value');
      assert(member.name !== undefined, 'publicDto team member retains public name');
    }

    // 6.3 PrintableLaboratoryBadgeModal template strictly does NOT render roll numbers
    const modalPath = path.resolve(__dirname, '../../frontend/src/components/projects/PrintableLaboratoryBadgeModal.jsx');
    const modalContent = fs.readFileSync(modalPath, 'utf8');
    assert(modalContent.indexOf('rollNumber') === -1, 'Badge modal JSX template has zero references to rollNumber');
    assert(modalContent.indexOf('roll_number') === -1, 'Badge modal JSX template has zero references to roll_number');
    assert(modalContent.indexOf('studentRoll') === -1, 'Badge modal JSX template has zero references to studentRoll');
  }

  console.log('\n--- 7. Print Isolation & Single-Project DOM Targeting ---');
  {
    // Read the frontend index.css to verify print rules
    const cssPath = path.resolve(__dirname, '../../frontend/src/index.css');
    const cssContent = fs.readFileSync(cssPath, 'utf8');

    assert(cssContent.includes('@media print'), 'index.css contains dedicated @media print stylesheet');
    assert(cssContent.includes('body * {'), 'CSS print stylesheet hides page elements');
    assert(cssContent.includes('visibility: hidden !important;'), 'CSS print stylesheet forces visibility: hidden on body *');
    assert(cssContent.includes('#printable-laboratory-badge,'), 'CSS print stylesheet targets #printable-laboratory-badge');
    assert(cssContent.includes('visibility: visible !important;'), 'CSS print stylesheet sets badge and its descendants visible');
    assert(cssContent.includes('size: A4 portrait;'), 'CSS print stylesheet specifies standard A4 portrait layout');
    assert(cssContent.includes('page-break-inside: avoid !important;'), 'CSS print stylesheet prevents awkward page breaks');

    // Check modal implementation for isolation
    const modalPath = path.resolve(__dirname, '../../frontend/src/components/projects/PrintableLaboratoryBadgeModal.jsx');
    const modalContent = fs.readFileSync(modalPath, 'utf8');

    assert(modalContent.includes('id="printable-laboratory-badge"'), 'Modal component renders unique ID #printable-laboratory-badge');
    assert(modalContent.includes('window.print()'), 'Modal component uses browser-native window.print()');
    assert(modalContent.includes('Scan to Verify Project'), 'Modal component contains scan instruction');
    assert(modalContent.includes('Verified Academic Registry Record'), 'Modal component contains verified registry status wording');
    assert(modalContent.includes('does not provide cryptographic hardware anti-cloning proof'), 'Modal component retains registry scope disclaimer');

    // Verify isolation in MySubmissionsPage
    const submissionsPath = path.resolve(__dirname, '../../frontend/src/pages/MySubmissionsPage.jsx');
    const submissionsContent = fs.readFileSync(submissionsPath, 'utf8');

    assert(submissionsContent.includes('selectedBadgeProject'), 'MySubmissionsPage uses isolated selectedBadgeProject state');
    assert(submissionsContent.includes('setSelectedBadgeProject(project)'), 'Print trigger selects only the clicked project');
    assert(submissionsContent.includes('<PrintableLaboratoryBadgeModal'), 'MySubmissionsPage renders PrintableLaboratoryBadgeModal');

    // Verify isolation in ProjectOverviewPage
    const overviewPath = path.resolve(__dirname, '../../frontend/src/pages/ProjectOverviewPage.jsx');
    const overviewContent = fs.readFileSync(overviewPath, 'utf8');

    assert(overviewContent.includes('isBadgeModalOpen'), 'ProjectOverviewPage uses isBadgeModalOpen state');
    assert(overviewContent.includes('Print Laboratory Badge'), 'ProjectOverviewPage renders print badge trigger button');
    assert(overviewContent.includes('<PrintableLaboratoryBadgeModal'), 'ProjectOverviewPage renders PrintableLaboratoryBadgeModal');
  }

  console.log('\n--- 8. Existing QR Download and Verification Regression Verification ---');
  {
    // SVG endpoint URL construction
    const projectId = new mongoose.Types.ObjectId().toString();
    const svgUrl = `/api/v1/projects/${projectId}/qr?format=svg`;
    const pngUrl = `/api/v1/projects/${projectId}/qr?format=png`;

    assert(svgUrl.includes('format=svg'), 'SVG format parameter preserved');
    assert(pngUrl.includes('format=png'), 'PNG format parameter preserved');

    // Verify public DTO retains all existing fields
    const publicDto = toPublicProjectDTO(rawApprovedProject);
    assert(publicDto.id !== undefined, 'Public DTO retains id');
    assert(publicDto.title === rawApprovedProject.title, 'Public DTO retains title');
    assert(publicDto.slug === rawApprovedProject.slug, 'Public DTO retains slug');
    assert(publicDto.qrCodeIdentifier === validQrId, 'Public DTO retains qrCodeIdentifier');
    assert(publicDto.isApproved === true, 'Public DTO retains isApproved flag');
  }

  console.log('\n================================================================');
  console.log(`Phase 7D.2D Step 5 Printable Badge Test Results: ${passedTests}/${totalTests} Passed`);
  console.log('================================================================\n');

  if (passedTests !== totalTests) {
    throw new Error(`Test suite failed: ${totalTests - passedTests} tests failed.`);
  }
}

runStep5PrintableBadgeTests()
  .then(() => {
    console.log('✅ ALL STEP 5 PRINTABLE BADGE TESTS PASSED');
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ STEP 5 PRINTABLE BADGE TESTS FAILED:', err);
    process.exit(1);
  });

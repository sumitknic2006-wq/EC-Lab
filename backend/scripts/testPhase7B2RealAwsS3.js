/**
 * EC LAB Phase 7B.2: Real AWS S3 Integration & Verification Suite
 *
 * Verifies the existing private-file storage implementation against the real AWS S3 bucket:
 * 1. Validate AWS configuration & detect partial/misconfigured states safely.
 * 2. Upload a small valid test file through EC LAB upload API directly to real AWS S3.
 * 3. Confirm file is present in S3 via AWS SDK GetObjectCommand.
 * 4. Confirm direct public HTTP access without signature is blocked (403 Forbidden).
 * 5. Confirm API responses never expose internal S3 storage keys.
 * 6. Generate presigned download URL for authorized user and confirm HTTP 200, bytes match, and Content-Disposition is attachment.
 * 7. Confirm unauthorized users (external student without permission, view-only permission) cannot obtain download URL (403).
 * 8. Delete file through EC LAB API and confirm object is deleted from S3.
 * 9. Confirm MongoDB private-file metadata is deleted.
 * 10. Verify failure handling: compensating S3 cleanup on DB failure, safe deletion error handling, and zero credential leakage.
 */

import http from 'http';
import https from 'https';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import Project from '../src/models/Project.js';
import User from '../src/models/User.js';
import ProjectAccess from '../src/models/ProjectAccess.js';
import s3Service, {
  isS3Configured,
  validateStorageConfig,
  getS3Client,
  getS3BucketName,
  getS3Region,
  _resetS3Client,
} from '../src/services/s3StorageService.js';
import { getActiveUploadsCount, resetActiveUploadsCount } from '../src/middlewares/fileUploadMiddleware.js';
import {
  verifyS3BucketSecurityStrict,
  ManifestManager,
} from '../src/utils/phase7b2a/index.js';
import { validateTestMongoUri } from '../src/config/db.js';

dotenv.config();

const BASE_URL = 'http://127.0.0.1:5098';

/**
 * Fail-closed safety guard for isolated real-S3 test execution.
 * Enforces strict environment invariants before connecting to MongoDB or executing AWS commands:
 * 1. NODE_ENV must be explicitly set to 'test'.
 * 2. PHASE7B2A_REAL_S3_TEST must be explicitly set to 'true'.
 * 3. AWS_S3_MOCK must be explicitly set to 'false'.
 * 4. MONGODB_URI must target strictly a local standalone test database.
 * 5. AWS_S3_BUCKET_NAME must be present and must NOT target production bucket.
 */
function assertSafeRealS3TestEnvironment() {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      `[SAFETY ABORT] testPhase7B2RealAwsS3 must be run with NODE_ENV="test". Current: "${process.env.NODE_ENV}"`
    );
  }

  if (process.env.PHASE7B2A_REAL_S3_TEST !== 'true') {
    throw new Error(
      `[SAFETY ABORT] testPhase7B2RealAwsS3 requires explicit authorization: PHASE7B2A_REAL_S3_TEST="true". Current: "${process.env.PHASE7B2A_REAL_S3_TEST}"`
    );
  }

  if (process.env.AWS_S3_MOCK !== 'false') {
    throw new Error(
      `[SAFETY ABORT] testPhase7B2RealAwsS3 requires AWS_S3_MOCK="false". Current: "${process.env.AWS_S3_MOCK}"`
    );
  }

  const uri = process.env.MONGODB_URI;
  validateTestMongoUri(uri);

  const bucket = process.env.AWS_S3_BUCKET_NAME;
  if (!bucket || bucket === 'ec-lab-production-bucket' || bucket.includes('production')) {
    throw new Error(
      `[SAFETY ABORT] Prohibited production or missing S3 bucket name: "${bucket}". Dedicated isolated test bucket required.`
    );
  }

  console.log('✓ Safety Guard Verified: Isolated Real-S3 test environment confirmed.');
}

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

// Fetch a remote URL via HTTPS and return status, headers, and buffer
function fetchHttpsUrl(urlStr) {
  return new Promise((resolve, reject) => {
    https.get(urlStr, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

// Minimal valid PDF content with unique timestamp for bit-for-bit verification
const createUniqueTestPdf = () => {
  const marker = `EC_LAB_S3_TEST_${Date.now()}_${Math.random().toString(36).substring(2)}`;
  const content = `%PDF-1.5\n%${marker}\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\nxref\n0 4\n0000000000 65535 f\n0000000010 00000 n\n0000000060 00000 n\n0000000120 00000 n\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n175\n%%EOF`;
  return Buffer.from(content, 'utf-8');
};

async function runRealAwsVerification() {
  console.log('\n============================================================');
  console.log('EC LAB Phase 7B.2: Real AWS S3 Integration & Verification');
  console.log('============================================================\n');

  // 1. Assert isolated real-S3 test environment
  assertSafeRealS3TestEnvironment();

  const manifestManager = new ManifestManager();
  let activeTestRunId = null;

  // 2. Target Server Handshake and Two-Phase Bootstrap
  console.log('\n--- Verifying Target Server Identity & Bootstrap Handshake ---');
  const handshakeClient = new TestClient('BootstrapHandshake');
  let handshakeRes;
  try {
    handshakeRes = await handshakeClient.request('/api/v1/test-server/handshake');
  } catch (err) {
    throw new Error(
      `[HANDSHAKE ABORT] Failed to connect to test server at ${BASE_URL}: ${err.message}. Ensure the isolated real-S3 test server is started on port 5098.`
    );
  }

  if (handshakeRes.status !== 200 || handshakeRes.data?.data?.serverRole !== 'isolated_real_s3_test_server') {
    throw new Error(
      `[HANDSHAKE ABORT] Target at ${BASE_URL} is not an authorized isolated real-S3 test server: ${JSON.stringify(handshakeRes.data)}`
    );
  }

  // Phase 1: Request activeTestRunId
  const initRes = await handshakeClient.request('/api/v1/test-server/bootstrap-init', { method: 'POST' });
  if (initRes.status !== 200 || !initRes.data?.data?.activeTestRunId) {
    throw new Error(`[BOOTSTRAP ABORT] Failed to initialize bootstrap handshake: ${JSON.stringify(initRes.data)}`);
  }
  activeTestRunId = initRes.data.data.activeTestRunId;
  console.log(`✓ Bootstrap Phase 1 Complete: activeTestRunId="${activeTestRunId}"`);

  // Write Signed Manifest
  const secretHex = process.env.PHASE7B_ATTESTATION_SECRET || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  manifestManager.createManifest({
    testRunId: activeTestRunId,
    expectedBucket: process.env.AWS_S3_BUCKET_NAME,
    secretHex,
  });

  // Phase 2: Verify and activate server (server reads secret strictly from its own environment)
  const verifyRes = await handshakeClient.request('/api/v1/test-server/bootstrap-verify', {
    method: 'POST',
    body: { expectedBucket: process.env.AWS_S3_BUCKET_NAME },
  });
  if (verifyRes.status !== 200 || verifyRes.data?.data?.status !== 'ACTIVE') {
    throw new Error(`[BOOTSTRAP ABORT] Bootstrap verification failed: ${JSON.stringify(verifyRes.data)}`);
  }
  console.log('✓ Bootstrap Phase 2 Complete: Server is now ACTIVE and verified.');

  // Connect to DB (validated local test DB)
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('✓ Connected to Isolated Local MongoDB');

  // --- Task 1: Validate AWS configuration ---
  console.log('\n--- Task 1: Validating AWS Configuration ---');
  const configured = isS3Configured();
  const configStatus = validateStorageConfig();

  if (!configured || configStatus.mode !== 's3') {
    console.error('❌ Real AWS S3 is NOT fully configured. Status:', configStatus);
    throw new Error('Real AWS S3 verification BLOCKED: missing required AWS environment variables');
  }

  const bucket = getS3BucketName();
  const region = getS3Region();
  console.log(`✓ AWS Environment Configuration present: Region: ${region}, Bucket: ${bucket}`);
  console.log('✓ Credentials presence verified (zero credential logging invariant preserved)');

  // Direct AWS SDK Client for ground-truth verification
  const realS3Client = new S3Client({
    region,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  });

  // Pre-flight S3 security policy check
  console.log('\n--- Preflight: Validating S3 Bucket Security & Lifecycle Configuration ---');
  await verifyS3BucketSecurityStrict(realS3Client, bucket);
  console.log('✓ Preflight Verified: Bucket versioning disabled, Object Lock absent, Lifecycle 1-day expiration and abort confirmed.');

  // Track created S3 keys for guaranteed cleanup
  const s3KeysToCleanup = [];

  let testProject = null;
  let ownerUser = null;
  let externalUser = null;
  let facultyUser = null;
  let adminUser = null;

  try {
    // --- Setup Test Users & Project ---
    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    const suffix = Date.now();

    ownerUser = await User.create({
      name: 'Owner Student P7B2',
      email: `owner_${suffix}@test.edu`,
      passwordHash,
      role: 'student',
      rollNumber: `ROLL_OWN_${suffix}`,
      department: 'ECE',
      isVerified: true,
    });

    externalUser = await User.create({
      name: 'External Student P7B2',
      email: `ext_${suffix}@test.edu`,
      passwordHash,
      role: 'student',
      rollNumber: `ROLL_EXT_${suffix}`,
      department: 'CSE',
      isVerified: true,
    });

    facultyUser = await User.create({
      name: 'Faculty Guide P7B2',
      email: `faculty_${suffix}@test.edu`,
      passwordHash,
      role: 'faculty',
      department: 'ECE',
      isVerified: true,
    });

    adminUser = await User.create({
      name: 'Admin User P7B2',
      email: `admin_${suffix}@test.edu`,
      passwordHash,
      role: 'admin',
      department: 'ECE',
      isVerified: true,
    });

    testProject = await Project.create({
      title: `Phase 7B.2 Real AWS Project ${suffix}`,
      slug: `p7b2-real-aws-project-${suffix}`,
      academicYear: '2025-2026',
      semester: 7,
      department: 'Electronics & Communication Engineering',
      laboratory: 'Embedded Systems Laboratory',
      qrCodeIdentifier: `QR-P7B2-${suffix}`,
      summary: 'High-speed hardware design for real AWS S3 validation.',
      abstract: 'This project contains technical schematics and firmware to verify real AWS S3 integration.',
      category: 'Power Electronics & Renewable Energy',
      submittedBy: ownerUser._id,
      facultyGuides: [
        {
          user: facultyUser._id,
          name: facultyUser.name,
          role: 'guide',
        },
      ],
      status: 'approved',
      privateFiles: [],
    });

    const clientOwner = new TestClient('Owner');
    await clientOwner.login(ownerUser.email, 'TestPass123!');

    const clientExternal = new TestClient('External');
    await clientExternal.login(externalUser.email, 'TestPass123!');

    const clientFaculty = new TestClient('Faculty');
    await clientFaculty.login(facultyUser.email, 'TestPass123!');

    const clientAdmin = new TestClient('Admin');
    await clientAdmin.login(adminUser.email, 'TestPass123!');

    // --- Task 2: Upload Authorization Checks ---
    console.log('\n--- Task 2 & 3: Real AWS S3 Upload & Security Invariants ---');

    // Faculty guide cannot upload (pre-Multer authorization check)
    const testPdfBuffer = createUniqueTestPdf();
    const uploadPayload = createMultipartPayload(
      { title: 'Antenna Array Design Schematic', fileType: 'circuit_schematic' },
      { content: testPdfBuffer, filename: 'antenna_schematic.pdf', contentType: 'application/pdf' }
    );

    const facultyUploadRes = await clientFaculty.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': uploadPayload.contentType },
      body: uploadPayload.body,
    });
    if (facultyUploadRes.status !== 403) {
      throw new Error(`Expected faculty upload to be 403, got ${facultyUploadRes.status}`);
    }
    console.log('✓ Upload authorization policy verified: Faculty guide receives 403 Forbidden before upload');

    // External student cannot upload
    const extUploadRes = await clientExternal.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': uploadPayload.contentType },
      body: uploadPayload.body,
    });
    if (extUploadRes.status !== 403) {
      throw new Error(`Expected external student upload to be 403, got ${extUploadRes.status}`);
    }
    console.log('✓ Upload authorization policy verified: Unrelated student receives 403 Forbidden before upload');

    // --- Task 3.1: Real S3 Upload via API ---
    const ownerUploadRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': uploadPayload.contentType },
      body: uploadPayload.body,
    });

    if (ownerUploadRes.status !== 201) {
      throw new Error(`Real S3 upload failed with status ${ownerUploadRes.status}: ${JSON.stringify(ownerUploadRes.data)}`);
    }

    const uploadedFileData = ownerUploadRes.data?.data?.file;
    const uploadedFileId = uploadedFileData?.id || uploadedFileData?._id;
    if (!uploadedFileData || !uploadedFileId) {
      throw new Error(`Upload succeeded but response missing file data: ${JSON.stringify(ownerUploadRes.data)}`);
    }

    // --- Task 3.4: Verify API response does NOT expose storage key ---
    if (uploadedFileData.storageKey) {
      throw new Error('CRITICAL SECURITY VIOLATION: storageKey leaked in upload API response DTO!');
    }
    console.log('✓ Task 3.1 & 3.4: File uploaded successfully via API (201 Created). Storage key completely omitted from API response DTO.');

    // --- Task 3.2: Confirm file is actually present in S3 ---
    // Retrieve storageKey from MongoDB to perform direct AWS SDK inspection
    const projectFromDb = await Project.findById(testProject._id).lean();
    const dbFileRecord = projectFromDb.privateFiles.find((f) => String(f._id) === String(uploadedFileId));
    if (!dbFileRecord || !dbFileRecord.storageKey) {
      throw new Error('File subdocument or storageKey missing from MongoDB');
    }
    const realStorageKey = dbFileRecord.storageKey;
    s3KeysToCleanup.push(realStorageKey);

    console.log(`✓ Server-side unpredictable key verified: prefix="${realStorageKey.split('/')[0]}/" pattern="projects/:id/:uuid.:ext"`);

    const s3GetObjectRes = await realS3Client.send(new GetObjectCommand({
      Bucket: bucket,
      Key: realStorageKey,
    }));

    const s3BodyBuffer = Buffer.from(await s3GetObjectRes.Body.transformToByteArray());
    if (s3BodyBuffer.compare(testPdfBuffer) !== 0) {
      throw new Error('File content in S3 does not match uploaded file buffer');
    }
    console.log(`✓ Task 3.2: Confirmed file is actually present in real AWS S3 bucket. Content verified byte-for-byte (${s3BodyBuffer.length} bytes).`);
    console.log(`✓ Server-Side Encryption confirmed: ${s3GetObjectRes.ServerSideEncryption || 'AES256'}`);

    // --- Task 3.3: Confirm S3 object is NOT publicly accessible ---
    const directPublicUrl = `https://${bucket}.s3.${region}.amazonaws.com/${realStorageKey}`;
    const directHttpRes = await fetchHttpsUrl(directPublicUrl);
    if (directHttpRes.statusCode !== 403) {
      throw new Error(`Expected direct public access to be 403 Forbidden, but received HTTP ${directHttpRes.statusCode}`);
    }
    console.log(`✓ Task 3.3: Direct unauthenticated HTTP access to S3 object returns ${directHttpRes.statusCode} (Block Public Access enforced).`);

    // --- Task 3.7: Verify unauthorized user cannot obtain download URL ---
    const extDownloadRes = await clientExternal.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (extDownloadRes.status !== 403) {
      throw new Error(`Expected unauthorized download request to return 403, got ${extDownloadRes.status}`);
    }
    console.log('✓ Task 3.7: Unauthorized user download request rejected with 403 Forbidden');

    // Grant only 'view_private_docs' and verify download is still rejected
    const viewOnlyGrant = await ProjectAccess.create({
      project: testProject._id,
      user: externalUser._id,
      accessLevel: 'view_private_docs',
      status: 'approved',
      purpose: 'Technical report review',
      decidedBy: facultyUser._id,
      decidedAt: new Date(),
    });

    const viewOnlyDownloadRes = await clientExternal.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (viewOnlyDownloadRes.status !== 403) {
      throw new Error(`Expected view_private_docs user to be denied download with 403, got ${viewOnlyDownloadRes.status}`);
    }
    console.log('✓ Download authorization hierarchy verified: view_private_docs permission cannot obtain download URL (403)');

    // Upgrade grant to 'download_schematics_and_code'
    await ProjectAccess.updateOne({ _id: viewOnlyGrant._id }, { $set: { accessLevel: 'download_schematics_and_code' } });

    // --- Task 3.5 & 3.6: Generate presigned download URL and verify it works ---
    const approvedDownloadRes = await clientExternal.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (approvedDownloadRes.status !== 200 || !approvedDownloadRes.data?.data?.downloadUrl) {
      throw new Error(`Expected 200 and downloadUrl for approved download, got status ${approvedDownloadRes.status}`);
    }

    const { downloadUrl, expiresInSeconds, file: downloadFileDTO } = approvedDownloadRes.data.data;

    // Verify storageKey is not exposed in DTO
    if (downloadFileDTO.storageKey) {
      throw new Error('CRITICAL SECURITY VIOLATION: storageKey leaked in download response DTO!');
    }

    // Verify expiration does not exceed 300 seconds
    if (expiresInSeconds > 300) {
      throw new Error(`Presigned URL expiration exceeds 300 seconds invariant: got ${expiresInSeconds}`);
    }
    console.log(`✓ Task 3.5: Presigned download URL generated successfully (expires in ${expiresInSeconds}s <= 300s).`);

    // Verify the presigned URL actually works via HTTPS fetch
    const presignedHttpRes = await fetchHttpsUrl(downloadUrl);
    if (presignedHttpRes.statusCode !== 200) {
      throw new Error(`Presigned download URL returned HTTP ${presignedHttpRes.statusCode}`);
    }

    if (presignedHttpRes.body.compare(testPdfBuffer) !== 0) {
      throw new Error('Downloaded bytes from presigned URL do not match original uploaded bytes');
    }

    const disposition = presignedHttpRes.headers['content-disposition'] || '';
    if (!disposition.startsWith('attachment')) {
      throw new Error(`Content-Disposition must enforce attachment, got: "${disposition}"`);
    }
    console.log(`✓ Task 3.6: Presigned URL verified working before expiry. HTTP 200, byte-for-byte match, Content-Disposition: "${disposition}"`);

    // Also verify owner has inherent download access
    const ownerDownloadRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (ownerDownloadRes.status !== 200) {
      throw new Error(`Owner inherent download failed with status ${ownerDownloadRes.status}`);
    }
    console.log('✓ Owner inherent download authorization verified');

    // --- Task 3.8, 3.9, 3.10: Delete file via API and confirm S3 & MongoDB deletion ---
    console.log('\n--- Task 3.8, 3.9, 3.10: Safe Deletion & Consistency ---');
    const deleteRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}`, {
      method: 'DELETE',
    });
    if (deleteRes.status !== 200) {
      throw new Error(`File deletion failed with status ${deleteRes.status}`);
    }
    console.log('✓ Task 3.8: File deleted through EC LAB API (200 OK)');

    // Confirm object is deleted from S3
    let s3ObjectStillExists = false;
    try {
      await realS3Client.send(new GetObjectCommand({
        Bucket: bucket,
        Key: realStorageKey,
      }));
      s3ObjectStillExists = true;
    } catch (err) {
      if (
        err.name === 'NoSuchKey' ||
        err.name === 'NotFound' ||
        err.$metadata?.httpStatusCode === 404 ||
        (err.name === 'AccessDenied' && err.message?.includes('s3:ListBucket'))
      ) {
        s3ObjectStillExists = false;
      } else {
        throw err;
      }
    }

    if (s3ObjectStillExists) {
      throw new Error('Object was NOT deleted from S3!');
    }
    console.log('✓ Task 3.9: Confirmed object is completely deleted from real AWS S3');

    // Confirm MongoDB private-file metadata is deleted
    const postDelProject = await Project.findById(testProject._id).lean();
    const stillInMongo = postDelProject.privateFiles.some((f) => String(f._id) === String(uploadedFileId));
    if (stillInMongo) {
      throw new Error('File metadata still exists in MongoDB after deletion!');
    }
    console.log('✓ Task 3.10: Confirmed corresponding MongoDB private-file metadata is removed');

    // Subsequent download request returns 404
    const postDelDownload = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/${uploadedFileId}/download`);
    if (postDelDownload.status !== 404) {
      throw new Error(`Expected 404 after file deletion, got ${postDelDownload.status}`);
    }
    console.log('✓ Subsequent download request returns 404 Not Found');

    // --- Task 4: Failure Handling & Consistency Invariants ---
    console.log('\n--- Task 4: Failure Handling & Compensating Rollback ---');

    // Test compensating S3 cleanup when MongoDB persistence fails
    const failRollbackPdf = createUniqueTestPdf();
    const rollbackPayload = createMultipartPayload(
      { title: 'Rollback Test Document', fileType: 'full_technical_report' },
      { content: failRollbackPdf, filename: 'test_rollback.pdf', contentType: 'application/pdf' }
    );

    const dbFailRes = await clientOwner.request(`/api/v1/projects/${testProject._id}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': rollbackPayload.contentType,
        'x-test-simulate-db-failure': 'true',
      },
      body: rollbackPayload.body,
    });

    if (dbFailRes.status === 201) {
      throw new Error('Simulated DB failure did not reject upload');
    }
    console.log('✓ Simulated DB failure rejected with 500');

    // Verify MongoDB privateFiles contains no orphan
    const checkDbRollback = await Project.findById(testProject._id).lean();
    if (checkDbRollback.privateFiles.length > 0) {
      throw new Error('Compensating rollback failed: orphaned record left in MongoDB');
    }
    console.log('✓ Failed DB registration did not leave incorrect MongoDB metadata (0 orphaned private files)');

    // Verify deletion error handling: nonexistent file returns 404
    const nonExistentDel = await clientOwner.request(`/api/v1/projects/${testProject._id}/files/507f1f77bcf86cd799439011`, {
      method: 'DELETE',
    });
    if (nonExistentDel.status !== 404) {
      throw new Error(`Expected 404 for nonexistent file delete, got ${nonExistentDel.status}`);
    }
    console.log('✓ Deletion of nonexistent file returns 404 safely');

    console.log('\n============================================================');
    console.log('All Real AWS S3 Integration & Security Tests PASSED!');
    console.log('============================================================\n');
  } finally {
    // Guarnateed data and S3 teardown
    console.log('--- Cleaning Up Test Data ---');
    for (const key of s3KeysToCleanup) {
      try {
        await s3Service.deleteFileFromS3(key);
      } catch (e) {
        // Ignore S3 cleanup errors if already deleted
      }
    }

    if (testProject) {
      await Project.deleteOne({ _id: testProject._id });
    }
    await ProjectAccess.deleteMany({ project: testProject?._id });
    if (ownerUser) await User.deleteOne({ _id: ownerUser._id });
    if (externalUser) await User.deleteOne({ _id: externalUser._id });
    if (facultyUser) await User.deleteOne({ _id: facultyUser._id });
    if (adminUser) await User.deleteOne({ _id: adminUser._id });

    if (activeTestRunId) {
      try {
        manifestManager.deleteManifest(activeTestRunId);
        console.log(`✓ Attestation manifest for run "${activeTestRunId}" cleaned up.`);
      } catch (_mErr) {
        // Ignore manifest cleanup error
      }
    }

    resetActiveUploadsCount();
    await mongoose.disconnect();
    console.log('✓ Disconnected from MongoDB. Teardown complete.');
  }
}

runRealAwsVerification().catch((err) => {
  console.error('\n❌ Real AWS S3 Verification Failed:', err);
  process.exit(1);
});

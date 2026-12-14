/**
 * EC LAB — Phase 2C Versioned S3 Permanent Deletion Isolated Regression Suite
 *
 * Strictly isolated tests covering all 12 Phase 2C requirements:
 * - Zero production `.env` usage, zero production AWS/S3/IAM/MongoDB calls.
 * - Uses only uniquely prefixed local loopback DB (`eclab_s3_versioned_test_<ts>_<hex>`)
 *   and version-aware mock storage / injected local mock S3Client.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_DB_NAME = `eclab_s3_versioned_test_${RUN_ID}`;
const EPHEMERAL_TEST_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_DB_NAME}`;
const ALLOWED_DB_REGEX = /^eclab_s3_versioned_test_[0-9]+_[0-9a-f]{8}$/;

if (!ALLOWED_DB_REGEX.test(EPHEMERAL_DB_NAME)) {
  throw new Error(`[SAFETY ABORT] Invalid ephemeral database name: ${EPHEMERAL_DB_NAME}`);
}

process.env.DOTENV_CONFIG_PATH = '/dev/null';
process.env.NODE_ENV = 'test';
process.env.AWS_S3_MOCK = 'true';
process.env.AWS_S3_BUCKET_NAME = 'eclab-test-isolated-storage-ap2';
process.env.AWS_REGION = 'ap-southeast-2';
process.env.PHASE7B2A_REAL_S3_TEST = 'false';
process.env.MONGODB_URI = EPHEMERAL_TEST_URI;
process.env.SESSION_SECRET = `test_versioned_s3_${crypto.randomBytes(24).toString('hex')}`;
process.env.CLIENT_URL = 'http://localhost:5173';

const { validateTestMongoUri } = await import('../src/config/db.js');
validateTestMongoUri(EPHEMERAL_TEST_URI);

const { default: app } = await import('../src/app.js');
const { default: User } = await import('../src/models/User.js');
const { default: Project } = await import('../src/models/Project.js');
const {
  uploadFileToS3,
  deleteFileFromS3,
  isBucketVersioningRequired,
  _setS3ClientForTesting,
  _setMockVersioning,
  _resetMockStorage,
  _resetS3Client,
  _getMockStorage,
} = await import('../src/services/s3StorageService.js');
const { validateFlowchartImageUrl } = await import('../src/utils/flowchartUrlValidator.js');
const {
  toPublicProjectDTO,
  toStudentProjectDTO,
  toReviewProjectDTO,
  toPrivateDocumentDTO,
  toPrivateDocumentListDTO,
} = await import('../src/utils/projectDTO.js');

const SAMPLE_VALID_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n%%EOF\n',
  'utf8'
);

let passed = 0;

async function check(label, fn) {
  await fn();
  passed += 1;
  console.log(`✅ PASS: ${label}`);
}

function createMultipartPayload(fields = {}, fileSpec = null) {
  const boundary = `----ECLabPhase2CBoundary${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        'utf8'
      )
    );
  }
  if (fileSpec) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileSpec.filename}"\r\nContent-Type: ${fileSpec.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    chunks.push(fileSpec.content);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

class TestHttpClient {
  constructor(baseUrl, clientId) {
    this.baseUrl = baseUrl;
    this.clientId = clientId;
    this.cookies = new Map();
    this.csrfToken = '';
  }

  captureCookies(res) {
    const raw = res.headers['set-cookie'];
    if (!raw) return;
    for (const item of Array.isArray(raw) ? raw : [raw]) {
      const [pair] = item.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  async request(pathUrl, { method = 'GET', headers = {}, body = null, csrfToken } = {}) {
    const url = new URL(pathUrl, this.baseUrl);
    const reqHeaders = {
      'x-test-client-id': this.clientId,
      ...headers,
    };
    if (this.cookies.size > 0) {
      reqHeaders.Cookie = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    const token = csrfToken !== undefined ? csrfToken : this.csrfToken;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase()) && token) {
      reqHeaders['x-csrf-token'] = token;
    }

    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8');
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = String(payloadBuf.length);
    }

    return new Promise((resolve, reject) => {
      const req = http.request(url, { method, headers: reqHeaders }, (res) => {
        this.captureCookies(res);
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          if (json?.data?.csrfToken) {
            this.csrfToken = json.data.csrfToken;
          }
          resolve({ status: res.statusCode, data: json, rawBody: text });
        });
      });
      req.on('error', reject);
      if (payloadBuf) req.write(payloadBuf);
      req.end();
    });
  }

  async login(email, password) {
    await this.request('/api/v1/auth/csrf-token');
    const res = await this.request('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.strictEqual(res.status, 200);
  }
}

async function safeDropEphemeralDb() {
  const conn = mongoose.connection;
  if (!conn || conn.readyState !== 1) {
    return;
  }
  const dbName = conn.db?.databaseName;
  if (dbName !== EPHEMERAL_DB_NAME) {
    throw new Error(`[SAFETY ABORT] Unexpected database during cleanup: ${dbName}`);
  }
  await conn.db.dropDatabase();
}

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 2C Versioned S3 Permanent Deletion Suite');
  console.log(`Target Ephemeral Local DB: ${EPHEMERAL_DB_NAME}`);
  console.log('================================================================\n');

  let server = null;
  let dbConnected = false;

  try {
    // Preflight collision check
    const adminCheckConn = await mongoose.createConnection('mongodb://127.0.0.1:27017/admin').asPromise();
    try {
      const dbs = await adminCheckConn.db.admin().listDatabases();
      assert.ok(
        !(dbs.databases || []).some((d) => d.name === EPHEMERAL_DB_NAME),
        'Ephemeral database must not pre-exist'
      );
    } finally {
      await adminCheckConn.close();
    }

    await mongoose.connect(EPHEMERAL_TEST_URI);
    dbConnected = true;
    await Promise.all([User.syncIndexes(), Project.syncIndexes()]);

    server = http.createServer(app);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // -----------------------------------------------------------------------
    // Unit/SDK Tests (Injected mock S3Client + version-aware mock store)
    // -----------------------------------------------------------------------
    await check('1 & 4. uploadFileToS3 captures VersionId and deleteFileFromS3 passes exact VersionId to DeleteObjectCommand', async () => {
      const sentCommands = [];
      process.env.AWS_S3_VERSIONING_ENABLED = 'true';
      _setS3ClientForTesting({
        send: async (cmd) => {
          sentCommands.push(cmd);
          if (cmd.constructor.name === 'PutObjectCommand') {
            return {
              $metadata: { httpStatusCode: 200 },
              ETag: '"etag-sdk-1"',
              VersionId: 'sdk-ver-001',
            };
          }
          if (cmd.constructor.name === 'DeleteObjectCommand') {
            return {
              $metadata: { httpStatusCode: 204 },
              VersionId: cmd.input.VersionId,
            };
          }
          throw new Error(`Unexpected command ${cmd.constructor.name}`);
        },
      });

      try {
        const up = await uploadFileToS3({
          buffer: SAMPLE_VALID_PDF,
          storageKey: 'projects/test/doc1.pdf',
          mimeType: 'application/pdf',
          originalFileName: 'doc1.pdf',
        });
        assert.strictEqual(up.versionId, 'sdk-ver-001');
        assert.strictEqual(up.eTag, '"etag-sdk-1"');

        const del = await deleteFileFromS3('projects/test/doc1.pdf', 'sdk-ver-001');
        assert.strictEqual(del.deleted, true);
        assert.strictEqual(del.permanent, true);
        assert.strictEqual(del.reason, 'version_deleted');

        const deleteCmd = sentCommands.find((c) => c.constructor.name === 'DeleteObjectCommand');
        assert.strictEqual(deleteCmd.input.Bucket, 'eclab-test-isolated-storage-ap2');
        assert.strictEqual(deleteCmd.input.Key, 'projects/test/doc1.pdf');
        assert.strictEqual(deleteCmd.input.VersionId, 'sdk-ver-001');
      } finally {
        _resetS3Client();
        delete process.env.AWS_S3_VERSIONING_ENABLED;
      }
    });

    await check('5. Multi-version mock store deletes only target VersionId and leaves sibling version intact', async () => {
      _resetMockStorage();
      const key = 'projects/multi/shared.pdf';
      const v1 = await uploadFileToS3({
        buffer: SAMPLE_VALID_PDF,
        storageKey: key,
        mimeType: 'application/pdf',
        originalFileName: 'v1.pdf',
      });
      const v2 = await uploadFileToS3({
        buffer: Buffer.from('%PDF-1.4\n%%v2\n%%EOF\n'),
        storageKey: key,
        mimeType: 'application/pdf',
        originalFileName: 'v2.pdf',
      });
      assert.ok(v1.versionId && v2.versionId && v1.versionId !== v2.versionId);

      const delV2 = await deleteFileFromS3(key, v2.versionId);
      assert.strictEqual(delV2.deleted, true);
      assert.strictEqual(delV2.permanent, true);

      const storeEntry = _getMockStorage().get(key);
      assert.ok(storeEntry, 'Key entry must remain for surviving v1');
      assert.strictEqual(storeEntry.versions.has(v2.versionId), false);
      assert.strictEqual(storeEntry.versions.has(v1.versionId), true);

      const delV1 = await deleteFileFromS3(key, v1.versionId);
      assert.strictEqual(delV1.deleted, true);
      assert.strictEqual(_getMockStorage().has(key), false);
    });

    await check('10 & 11. Unversioned test storage remains compatible while versioned/prod bucket always requires VersionId', async () => {
      _resetMockStorage();
      assert.strictEqual(
        isBucketVersioningRequired({ bucketName: 'ec-lab-private-storage-2026', isMock: true }),
        true
      );
      process.env.AWS_S3_VERSIONING_ENABLED = 'false';
      assert.strictEqual(
        isBucketVersioningRequired({ bucketName: 'ec-lab-private-storage-2026', isMock: false }),
        true,
        'Production bucket must ignore AWS_S3_VERSIONING_ENABLED=false'
      );
      delete process.env.AWS_S3_VERSIONING_ENABLED;

      // Unversioned mock mode compatibility
      _setMockVersioning(false);
      const unvUp = await uploadFileToS3({
        buffer: SAMPLE_VALID_PDF,
        storageKey: 'projects/unv/doc.pdf',
        mimeType: 'application/pdf',
        originalFileName: 'doc.pdf',
      });
      assert.strictEqual(unvUp.versionId, null);
      const unvDel = await deleteFileFromS3('projects/unv/doc.pdf', null);
      assert.strictEqual(unvDel.deleted, true);
      assert.strictEqual(unvDel.reason, 'unversioned_deleted');

      // Real SDK mock against unversioned test bucket
      _setS3ClientForTesting({
        send: async (cmd) => ({
          $metadata: { httpStatusCode: cmd.constructor.name === 'DeleteObjectCommand' ? 204 : 200 },
        }),
      });
      try {
        const sdkUnvDel = await deleteFileFromS3('projects/unv/sdk.pdf', null);
        assert.strictEqual(sdkUnvDel.deleted, true);
        assert.strictEqual(sdkUnvDel.reason, 'unversioned_deleted');
      } finally {
        _resetS3Client();
        _resetMockStorage();
      }
    });

    // -----------------------------------------------------------------------
    // HTTP + MongoDB Integrated Scenarios
    // -----------------------------------------------------------------------
    const passwordHash = await bcrypt.hash('StrongPass123!', 10);
    const [ownerUser, facultyUser, extUser] = await Promise.all([
      User.create({
        name: 'Phase2C Owner',
        email: `owner_2c_${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'student',
        rollNumber: `EC2C_${RUN_ID}`,
      }),
      User.create({
        name: 'Phase2C Faculty',
        email: `faculty_2c_${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'faculty',
        facultyId: `FAC2C_${RUN_ID}`,
      }),
      User.create({
        name: 'Phase2C External',
        email: `ext_2c_${RUN_ID}@eclab.test`,
        passwordHash,
        role: 'student',
        rollNumber: `EXT2C_${RUN_ID}`,
      }),
    ]);

    const projectDoc = await Project.create({
      title: 'Versioned S3 Security Fixture',
      slug: `versioned-s3-fixture-${RUN_ID}`,
      academicYear: '2026-2027',
      semester: 7,
      laboratory: 'VLSI Lab',
      qrCodeIdentifier: `ECLAB-2C-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      summary: 'Isolated fixture verifying VersionId tracking and permanent S3 deletion.',
      abstract: 'Complete technical abstract for isolated versioned S3 testing.',
      category: 'VLSI & Microelectronics',
      submittedBy: ownerUser._id,
      facultyGuides: [{ faculty: facultyUser._id, name: facultyUser.name }],
      status: 'approved',
      privateFiles: [],
    });

    const ownerClient = new TestHttpClient(baseUrl, 'owner2c');
    const facultyClient = new TestHttpClient(baseUrl, 'faculty2c');
    const extClient = new TestHttpClient(baseUrl, 'ext2c');
    await Promise.all([
      ownerClient.login(ownerUser.email, 'StrongPass123!'),
      facultyClient.login(facultyUser.email, 'StrongPass123!'),
      extClient.login(extUser.email, 'StrongPass123!'),
    ]);

    await check('2 & 3. Upload persists s3VersionId in MongoDB and all DTO variants omit s3VersionId & storageKey', async () => {
      _resetMockStorage();
      const payload = createMultipartPayload(
        { title: 'Versioned Schematic', fileType: 'circuit_schematic' },
        { content: SAMPLE_VALID_PDF, filename: 'ver_schem.pdf', contentType: 'application/pdf' }
      );
      const upRes = await ownerClient.request(`/api/v1/projects/${projectDoc._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': payload.contentType },
        body: payload.body,
      });
      assert.strictEqual(upRes.status, 201);
      const fileDto = upRes.data?.data?.file;
      assert.ok(fileDto?.id);
      assert.strictEqual(fileDto.s3VersionId, undefined);
      assert.strictEqual(fileDto.storageKey, undefined);

      const freshProject = await Project.findById(projectDoc._id).lean();
      const subdoc = freshProject.privateFiles.find((f) => String(f._id) === String(fileDto.id));
      assert.ok(subdoc.storageKey);
      assert.ok(typeof subdoc.s3VersionId === 'string' && subdoc.s3VersionId.startsWith('mock-ver-'));
      assert.ok(_getMockStorage().get(subdoc.storageKey)?.versions.has(subdoc.s3VersionId));

      const dtosJson = JSON.stringify([
        toPrivateDocumentDTO(subdoc),
        toPrivateDocumentListDTO(freshProject.privateFiles),
        toPublicProjectDTO(freshProject),
        toStudentProjectDTO(freshProject),
        toReviewProjectDTO(freshProject),
      ]);
      assert.ok(!dtosJson.includes(subdoc.s3VersionId), 'No DTO may expose s3VersionId');
      assert.ok(!dtosJson.includes(subdoc.storageKey), 'No DTO may expose storageKey');
    });

    await check('6. Failed MongoDB persistence rolls back exact uploaded VersionId cleanly', async () => {
      const beforeKeys = new Set(_getMockStorage().keys());
      const payload = createMultipartPayload(
        { title: 'Rollback Test Spec', fileType: 'other' },
        { content: SAMPLE_VALID_PDF, filename: 'rollback.pdf', contentType: 'application/pdf' }
      );
      const failRes = await ownerClient.request(`/api/v1/projects/${projectDoc._id}/files`, {
        method: 'POST',
        headers: {
          'Content-Type': payload.contentType,
          'x-test-simulate-db-failure': 'true',
        },
        body: payload.body,
      });
      assert.strictEqual(failRes.status, 500);
      assert.deepStrictEqual(
        Array.from(_getMockStorage().keys()),
        Array.from(beforeKeys),
        'Failed DB upload must permanently clean up its uploaded S3 version'
      );
    });

    await check('7 & 8. AccessDenied and unconfirmed S3 delete errors preserve MongoDB metadata without deleting subdoc', async () => {
      const projectBefore = await Project.findById(projectDoc._id).lean();
      const targetFile = projectBefore.privateFiles[0];
      assert.ok(targetFile?.s3VersionId);

      process.env.AWS_S3_VERSIONING_ENABLED = 'true';
      const origErr = console.error;
      const capturedLogs = [];
      console.error = (...args) => capturedLogs.push(args.map(String).join(' '));

      try {
        // 7. AccessDenied (403)
        _setS3ClientForTesting({
          send: async () => {
            const err = new Error('User is not authorized to perform: s3:DeleteObjectVersion secret=RAW_AWS_SECRET');
            err.name = 'AccessDenied';
            err.$metadata = { httpStatusCode: 403 };
            throw err;
          },
        });
        const deniedRes = await ownerClient.request(
          `/api/v1/projects/${projectDoc._id}/files/${targetFile._id}`,
          { method: 'DELETE' }
        );
        assert.strictEqual(deniedRes.status, 500);
        assert.strictEqual(deniedRes.data?.reason, 's3_access_denied');

        const afterDenied = await Project.findById(projectDoc._id).lean();
        assert.strictEqual(
          afterDenied.privateFiles.some((f) => String(f._id) === String(targetFile._id)),
          true,
          'AccessDenied must preserve MongoDB file metadata'
        );
        const logText = capturedLogs.join('\n');
        assert.ok(!logText.includes('RAW_AWS_SECRET'), 'Logs must never leak raw SDK error messages');

        // 8. Unconfirmed non-2xx / unexpected delete marker response preserves MongoDB metadata
        _setS3ClientForTesting({
          send: async () => ({
            $metadata: { httpStatusCode: 204 },
            DeleteMarker: true,
            VersionId: targetFile.s3VersionId,
          }),
        });
        const markerRes = await ownerClient.request(
          `/api/v1/projects/${projectDoc._id}/files/${targetFile._id}`,
          { method: 'DELETE' }
        );
        assert.strictEqual(markerRes.status, 502);
        const afterMarker = await Project.findById(projectDoc._id).lean();
        assert.strictEqual(
          afterMarker.privateFiles.some((f) => String(f._id) === String(targetFile._id)),
          true,
          'Unexpected DeleteMarker response must preserve MongoDB file metadata'
        );
      } finally {
        console.error = origErr;
        _resetS3Client();
        delete process.env.AWS_S3_VERSIONING_ENABLED;
      }
    });

    await check('9 & 10. Legacy null-VersionId records fail closed (409), issue zero S3 DeleteObject calls, and preserve DB/S3', async () => {
      const legacyKey = `projects/${projectDoc._id}/legacy-pre-versioning.pdf`;
      const legacyUp = await uploadFileToS3({
        buffer: SAMPLE_VALID_PDF,
        storageKey: legacyKey,
        mimeType: 'application/pdf',
        originalFileName: 'legacy.pdf',
      });

      const updated = await Project.findByIdAndUpdate(
        projectDoc._id,
        {
          $push: {
            privateFiles: {
              title: 'Legacy Unversioned Document',
              fileType: 'other',
              storageKey: legacyKey,
              s3VersionId: null,
              originalFileName: 'legacy.pdf',
              mimeType: 'application/pdf',
              fileSizeBytes: SAMPLE_VALID_PDF.length,
            },
          },
        },
        { returnDocument: 'after', runValidators: true }
      );
      const legacySubdoc = updated.privateFiles.find((f) => f.storageKey === legacyKey);
      assert.strictEqual(legacySubdoc.s3VersionId, null);

      // Verify fail-closed in mock versioned mode
      const delLegacyMock = await ownerClient.request(
        `/api/v1/projects/${projectDoc._id}/files/${legacySubdoc._id}`,
        { method: 'DELETE' }
      );
      assert.strictEqual(delLegacyMock.status, 409);
      assert.strictEqual(delLegacyMock.data?.reason, 'legacy_version_id_required');

      const entryAfterLegacy = _getMockStorage().get(legacyKey);
      assert.strictEqual(entryAfterLegacy.deleteMarkers.size, 0, 'Must create zero delete markers');
      assert.strictEqual(entryAfterLegacy.versions.has(legacyUp.versionId), true);

      // Verify fail-closed with AWS_S3_VERSIONING_ENABLED=true and injected SDK client: zero calls made
      process.env.AWS_S3_VERSIONING_ENABLED = 'true';
      let sdkCalled = false;
      _setS3ClientForTesting({
        send: async () => {
          sdkCalled = true;
          return { $metadata: { httpStatusCode: 204 } };
        },
      });
      try {
        const delLegacySdk = await ownerClient.request(
          `/api/v1/projects/${projectDoc._id}/files/${legacySubdoc._id}`,
          { method: 'DELETE' }
        );
        assert.strictEqual(delLegacySdk.status, 409);
        assert.strictEqual(sdkCalled, false, 'Must issue zero unversioned DeleteObjectCommand calls');
      } finally {
        _resetS3Client();
        delete process.env.AWS_S3_VERSIONING_ENABLED;
      }

      const dbAfterLegacy = await Project.findById(projectDoc._id).lean();
      assert.strictEqual(
        dbAfterLegacy.privateFiles.some((f) => String(f._id) === String(legacySubdoc._id)),
        true,
        'Legacy record metadata must be preserved when deletion fails closed'
      );
    });

    await check('12. Delete AuthZ, CSRF protection, and owner permanent versioned deletion end-to-end', async () => {
      const current = await Project.findById(projectDoc._id).lean();
      const versionedFile = current.privateFiles.find((f) => typeof f.s3VersionId === 'string');
      assert.ok(versionedFile);

      const extDel = await extClient.request(
        `/api/v1/projects/${projectDoc._id}/files/${versionedFile._id}`,
        { method: 'DELETE' }
      );
      assert.strictEqual(extDel.status, 403);

      const facDel = await facultyClient.request(
        `/api/v1/projects/${projectDoc._id}/files/${versionedFile._id}`,
        { method: 'DELETE' }
      );
      assert.strictEqual(facDel.status, 403);

      const noCsrfDel = await ownerClient.request(
        `/api/v1/projects/${projectDoc._id}/files/${versionedFile._id}`,
        { method: 'DELETE', csrfToken: '' }
      );
      assert.strictEqual(noCsrfDel.status, 403);

      const ownerDel = await ownerClient.request(
        `/api/v1/projects/${projectDoc._id}/files/${versionedFile._id}`,
        { method: 'DELETE' }
      );
      assert.strictEqual(ownerDel.status, 200);
      assert.strictEqual(
        _getMockStorage().get(versionedFile.storageKey),
        undefined,
        'Permanent mock version delete removes object completely'
      );

      const afterDelProject = await Project.findById(projectDoc._id).lean();
      assert.strictEqual(
        afterDelProject.privateFiles.some((f) => String(f._id) === String(versionedFile._id)),
        false
      );
    });

    await check('13. Ambiguous AWS DeleteObject response without VersionId fails closed and preserves DB', async () => {
      const payload = createMultipartPayload(
        { title: 'Ambiguous Delete Check', fileType: 'other' },
        { content: SAMPLE_VALID_PDF, filename: 'ambig.pdf', contentType: 'application/pdf' }
      );
      const upRes = await ownerClient.request(`/api/v1/projects/${projectDoc._id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': payload.contentType },
        body: payload.body,
      });
      assert.strictEqual(upRes.status, 201);
      const fileId = upRes.data.data.file.id;

      process.env.AWS_S3_VERSIONING_ENABLED = 'true';
      _setS3ClientForTesting({
        send: async () => ({ $metadata: { httpStatusCode: 204 } }), // Missing VersionId
      });
      try {
        const ambigRes = await ownerClient.request(
          `/api/v1/projects/${projectDoc._id}/files/${fileId}`,
          { method: 'DELETE' }
        );
        assert.strictEqual(ambigRes.status, 502);
        const afterAmbig = await Project.findById(projectDoc._id).lean();
        assert.strictEqual(
          afterAmbig.privateFiles.some((f) => String(f._id) === String(fileId)),
          true
        );
      } finally {
        _resetS3Client();
        delete process.env.AWS_S3_VERSIONING_ENABLED;
      }

      // 14. Concurrent DELETE requests on the same file do not create inconsistent metadata
      process.env.AWS_S3_VERSIONING_ENABLED = 'true';
      _setS3ClientForTesting({
        send: async (cmd) => {
          await new Promise((r) => setTimeout(r, 40));
          return {
            $metadata: { httpStatusCode: 204 },
            VersionId: cmd.input.VersionId,
          };
        },
      });
      try {
        const [delA, delB] = await Promise.all([
          ownerClient.request(`/api/v1/projects/${projectDoc._id}/files/${fileId}`, {
            method: 'DELETE',
          }),
          ownerClient.request(`/api/v1/projects/${projectDoc._id}/files/${fileId}`, {
            method: 'DELETE',
          }),
        ]);
        const statuses = [delA.status, delB.status].sort((a, b) => a - b);
        assert.deepStrictEqual(statuses, [200, 409]);
        const afterConc = await Project.findById(projectDoc._id).lean();
        assert.strictEqual(
          afterConc.privateFiles.some((f) => String(f._id) === String(fileId)),
          false
        );
      } finally {
        _resetS3Client();
        delete process.env.AWS_S3_VERSIONING_ENABLED;
      }
    });

    await check('15. Backend flowchartUrlValidator permits approved origins and blocks SSRF/unapproved hosts', () => {
      assert.strictEqual(
        validateFlowchartImageUrl('https://raw.githubusercontent.com/user/repo/main/arch.png').valid,
        true
      );
      for (const badUrl of [
        'https://arbitrary-untrusted.example/x.png',
        'http://127.0.0.1:5001/health',
        'https://169.254.169.254/latest/meta-data/',
        'https://10.0.0.1/img.png',
        'https://192.168.1.1/img.png',
        'https://localhost/img.png',
        'http://raw.githubusercontent.com/user/repo/main/arch.png',
      ]) {
        assert.strictEqual(validateFlowchartImageUrl(badUrl).valid, false, `Expected rejected URL: ${badUrl}`);
      }
    });

    console.log('\n================================================================');
    console.log(`Phase 2C S3 Versioned Deletion Suite: ${passed} checks passed.`);
    console.log('================================================================');
  } finally {
    _resetS3Client();
    _resetMockStorage();
    delete process.env.AWS_S3_VERSIONING_ENABLED;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (dbConnected && mongoose.connection.readyState === 1) {
      await safeDropEphemeralDb();
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

runTests().catch((err) => {
  console.error('❌ Phase 2C S3 Versioned Deletion Suite Failed:', err);
  process.exit(1);
});

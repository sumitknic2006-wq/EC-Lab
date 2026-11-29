/**
 * Phase 7B.2A: Comprehensive Offline Test Suite
 *
 * Verifies all 8 required architectural domains (Categories A through H) with 100% offline mocks:
 * - Category A: TransitionEvidence Security (forgery, replay, wrong run/req/op/state, metadata primitives)
 * - Category B: State Machine & Counter Invariants (illegal transitions, double transitions, underflow panic)
 * - Category C: Reconciliation Manager (sync throw, async reject, concurrent single-flight, tracker cleanup)
 * - Category D: Drain Engine (generation fencing, timeout, cancellation signal, stale completion fence, revocation lock)
 * - Category E: Two-Phase Bootstrap Controller (init single-flight, verify HMAC, route 503 gating)
 * - Category F: Process Lockfile Manager (atomic wx, ownerToken matching, foreign lock protection)
 * - Category G: S3 Security Preflight Validator (Object Lock exact error, versioning, dense Rules, prefix overlap, 1-day)
 * - Category H: MongoDB Isolation Guard (Atlas SRV reject, non-local host reject, production DB reject)
 *
 * Execution Safety: Zero database connections, zero AWS network calls.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import http from 'http';
import {
  GetObjectLockConfigurationCommand,
  GetBucketVersioningCommand,
  GetBucketLifecycleConfigurationCommand,
} from '@aws-sdk/client-s3';

// Enforce test environment
process.env.NODE_ENV = 'test';
import app, { serverBootstrapController } from '../src/app.js';
import {
  TransitionEvidenceToken,
  createTransitionEvidence,
  consumeAndValidateEvidence,
  createStorageRequest,
  createTestRun,
  transitionRequestState,
  transitionRunState,
  reconcileSingleRequest,
  endRunGraceful,
  ProcessLockManager,
  ManifestManager,
  BootstrapController,
  verifyS3BucketSecurityStrict,
  assertSdkMetadata,
  assertStrictArray,
} from '../src/utils/phase7b2a/index.js';
import { validateTestMongoUri } from '../src/config/db.js';

let totalTests = 0;
let passedTests = 0;
const failures = [];

function assert(condition, testName) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ PASS: ${testName}`);
  } else {
    failures.push(testName);
    console.error(`  ❌ FAIL: ${testName}`);
  }
}

function assertThrows(fn, expectedSubstr, testName) {
  totalTests++;
  try {
    fn();
    failures.push(`${testName} (did not throw)`);
    console.error(`  ❌ FAIL: ${testName} - Expected error containing "${expectedSubstr}", but it did not throw`);
  } catch (err) {
    if (!expectedSubstr || err.message.includes(expectedSubstr)) {
      passedTests++;
      console.log(`  ✅ PASS: ${testName} - Threw expected "${expectedSubstr}"`);
    } else {
      failures.push(`${testName} (threw wrong error: ${err.message})`);
      console.error(`  ❌ FAIL: ${testName} - Expected "${expectedSubstr}", got "${err.message}"`);
    }
  }
}

async function assertRejects(promiseFn, expectedSubstr, testName) {
  totalTests++;
  try {
    await promiseFn();
    failures.push(`${testName} (did not reject)`);
    console.error(`  ❌ FAIL: ${testName} - Expected rejection containing "${expectedSubstr}", but resolved`);
  } catch (err) {
    if (!expectedSubstr || err.message.includes(expectedSubstr)) {
      passedTests++;
      console.log(`  ✅ PASS: ${testName} - Rejected with expected "${expectedSubstr}"`);
    } else {
      failures.push(`${testName} (rejected with wrong error: ${err.message})`);
      console.error(`  ❌ FAIL: ${testName} - Expected "${expectedSubstr}", got "${err.message}"`);
    }
  }
}

async function runAllTests() {
  console.log('\n============================================================');
  console.log('EC LAB Phase 7B.2A: Master Offline Architecture Verification');
  console.log('============================================================\n');

  // =========================================================================
  // CATEGORY A: TransitionEvidence Security
  // =========================================================================
  console.log('\n--- Category A: TransitionEvidence Security ---');

  // A.1: Reject public construction / forgery
  assertThrows(
    () => new TransitionEvidenceToken(),
    'E_FORGERY_DETECTED',
    'A.1: Public constructor cannot be invoked directly (forgery prevented)'
  );

  // A.2: Genuine token creation and single consumption
  const runId1 = 'run-cat-a-1';
  const reqId1 = 'req-cat-a-1';
  const opId1 = 'op-cat-a-1';
  const token1 = createTransitionEvidence({
    testRunId: runId1,
    requestId: reqId1,
    operationId: opId1,
    expectedSourceState: 'reconciling',
    operationType: 'STANDARD_STORAGE_CLEANUP',
    verifiedOutcome: 'S3_RESOURCE_DELETED',
    metadata: { key: 'projects/123/file.pdf', count: 1, active: true },
  });

  assert(token1 && typeof token1 === 'object', 'A.2a: Valid token created via trusted factory');

  const consumedOutcome = consumeAndValidateEvidence(token1, runId1, reqId1, 'reconciling');
  assert(consumedOutcome.verifiedOutcome === 'S3_RESOURCE_DELETED', 'A.2b: Token consumed successfully first time');

  // A.3: Replay rejection
  assertThrows(
    () => consumeAndValidateEvidence(token1, runId1, reqId1, 'reconciling'),
    'E_EVIDENCE_ALREADY_CONSUMED',
    'A.3: Replay attack fails closed (already consumed)'
  );

  // A.4: Wrong run ID rejection
  const token2 = createTransitionEvidence({
    testRunId: 'run-valid',
    requestId: 'req-valid',
    operationId: 'op-valid',
    expectedSourceState: 'reconciling',
    operationType: 'TEST',
    verifiedOutcome: 'SUCCESS',
  });
  assertThrows(
    () => consumeAndValidateEvidence(token2, 'run-WRONG', 'req-valid', 'reconciling'),
    'E_EVIDENCE_RUN_MISMATCH',
    'A.4: Wrong run ID rejected'
  );

  // A.5: Wrong request ID rejection
  assertThrows(
    () => consumeAndValidateEvidence(token2, 'run-valid', 'req-WRONG', 'reconciling'),
    'E_EVIDENCE_REQUEST_MISMATCH',
    'A.5: Wrong request ID rejected'
  );

  // A.6: Wrong source state rejection
  assertThrows(
    () => consumeAndValidateEvidence(token2, 'run-valid', 'req-valid', 'committed_known'),
    'E_EVIDENCE_STATE_MISMATCH',
    'A.6: Wrong source state rejected'
  );

  // A.7: Metadata validation: Reject non-primitives
  assertThrows(
    () =>
      createTransitionEvidence({
        testRunId: 'r',
        requestId: 'req',
        operationId: 'op',
        expectedSourceState: 's',
        operationType: 't',
        verifiedOutcome: 'o',
        metadata: { nestedObj: { deep: 'malicious' } },
      }),
    'E_INVALID_PAYLOAD',
    'A.7: Reject nested object metadata (primitives only)'
  );

  // A.8: Metadata validation: Reject functions / symbols
  assertThrows(
    () =>
      createTransitionEvidence({
        testRunId: 'r',
        requestId: 'req',
        operationId: 'op',
        expectedSourceState: 's',
        operationType: 't',
        verifiedOutcome: 'o',
        metadata: { maliciousFn: () => {} },
      }),
    'E_INVALID_PAYLOAD',
    'A.8: Reject function in metadata'
  );

  // =========================================================================
  // CATEGORY B: State Machine & Counter Invariants
  // =========================================================================
  console.log('\n--- Category B: State Machine & Counter Invariants ---');

  const runB = createTestRun({ id: 'run-b-1', bucketName: 'test-bucket' });
  const reqB = createStorageRequest({ id: 'req-b-1' });

  // B.1: Valid transition idle -> in_flight increments counter
  transitionRequestState(runB, reqB, 'in_flight');
  assert(reqB.state === 'in_flight', 'B.1a: Request transitioned to in_flight');
  assert(runB.inFlightCount === 1, 'B.1b: inFlightCount incremented to 1');

  // B.2: Illegal transition in_flight -> consumed_success (skipping reconcile)
  assertThrows(
    () => transitionRequestState(runB, reqB, 'consumed_success'),
    'E_ILLEGAL_TRANSITION',
    'B.2: Illegal transition rejected (in_flight -> consumed_success disallowed)'
  );

  // B.3: Double transition
  assertThrows(
    () => transitionRequestState(runB, reqB, 'in_flight'),
    'E_DOUBLE_TRANSITION',
    'B.3: Double transition to current state rejected'
  );

  // B.4: Valid transition in_flight -> committed_known decrements counter
  transitionRequestState(runB, reqB, 'committed_known');
  assert(reqB.state === 'committed_known', 'B.4a: Request transitioned to committed_known');
  assert(runB.inFlightCount === 0, 'B.4b: inFlightCount decremented to 0');

  // B.5: Counter underflow triggers controlled fatal panic
  const runUnderflow = createTestRun({ id: 'run-underflow', bucketName: 'test-bucket' });
  const reqUnderflow = createStorageRequest({ id: 'req-underflow' });
  reqUnderflow.state = 'in_flight'; // manually injected for invariant test
  runUnderflow.inFlightCount = 0; // counter artificially 0 to test underflow guard
  assertThrows(
    () => transitionRequestState(runUnderflow, reqUnderflow, 'committed_known'),
    'inFlightCount dropped below zero',
    'B.5: In-flight counter underflow (<0) triggers controlled fatal panic'
  );

  // B.6: Ambiguous PUT safety lock: cannot transition to consumed_failure
  const reqAmbiguous = createStorageRequest({ id: 'req-ambig' });
  transitionRequestState(runB, reqAmbiguous, 'in_flight');
  transitionRequestState(runB, reqAmbiguous, 'committed_ambiguous');
  assert(reqAmbiguous.isAmbiguous === true, 'B.6a: Request marked isAmbiguous');
  assert(runB.hasUnresolvedStorageState === true, 'B.6b: Run flagged hasUnresolvedStorageState');

  transitionRequestState(runB, reqAmbiguous, 'reconciling');
  const ambigToken = createTransitionEvidence({
    testRunId: runB.id,
    requestId: reqAmbiguous.id,
    operationId: 'op-ambig-1',
    expectedSourceState: 'reconciling',
    operationType: 'AMBIGUOUS_PUT',
    verifiedOutcome: 'TEST',
  });

  assertThrows(
    () => transitionRequestState(runB, reqAmbiguous, 'consumed_failure', ambigToken),
    'E_AMBIGUOUS_SAFETY_VIOLATION',
    'B.6c: Ambiguous PUT is strictly prohibited from transitioning to consumed_failure'
  );

  assertThrows(
    () => transitionRequestState(runB, reqAmbiguous, 'consumed_success', ambigToken),
    'E_AMBIGUOUS_SAFETY_VIOLATION',
    'B.6d: Ambiguous PUT is strictly prohibited from transitioning to consumed_success'
  );

  // B.7: Run Revocation Inviolability: Cannot revoke run with unresolved storage
  transitionRunState(runB, 'active');
  transitionRunState(runB, 'closing');
  assertThrows(
    () => transitionRunState(runB, 'revoked'),
    'E_REVOCATION_INVIOLABILITY',
    'B.7: Run cannot be revoked while unresolved storage state exists'
  );

  // =========================================================================
  // CATEGORY C: Reconciliation Manager
  // =========================================================================
  console.log('\n--- Category C: Reconciliation Manager ---');

  const runC = createTestRun({ id: 'run-c-1', bucketName: 'test-bucket' });
  runC.state = 'active';

  // C.1: Synchronous deferred promise publication and stable reference
  const reqC1 = createStorageRequest({ id: 'req-c-1', s3Key: 'projects/1/file1.pdf' });
  transitionRequestState(runC, reqC1, 'in_flight');
  transitionRequestState(runC, reqC1, 'committed_known');

  const mockS3ClientSuccess = {
    deleteObject: async () => ({ $metadata: { httpStatusCode: 204 } }),
  };

  const p1 = reconcileSingleRequest(runC, reqC1, mockS3ClientSuccess);
  const p2 = reconcileSingleRequest(runC, reqC1, mockS3ClientSuccess);

  assert(p1 === p2, 'C.1a: Concurrent reconciliation calls return exact same Promise reference');
  assert(reqC1.reconcilingPromise === p1, 'C.1b: Promise published synchronously to request');
  assert(runC.pendingCleanupPromises.has(p1), 'C.1c: Promise published synchronously to global pending set');

  const resC1 = await p1;
  assert(resC1.success === true && resC1.status === 'consumed_success', 'C.1d: Reconcile resolved with consumed_success');
  assert(reqC1.reconcilingPromise === null, 'C.1e: Request reconcilingPromise cleared after settling');
  assert(!runC.pendingCleanupPromises.has(p1), 'C.1f: Global tracking set cleared after settling');

  // C.2: Synchronous SDK throw handled without dropping promise or tracker
  const reqC2 = createStorageRequest({ id: 'req-c-2', s3Key: 'projects/1/file2.pdf' });
  transitionRequestState(runC, reqC2, 'in_flight');
  transitionRequestState(runC, reqC2, 'committed_known');

  const mockS3ClientThrow = {
    deleteObject: () => {
      throw new Error('S3_SYNC_EXPLOSION');
    },
  };

  await assertRejects(
    () => reconcileSingleRequest(runC, reqC2, mockS3ClientThrow),
    'S3_SYNC_EXPLOSION',
    'C.2a: Synchronous SDK throw cleanly rejected through deferred promise'
  );
  assert(reqC2.state === 'cleanup_failed', 'C.2b: Failed reconcile transitioned to cleanup_failed');
  assert(runC.hasUnresolvedStorageState === true, 'C.2c: Run flagged unresolved on error');
  assert(reqC2.reconcilingPromise === null, 'C.2d: Tracker cleared on sync error');

  // C.3: Ambiguous PUT reconciliation
  const reqC3 = createStorageRequest({ id: 'req-c-3', s3Key: 'projects/1/ambig.pdf' });
  transitionRequestState(runC, reqC3, 'in_flight');
  transitionRequestState(runC, reqC3, 'committed_ambiguous');

  const resC3 = await reconcileSingleRequest(runC, reqC3, mockS3ClientSuccess);
  assert(resC3.status === 'cleanup_failed', 'C.3a: Ambiguous PUT reconcile resolves with cleanup_failed');
  assert(reqC3.state === 'cleanup_failed', 'C.3b: Request state is cleanup_failed (not consumed_failure)');
  assert(resC3.isAmbiguous === true, 'C.3c: Response explicitly flagged ambiguous');

  // C.4: Reconcile error handling preserves authoritative state machine transitions (CODE-06)
  const reqC4 = createStorageRequest({ id: 'req-c-4', s3Key: 'projects/1/fail-state.pdf' });
  transitionRequestState(runC, reqC4, 'in_flight');
  transitionRequestState(runC, reqC4, 'committed_known');

  const mockS3FailingClient = {
    deleteObject: async () => {
      throw new Error('S3_RECONCILE_NETWORK_ERROR');
    },
  };

  await assertRejects(
    () => reconcileSingleRequest(runC, reqC4, mockS3FailingClient),
    'S3_RECONCILE_NETWORK_ERROR',
    'C.4a: S3 error rejected through deferred promise'
  );
  assert(reqC4.state === 'cleanup_failed', 'C.4b: Request transitioned authoritatively to cleanup_failed');
  assert(runC.hasUnresolvedStorageState === true, 'C.4c: Run flagged hasUnresolvedStorageState');

  // =========================================================================
  // CATEGORY D: Drain Engine & Generational Fencing
  // =========================================================================
  console.log('\n--- Category D: Drain Engine & Generational Fencing ---');

  const runD = createTestRun({ id: 'run-d-1', bucketName: 'test-bucket' });
  runD.state = 'active';

  // D.1: Synchronous entry wrapper & generation increment
  const reqD1 = createStorageRequest({ id: 'req-d-1' });
  transitionRequestState(runD, reqD1, 'in_flight');

  const drainP1 = endRunGraceful(runD, 200, mockS3ClientSuccess);
  assert(runD.drainGeneration === 1, 'D.1a: Generation synchronously incremented to 1');
  assert(runD.state === 'closing', 'D.1b: State synchronously set to closing');
  assert(reqD1.abortController.signal.aborted, 'D.1c: Active request abort signal fired');

  // Concurrent call returns exact same promise
  const drainP2 = endRunGraceful(runD, 200, mockS3ClientSuccess);
  assert(drainP1 === drainP2, 'D.1d: Concurrent call returns identical drain promise');

  // Resolve in-flight request
  transitionRequestState(runD, reqD1, 'aborted');

  const drainResult = await drainP1;
  assert(drainResult.state === 'revoked', 'D.1e: Clean run successfully transitioned to revoked');

  // D.2: Drain with unresolved storage item results in closed (NOT revoked)
  const runD2 = createTestRun({ id: 'run-d-2', bucketName: 'test-bucket' });
  runD2.state = 'active';
  const reqD2 = createStorageRequest({ id: 'req-d-2', s3Key: 'projects/2/fail.pdf' });
  transitionRequestState(runD2, reqD2, 'in_flight');
  transitionRequestState(runD2, reqD2, 'committed_ambiguous');

  const drainResult2 = await endRunGraceful(runD2, 500, mockS3ClientSuccess);
  assert(drainResult2.state === 'closed', 'D.2a: Unresolved storage run transitions to closed');
  assert(drainResult2.revoked === false, 'D.2b: Revocation explicitly denied for unresolved items');

  // D.3: Generational fencing prevents stale generation mutations
  const runD3 = createTestRun({ id: 'run-d-3', bucketName: 'test-bucket' });
  runD3.state = 'active';
  const reqD3 = createStorageRequest({ id: 'req-d-3' });
  transitionRequestState(runD3, reqD3, 'in_flight');

  // Start Gen 1 drain with short timeout
  const gen1Promise = endRunGraceful(runD3, 100, mockS3ClientSuccess);
  assert(runD3.drainGeneration === 1, 'D.3a: Gen 1 started');

  // Immediately force Gen 2 retry before Gen 1 finishes
  runD3.drainGeneration = 2; // Newer generation supersedes

  await assertRejects(
    () => gen1Promise,
    'E_DRAIN_SUPERSEDED',
    'D.3b: Stale Gen 1 drain promise settled and rejected with E_DRAIN_SUPERSEDED'
  );
  assert(runD3.drainGeneration === 2, 'D.3c: Gen 2 ownership strictly preserved against Gen 1 stale worker');

  // D.4: Deterministic Asynchronous Barrier for Superseded Drain Promise (CONC-02)
  const runD4 = createTestRun({ id: 'run-d-4', bucketName: 'test-bucket' });
  runD4.state = 'active';
  const reqD4 = createStorageRequest({ id: 'req-d-4', s3Key: 'projects/barrier/test.pdf' });
  transitionRequestState(runD4, reqD4, 'in_flight');
  transitionRequestState(runD4, reqD4, 'committed_known');

  let releaseGen1Barrier;
  let gen1EnteredBarrier;
  const gen1EnteredP = new Promise((resolve) => { gen1EnteredBarrier = resolve; });
  const barrierP = new Promise((resolve) => { releaseGen1Barrier = resolve; });

  const barrierS3Client = {
    deleteObject: async () => {
      gen1EnteredBarrier();
      await barrierP;
      return { $metadata: { httpStatusCode: 204 } };
    },
  };

  // Start Gen 1 drain with large timeout
  const gen1PromiseBarrier = endRunGraceful(runD4, 5000, barrierS3Client);
  assert(runD4.drainGeneration === 1, 'D.4a: Gen 1 started synchronously');

  // Await deterministic entry into barrier without sleep timers
  await gen1EnteredP;
  assert(reqD4.reconcilingPromise !== null, 'D.4b: Gen 1 deterministically blocked inside S3 deleteObject barrier');

  // Now supersede Gen 1 by advancing drain generation
  runD4.drainGeneration = 2; // Newer generation supersedes Gen 1

  // Release barrier so Gen 1 completes delete and hits the generational fence
  releaseGen1Barrier();

  // Verify Gen 1 settles by rejecting with E_DRAIN_SUPERSEDED rather than hanging
  await assertRejects(
    () => gen1PromiseBarrier,
    'E_DRAIN_SUPERSEDED',
    'D.4c: Blocked Gen 1 worker settled and rejected with E_DRAIN_SUPERSEDED'
  );
  assert(runD4.drainGeneration === 2, 'D.4d: Gen 2 retains ownership of run state');

  // D.5: Drain error handling uses authoritative state transition (CODE-06)
  const runD5 = createTestRun({ id: 'run-d-5', bucketName: 'test-bucket' });
  runD5.state = 'active';
  const reqD5 = createStorageRequest({ id: 'req-d-5', s3Key: 'projects/d5/item.pdf' });
  transitionRequestState(runD5, reqD5, 'in_flight');
  transitionRequestState(runD5, reqD5, 'committed_known');

  const explodingS3Client = {
    deleteObject: async () => {
      throw new Error('S3_EXPLOSION_IN_DRAIN');
    },
  };

  const drainResD5 = await endRunGraceful(runD5, 2000, explodingS3Client);
  assert(drainResD5.state === 'closed', 'D.5a: Drain error transitions authoritatively to closed');
  assert(runD5.state === 'closed', 'D.5b: Authoritative run state is closed');
  assert(drainResD5.revoked === false, 'D.5c: Run revocation explicitly denied on drain error');

  // =========================================================================
  // CATEGORY E: Two-Phase Bootstrap Controller
  // =========================================================================
  console.log('\n--- Category E: Two-Phase Bootstrap Controller ---');

  const testManifestDir = path.resolve(process.cwd(), '.test_manifests_unit_test');
  const testLockPath = path.resolve(process.cwd(), '.phase7b_unit_test.lock');

  const bootstrap = new BootstrapController({
    port: 5098,
    lockPath: testLockPath,
    manifestDir: testManifestDir,
  });

  try {
    // E.1: Start bootstrap
    const bootStatus = bootstrap.startBootstrap();
    assert(bootStatus.status === 'BOOTSTRAPPING', 'E.1a: Server in BOOTSTRAPPING state');

    // E.2: Single-flight /bootstrap-init
    const initRes1 = bootstrap.handleInit();
    const initRes2 = bootstrap.handleInit();
    assert(initRes1.activeTestRunId === initRes2.activeTestRunId, 'E.2: /bootstrap-init is idempotent and returns stable run ID');

    // E.3: Gating middleware returns 503 before verify
    const mw = bootstrap.middleware();
    let mwBlocked = false;
    const mockReq = { url: '/api/v1/projects', path: '/api/v1/projects' };
    const mockRes = {
      status: (code) => ({
        json: (data) => {
          if (code === 503 && data.code === 'E_SERVER_BOOTSTRAPPING') {
            mwBlocked = true;
          }
        },
      }),
    };
    mw(mockReq, mockRes, () => {});
    assert(mwBlocked === true, 'E.3: Normal API route blocked with 503 while bootstrapping');

    // E.4: Verify with wrong secret fails
    const secretHex = crypto.randomBytes(32).toString('hex');
    bootstrap.manifestManager.createManifest({
      testRunId: initRes1.activeTestRunId,
      expectedBucket: 'test-bucket',
      secretHex,
    });

    assertThrows(
      () =>
        bootstrap.handleVerify({
          expectedBucket: 'test-bucket',
          secretHex: crypto.randomBytes(32).toString('hex'), // wrong secret
        }),
      'E_MANIFEST_FORGERY',
      'E.4: Verification fails with wrong secret'
    );

    // E.5: Verify with correct secret succeeds and sets state to ACTIVE
    const verifyRes = bootstrap.handleVerify({
      expectedBucket: 'test-bucket',
      secretHex,
    });
    assert(verifyRes.status === 'ACTIVE', 'E.5a: Bootstrap verification succeeded, state ACTIVE');

    // E.6: Gating middleware permits requests when ACTIVE
    let mwPassed = false;
    mw(mockReq, mockRes, () => {
      mwPassed = true;
    });
    assert(mwPassed === true, 'E.6: Normal API route allowed through once ACTIVE');
  } finally {
    bootstrap.shutdown();
    if (fs.existsSync(testLockPath)) fs.unlinkSync(testLockPath);
    if (fs.existsSync(testManifestDir)) fs.rmSync(testManifestDir, { recursive: true, force: true });
  }

  // E.7: SEC-01 Express HTTP Route Hardening for /api/v1/test-server/bootstrap-verify
  console.log('\n--- Category E.7: SEC-01 Express HTTP Route Hardening ---');
  const prevRealS3Env = process.env.PHASE7B2A_REAL_S3_TEST;
  const prevAttestSecret = process.env.PHASE7B_ATTESTATION_SECRET;
  process.env.PHASE7B2A_REAL_S3_TEST = 'true';

  const ephemeralServer = http.createServer(app);
  await new Promise((resolve) => ephemeralServer.listen(0, '127.0.0.1', resolve));
  const ephemeralPort = ephemeralServer.address().port;
  const testBaseUrl = `http://127.0.0.1:${ephemeralPort}`;

  try {
    // Re-init bootstrap on serverBootstrapController for HTTP test
    serverBootstrapController.shutdown();
    serverBootstrapController.startBootstrap();
    const initRes = serverBootstrapController.handleInit();
    const runId = initRes.activeTestRunId;

    // E.7a: Client supplies secretHex in body -> 400 Bad Request
    const resWithSecretHex = await fetch(`${testBaseUrl}/api/v1/test-server/bootstrap-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedBucket: 'test-bucket',
        secretHex: '0123456789abcdef0123456789abcdef',
      }),
    });
    const bodyWithSecretHex = await resWithSecretHex.json();
    assert(resWithSecretHex.status === 400, 'E.7a: Client-supplied secretHex rejected with HTTP 400');
    assert(
      bodyWithSecretHex.message.includes('Client-supplied attestation secrets are strictly prohibited'),
      'E.7b: Rejection error message explicitly identifies prohibited client secret'
    );

    // E.7c: Client supplies secret in body -> 400 Bad Request
    const resWithSecret = await fetch(`${testBaseUrl}/api/v1/test-server/bootstrap-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedBucket: 'test-bucket',
        secret: '0123456789abcdef0123456789abcdef',
      }),
    });
    assert(resWithSecret.status === 400, 'E.7c: Client-supplied secret field rejected with HTTP 400');

    // E.7d: Server secret unconfigured in environment -> 500 Internal Server Error (fail closed)
    delete process.env.PHASE7B_ATTESTATION_SECRET;
    const resNoServerSecret = await fetch(`${testBaseUrl}/api/v1/test-server/bootstrap-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedBucket: 'test-bucket' }),
    });
    const bodyNoServerSecret = await resNoServerSecret.json();
    assert(resNoServerSecret.status === 500, 'E.7d: Unconfigured server secret fails closed with HTTP 500');
    assert(
      bodyNoServerSecret.message.includes('Server attestation secret is unconfigured'),
      'E.7e: Clear fail-closed message on missing server secret'
    );

    // E.7f: Attacker signs manifest with wrong secret -> 403 Forbidden
    const genuineServerSecret = crypto.randomBytes(32).toString('hex');
    process.env.PHASE7B_ATTESTATION_SECRET = genuineServerSecret;

    const attackerSecret = crypto.randomBytes(32).toString('hex');
    serverBootstrapController.manifestManager.createManifest({
      testRunId: runId,
      expectedBucket: 'test-bucket',
      secretHex: attackerSecret,
    });

    const resAttacker = await fetch(`${testBaseUrl}/api/v1/test-server/bootstrap-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedBucket: 'test-bucket' }),
    });
    assert(resAttacker.status === 403, 'E.7f: Attacker-signed manifest rejected with HTTP 403');

    // E.7g: Legitimate verification with server-configured secret -> 200 OK & no secret leakage
    serverBootstrapController.manifestManager.createManifest({
      testRunId: runId,
      expectedBucket: 'test-bucket',
      secretHex: genuineServerSecret,
    });

    const resValid = await fetch(`${testBaseUrl}/api/v1/test-server/bootstrap-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedBucket: 'test-bucket' }),
    });
    const bodyValid = await resValid.json();
    assert(resValid.status === 200, 'E.7g: Valid verification succeeds with HTTP 200');
    assert(bodyValid.data.status === 'ACTIVE', 'E.7h: Server transitioned to ACTIVE');
    assert(bodyValid.data.activeTestRunId === runId, 'E.7i: Active run ID returned');
    assert(
      !('secret' in bodyValid) &&
      !('secretHex' in bodyValid) &&
      !('hmac' in bodyValid) &&
      !('signature' in bodyValid) &&
      !('secret' in bodyValid.data) &&
      !('secretHex' in bodyValid.data),
      'E.7j: Response body contains zero attestation secrets or signatures'
    );
  } finally {
    await new Promise((resolve) => ephemeralServer.close(resolve));
    serverBootstrapController.shutdown();
    if (prevRealS3Env !== undefined) process.env.PHASE7B2A_REAL_S3_TEST = prevRealS3Env;
    else delete process.env.PHASE7B2A_REAL_S3_TEST;
    if (prevAttestSecret !== undefined) process.env.PHASE7B_ATTESTATION_SECRET = prevAttestSecret;
    else delete process.env.PHASE7B_ATTESTATION_SECRET;
  }

  // =========================================================================
  // CATEGORY F: Process Lockfile Manager
  // =========================================================================
  console.log('\n--- Category F: Process Lockfile Manager ---');

  const lockPathF = path.resolve(process.cwd(), '.phase7b_lock_test.lock');
  if (fs.existsSync(lockPathF)) fs.unlinkSync(lockPathF);

  const lock1 = new ProcessLockManager(lockPathF);
  const lock2 = new ProcessLockManager(lockPathF);

  try {
    // F.1: Acquire lock atomically
    const acq1 = lock1.acquire();
    assert(acq1 && acq1.ownerToken, 'F.1a: Lock acquired with ownerToken');
    assert(fs.existsSync(lockPathF), 'F.1b: Lockfile exists on disk');

    // F.2: Second acquire fails closed with E_LOCK_HELD
    assertThrows(
      () => lock2.acquire(),
      'E_LOCK_HELD',
      'F.2: Concurrent lock acquisition fails closed with E_LOCK_HELD'
    );

    // F.3: Foreign lock ownership mismatch protection
    const foreignLock = new ProcessLockManager(lockPathF);
    foreignLock.isHeld = true;
    foreignLock.ownerToken = 'foreign-fake-token-1234567890';
    foreignLock.pid = process.pid + 999;

    const foreignRel = foreignLock.release();
    assert(foreignRel.released === false && foreignRel.reason === 'OWNERSHIP_MISMATCH', 'F.3: Foreign lock release rejected (ownership mismatch)');
    assert(fs.existsSync(lockPathF), 'F.3b: Lockfile preserved after foreign release attempt');

    // F.4: Genuine owner releases cleanly
    const rel1 = lock1.release();
    assert(rel1.released === true, 'F.4a: Genuine owner releases lock successfully');
    assert(!fs.existsSync(lockPathF), 'F.4b: Lockfile deleted after genuine release');
  } finally {
    lock1.release();
    if (fs.existsSync(lockPathF)) fs.unlinkSync(lockPathF);
  }

  // =========================================================================
  // CATEGORY G: S3 Security Preflight Validator
  // =========================================================================
  console.log('\n--- Category G: S3 Security Preflight Validator ---');

  const validMetadata = {
    httpStatusCode: 200,
    requestId: 'req-123',
    attempts: 1,
    totalRetryDelay: 0,
  };

  const validLifecycleConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'ProjectsLifecycleRule1Day',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };

  // Helper mock S3 client
  function createMockS3ValidatorClient({
    lockError = null,
    lockResponse = null,
    versioningStatus = undefined,
    lifecycleConfig = validLifecycleConfig,
  } = {}) {
    return {
      getObjectLockConfiguration: async () => {
        if (lockError) throw lockError;
        return lockResponse || {};
      },
      getBucketVersioning: async () => ({ Status: versioningStatus }),
      getBucketLifecycleConfiguration: async () => lifecycleConfig,
    };
  }

  const standardExpectedLockNotFoundErr = new Error('Object Lock configuration does not exist');
  standardExpectedLockNotFoundErr.name = 'ObjectLockConfigurationNotFoundError';
  standardExpectedLockNotFoundErr.$metadata = { httpStatusCode: 404 };

  // G.0a: Reject null or non-object client
  await assertRejects(
    () => verifyS3BucketSecurityStrict(null, 'test-bucket'),
    'E_UNSUPPORTED_CLIENT',
    'G.0a: Null S3 client rejected'
  );

  // G.0b: Reject empty object client lacking .send and aggregated methods
  await assertRejects(
    () => verifyS3BucketSecurityStrict({}, 'test-bucket'),
    'E_UNSUPPORTED_CLIENT',
    'G.0b: Unsupported empty S3 client rejected with E_UNSUPPORTED_CLIENT'
  );

  // G.0c: Reject partial aggregated client (only getObjectLockConfiguration)
  const partialClientOnlyLock = {
    getObjectLockConfiguration: async () => {},
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(partialClientOnlyLock, 'test-bucket'),
    'E_UNSUPPORTED_CLIENT',
    'G.0c: Partial aggregated client (missing versioning and lifecycle) rejected'
  );

  // G.0d: Reject partial aggregated client (missing lifecycle)
  const partialClientMissingLifecycle = {
    getObjectLockConfiguration: async () => {},
    getBucketVersioning: async () => {},
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(partialClientMissingLifecycle, 'test-bucket'),
    'E_UNSUPPORTED_CLIENT',
    'G.0d: Partial aggregated client (missing lifecycle) rejected'
  );

  // G.0e: Reject partial aggregated client (missing getObjectLockConfiguration)
  const partialClientMissingLock = {
    getBucketVersioning: async () => {},
    getBucketLifecycleConfiguration: async () => {},
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(partialClientMissingLock, 'test-bucket'),
    'E_UNSUPPORTED_CLIENT',
    'G.0e: Partial aggregated client (missing lock) rejected'
  );

  // G.1: Clean valid bucket passes with aggregated mock client
  const validClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    versioningStatus: undefined, // unversioned
    lifecycleConfig: validLifecycleConfig,
  });

  const validRes = await verifyS3BucketSecurityStrict(validClient, 'ec-lab-isolated-test-bucket');
  assert(validRes.verified === true, 'G.1: Clean bucket configuration verified successfully');

  // G.cmd.1: Command-based client .send() returning undefined is rejected
  const commandClientUndefined = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) return undefined;
      return {};
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientUndefined, 'test-bucket'),
    'E_OBJECT_LOCK_ENABLED',
    'G.cmd.1: Command-based client rejecting undefined Object Lock response'
  );

  // G.cmd.2: Command-based client .send() returning null is rejected
  const commandClientNull = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) return null;
      return {};
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientNull, 'test-bucket'),
    'E_OBJECT_LOCK_ENABLED',
    'G.cmd.2: Command-based client rejecting null Object Lock response'
  );

  // G.cmd.3: Command-based client .send() returning empty object {} is rejected
  const commandClientEmpty = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) return {};
      return {};
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientEmpty, 'test-bucket'),
    'E_OBJECT_LOCK_ENABLED',
    'G.cmd.3: Command-based client rejecting empty object {} Object Lock response'
  );

  // G.cmd.4: Generic TypeError from .send() is rejected fail-closed
  const commandClientTypeError = {
    send: async () => {
      throw new TypeError('Simulated client connection failure');
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientTypeError, 'test-bucket'),
    'E_UNEXPECTED_OBJECT_LOCK_RESPONSE',
    'G.cmd.4: Generic TypeError from .send() rejected with E_UNEXPECTED_OBJECT_LOCK_RESPONSE'
  );

  // G.cmd.5a: ObjectLockConfigurationNotFoundError with wrong HTTP status (500) rejected
  const wrongStatus500Err = new Error('Object Lock configuration does not exist');
  wrongStatus500Err.name = 'ObjectLockConfigurationNotFoundError';
  wrongStatus500Err.$metadata = { httpStatusCode: 500 };
  const commandClientWrongStatus500 = {
    send: async () => { throw wrongStatus500Err; },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientWrongStatus500, 'test-bucket'),
    'E_UNEXPECTED_OBJECT_LOCK_RESPONSE',
    'G.cmd.5a: ObjectLockConfigurationNotFoundError with HTTP 500 rejected'
  );

  // G.cmd.5b: ObjectLockConfigurationNotFoundError with wrong HTTP status (400) rejected
  const wrongStatus400Err = new Error('Object Lock configuration does not exist');
  wrongStatus400Err.name = 'ObjectLockConfigurationNotFoundError';
  wrongStatus400Err.$metadata = { httpStatusCode: 400 };
  const commandClientWrongStatus400 = {
    send: async () => { throw wrongStatus400Err; },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandClientWrongStatus400, 'test-bucket'),
    'E_UNEXPECTED_OBJECT_LOCK_RESPONSE',
    'G.cmd.5b: ObjectLockConfigurationNotFoundError with HTTP 400 rejected'
  );

  // G.cmd.6: Command-based client with exact absence accepted and passes
  const commandClientExactAbsence = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) throw standardExpectedLockNotFoundErr;
      if (cmd instanceof GetBucketVersioningCommand) return { Status: undefined };
      if (cmd instanceof GetBucketLifecycleConfigurationCommand) return validLifecycleConfig;
      throw new Error(`Unexpected command: ${cmd.constructor.name}`);
    },
  };
  const commandAbsenceRes = await verifyS3BucketSecurityStrict(commandClientExactAbsence, 'test-bucket');
  assert(commandAbsenceRes.verified === true, 'G.cmd.6: Command-based client with exact absence verified successfully');

  // G.cmd.7: Exact command dispatch order: Object Lock -> Versioning -> Lifecycle
  const dispatchOrder = [];
  const orderTrackingClient = {
    send: async (cmd) => {
      dispatchOrder.push(cmd.constructor.name);
      if (cmd instanceof GetObjectLockConfigurationCommand) throw standardExpectedLockNotFoundErr;
      if (cmd instanceof GetBucketVersioningCommand) return { Status: undefined };
      if (cmd instanceof GetBucketLifecycleConfigurationCommand) return validLifecycleConfig;
      throw new Error(`Unexpected command: ${cmd.constructor.name}`);
    },
  };
  const orderRes = await verifyS3BucketSecurityStrict(orderTrackingClient, 'test-bucket');
  assert(orderRes.verified === true, 'G.cmd.7a: Order tracking client verified successfully');
  assert(
    dispatchOrder.length === 3 &&
    dispatchOrder[0] === 'GetObjectLockConfigurationCommand' &&
    dispatchOrder[1] === 'GetBucketVersioningCommand' &&
    dispatchOrder[2] === 'GetBucketLifecycleConfigurationCommand',
    'G.cmd.7b: Exact command dispatch order confirmed: Object Lock -> Versioning -> Lifecycle'
  );

  // G.cmd.8: Command-based client versioning command strict validation
  const commandVersioningEnabledClient = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) throw standardExpectedLockNotFoundErr;
      if (cmd instanceof GetBucketVersioningCommand) return { Status: 'Enabled' };
      return validLifecycleConfig;
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandVersioningEnabledClient, 'test-bucket'),
    'E_VERSIONING_NOT_UNVERSIONED',
    'G.cmd.8: Command-based client rejects enabled versioning'
  );

  // G.cmd.9: Command-based client lifecycle command strict validation
  const commandLifecycleWrongDaysClient = {
    send: async (cmd) => {
      if (cmd instanceof GetObjectLockConfigurationCommand) throw standardExpectedLockNotFoundErr;
      if (cmd instanceof GetBucketVersioningCommand) return { Status: undefined };
      if (cmd instanceof GetBucketLifecycleConfigurationCommand) {
        return {
          Rules: [
            {
              ID: 'ProjectsLifecycleRule5Day',
              Status: 'Enabled',
              Filter: { Prefix: 'projects/' },
              Expiration: { Days: 5 },
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
            },
          ],
        };
      }
    },
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(commandLifecycleWrongDaysClient, 'test-bucket'),
    'E_INVALID_EXPIRATION_DAYS',
    'G.cmd.9: Command-based client rejects invalid lifecycle expiration days'
  );

  // G.2: Reject production bucket
  await assertRejects(
    () => verifyS3BucketSecurityStrict(validClient, 'ec-lab-production-bucket'),
    'E_PRODUCTION_BUCKET_PROHIBITED',
    'G.2: Production bucket explicitly rejected'
  );

  // G.3: Reject enabled Object Lock (HTTP 200)
  const lockEnabledClient = createMockS3ValidatorClient({
    lockResponse: { ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled' } },
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(lockEnabledClient, 'test-bucket'),
    'E_OBJECT_LOCK_ENABLED',
    'G.3: Bucket with Object Lock enabled rejected'
  );

  // G.3b: Reject any HTTP 200 response for Object Lock (even with empty object)
  const lockEmpty200Client = createMockS3ValidatorClient({
    lockResponse: {},
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(lockEmpty200Client, 'test-bucket'),
    'E_OBJECT_LOCK_ENABLED',
    'G.3b: Bucket with empty HTTP 200 Object Lock response rejected'
  );

  // G.4: Reject unexpected Object Lock error (e.g. NoSuchBucket, generic 404)
  const generic404Err = new Error('Not found');
  generic404Err.name = 'NotFound';
  generic404Err.$metadata = { httpStatusCode: 404 };
  const generic404Client = createMockS3ValidatorClient({ lockError: generic404Err });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(generic404Client, 'test-bucket'),
    'E_UNEXPECTED_OBJECT_LOCK_RESPONSE',
    'G.4: Generic 404 (non ObjectLockConfigurationNotFoundError) rejected'
  );

  // G.4b: Reject Object Lock NoSuchBucket error (SEC-04)
  const noSuchBucketErr = new Error('The specified bucket does not exist');
  noSuchBucketErr.name = 'NoSuchBucket';
  noSuchBucketErr.$metadata = { httpStatusCode: 404 };
  const noSuchBucketClient = createMockS3ValidatorClient({ lockError: noSuchBucketErr });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(noSuchBucketClient, 'test-bucket'),
    'E_UNEXPECTED_OBJECT_LOCK_RESPONSE',
    'G.4b: NoSuchBucket 404 error strictly rejected for Object Lock'
  );

  // G.5: Reject enabled bucket versioning
  const versioningEnabledClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    versioningStatus: 'Enabled',
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(versioningEnabledClient, 'test-bucket'),
    'E_VERSIONING_NOT_UNVERSIONED',
    'G.5: Bucket with Versioning Enabled rejected'
  );

  // G.5b: Reject suspended bucket versioning (historical versions risk)
  const versioningSuspendedClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    versioningStatus: 'Suspended',
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(versioningSuspendedClient, 'test-bucket'),
    'E_VERSIONING_NOT_UNVERSIONED',
    'G.5b: Bucket with Versioning Suspended rejected'
  );

  // G.5c: Reject malformed versioning response (SEC-03)
  const malformedVersioningClient = {
    getObjectLockConfiguration: async () => { throw standardExpectedLockNotFoundErr; },
    getBucketVersioning: async () => null,
    getBucketLifecycleConfiguration: async () => validLifecycleConfig,
  };
  await assertRejects(
    () => verifyS3BucketSecurityStrict(malformedVersioningClient, 'test-bucket'),
    'E_MALFORMED_VERSIONING_RESPONSE',
    'G.5c: Null/malformed versioning response strictly rejected'
  );

  // G.5d: Reject versioning with Status: "Disabled" or "" (SEC-03)
  const disabledVersioningClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    versioningStatus: 'Disabled',
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(disabledVersioningClient, 'test-bucket'),
    'E_VERSIONING_NOT_UNVERSIONED',
    'G.5d: Bucket with Versioning Status "Disabled" strictly rejected'
  );

  // G.6: Reject whole-bucket prefix ('', '/')
  const wholeBucketConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'WholeBucketRule',
        Status: 'Enabled',
        Filter: { Prefix: '' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const wholeBucketClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: wholeBucketConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(wholeBucketClient, 'test-bucket'),
    'E_WHOLE_BUCKET_RULE',
    'G.6: Whole bucket empty prefix ("") rejected'
  );

  // G.7: Reject parent/overlapping prefix ('proj', 'projects')
  const overlappingConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'OverlappingRule',
        Status: 'Enabled',
        Filter: { Prefix: 'proj' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const overlappingClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: overlappingConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(overlappingClient, 'test-bucket'),
    'E_ILLEGAL_PREFIX_SCOPE',
    'G.7: Overlapping parent prefix ("proj") rejected'
  );

  // G.8: Reject expiration != 1 day
  const wrongDaysConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'WrongDaysRule',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 30 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const wrongDaysClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: wrongDaysConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(wrongDaysClient, 'test-bucket'),
    'E_INVALID_EXPIRATION_DAYS',
    'G.8: Expiration Days != 1 rejected'
  );

  // G.9: Reject sparse rules array
  const sparseRules = [];
  sparseRules[0] = validLifecycleConfig.Rules[0];
  sparseRules[2] = { ...validLifecycleConfig.Rules[0], ID: 'SparseRule' }; // hole at index 1
  const sparseConfig = { $metadata: validMetadata, Rules: sparseRules };
  const sparseClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: sparseConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(sparseClient, 'test-bucket'),
    'E_SPARSE_ARRAY',
    'G.9: Sparse Rules array rejected'
  );

  // G.10: Reject duplicate companion actions (e.g. two expiration rules)
  const duplicateExpirationConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'Rule1',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
      },
      {
        ID: 'Rule2',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const duplicateClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: duplicateExpirationConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(duplicateClient, 'test-bucket'),
    'E_DUPLICATE_LIFECYCLE_ACTION',
    'G.10: Companion rules with duplicate Expiration actions rejected'
  );

  // G.10b: Companion rules with duplicate AbortMultipart actions rejected (SEC-05)
  const duplicateAbortConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'RuleA',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
      {
        ID: 'RuleB',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const duplicateAbortClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: duplicateAbortConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(duplicateAbortClient, 'test-bucket'),
    'E_DUPLICATE_LIFECYCLE_ACTION',
    'G.10b: Companion rules with duplicate AbortMultipart actions rejected'
  );

  // G.10c: Missing Expiration action rejected (SEC-05)
  const missingExpirationConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'OnlyAbortRule',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const missingExpClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: missingExpirationConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(missingExpClient, 'test-bucket'),
    'E_INCOMPLETE_LIFECYCLE',
    'G.10c: Lifecycle policy missing Expiration action rejected'
  );

  // G.10d: Missing AbortMultipart action rejected (SEC-05)
  const missingAbortConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'OnlyExpRule',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
      },
    ],
  };
  const missingAbortClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: missingAbortConfig,
  });
  await assertRejects(
    () => verifyS3BucketSecurityStrict(missingAbortClient, 'test-bucket'),
    'E_INCOMPLETE_LIFECYCLE',
    'G.10d: Lifecycle policy missing AbortMultipart action rejected'
  );

  // G.10e: Valid 2-rule companion configuration accepted (SEC-05)
  const validCompanionConfig = {
    $metadata: validMetadata,
    Rules: [
      {
        ID: 'CompanionExpRule',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        Expiration: { Days: 1 },
      },
      {
        ID: 'CompanionAbortRule',
        Status: 'Enabled',
        Filter: { Prefix: 'projects/' },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      },
    ],
  };
  const validCompanionClient = createMockS3ValidatorClient({
    lockError: standardExpectedLockNotFoundErr,
    lifecycleConfig: validCompanionConfig,
  });
  const validCompanionRes = await verifyS3BucketSecurityStrict(validCompanionClient, 'test-bucket');
  assert(validCompanionRes.verified === true && validCompanionRes.rulesCount === 2, 'G.10e: Valid 2-rule companion configuration verified successfully');

  // =========================================================================
  // CATEGORY H: MongoDB Isolation Guard
  // =========================================================================
  console.log('\n--- Category H: MongoDB Isolation Guard ---');

  // H.1: Accept strictly standalone local URI
  let h1Threw = false;
  try {
    validateTestMongoUri('mongodb://127.0.0.1:27017/ec-lab-test');
  } catch (err) {
    h1Threw = true;
  }
  assert(!h1Threw, 'H.1: Standalone local URI (127.0.0.1:27017/ec-lab-test) accepted');

  // H.2: Reject Atlas SRV URI
  assertThrows(
    () => validateTestMongoUri('mongodb+srv://admin:pass@cluster0.mongodb.net/ec-lab-test'),
    '[ISOLATION VIOLATION] Remote MongoDB Atlas SRV URI is prohibited',
    'H.2: MongoDB Atlas SRV URI strictly rejected'
  );

  // H.3: Reject non-local host
  assertThrows(
    () => validateTestMongoUri('mongodb://192.168.1.100:27017/ec-lab-test'),
    '[ISOLATION VIOLATION] Non-local MongoDB host prohibited',
    'H.3: Remote IP MongoDB host strictly rejected'
  );

  // H.4: Reject production database name
  assertThrows(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017/ec-lab'),
    'Prohibited production/system database name',
    'H.4: Production database name "ec-lab" strictly rejected'
  );

  assertThrows(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017/production'),
    'Prohibited production/system database name',
    'H.4b: Production database name "production" strictly rejected'
  );

  // =========================================================================
  // SUMMARY
  // =========================================================================
  console.log('\n============================================================');
  console.log(`Phase 7B.2A Master Offline Verification Summary:`);
  console.log(`Total Assertions: ${totalTests}`);
  console.log(`Passed: ${passedTests}`);
  console.log(`Failed: ${failures.length}`);
  console.log('============================================================\n');

  if (failures.length > 0) {
    console.error('Failures encountered:', failures);
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Fatal Test Runner Exception:', err);
  process.exit(1);
});

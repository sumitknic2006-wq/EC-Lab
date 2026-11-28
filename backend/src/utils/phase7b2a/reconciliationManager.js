import crypto from 'crypto';
import { createTransitionEvidence } from './evidenceAuthority.js';
import { transitionRequestState } from './stateMachine.js';

/**
 * Phase 7B.2A: Single-Flight Reconciliation Manager
 *
 * Requirements:
 * - Synchronously creates deferred Promise.
 * - Publishes exact same Promise to req.reconcilingPromise and run.pendingCleanupPromises before starting async work.
 * - Returns a stable local Promise reference.
 * - Idempotently returns existing in-flight Promise if called concurrently.
 * - Handles synchronous SDK throws and asynchronous rejections.
 * - Distinguishes between Known and Ambiguous PUT operations.
 * - Ambiguous PUTs permanently resolve to "cleanup_failed" and can NEVER become "consumed_failure".
 * - Guaranteed synchronous cleanup in finally block.
 */

export function reconcileSingleRequest(run, req, s3Client, options = {}) {
  // Guard: Run state check
  if (run.state !== 'active' && run.state !== 'closing') {
    throw new Error(`E_ILLEGAL_RUN_STATE: Cannot reconcile request when run is in state "${run.state}"`);
  }

  // Idempotency: Return existing in-flight reconciliation promise
  if (req.reconcilingPromise) {
    return req.reconcilingPromise;
  }

  // Check valid source states
  const validSourceStates = ['committed_known', 'aborted', 'committed_ambiguous'];
  if (!validSourceStates.includes(req.state)) {
    throw new Error(`E_ILLEGAL_REQUEST_STATE: Cannot reconcile request "${req.id}" from state "${req.state}"`);
  }

  const sourceState = req.state;
  const isAmbiguous = (sourceState === 'committed_ambiguous' || Boolean(req.isAmbiguous));
  const operationId = crypto.randomUUID();

  // Synchronously transition request to 'reconciling'
  transitionRequestState(run, req, 'reconciling');

  // Synchronously create deferred Promise
  let resolvePromise, rejectPromise;
  const localPromise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  // Synchronously publish promise to request and global run tracking set
  req.reconcilingPromise = localPromise;
  run.pendingCleanupPromises.add(localPromise);

  // Asynchronous Execution
  (async () => {
    try {
      if (isAmbiguous) {
        // AMBIGUOUS PUT CASE:
        // Remote delete attempt is best-effort.
        // Even if DeleteObject succeeds (204), delayed remote commit cannot be disproven.
        if (s3Client && req.s3Key) {
          try {
            await s3Client.deleteObject({ Bucket: run.bucketName, Key: req.s3Key });
          } catch (_delErr) {
            // Best effort delete error ignored; state is permanently cleanup_failed
          }
        }

        const evidence = createTransitionEvidence({
          testRunId: run.id,
          requestId: req.id,
          operationId,
          expectedSourceState: 'reconciling',
          operationType: 'AMBIGUOUS_PUT_CLEANUP_FAILED',
          verifiedOutcome: 'PERMANENTLY_UNRESOLVED',
          metadata: { s3Key: req.s3Key || null },
        });

        // Strict: transition to 'cleanup_failed'
        transitionRequestState(run, req, 'cleanup_failed', evidence);
        run.hasUnresolvedStorageState = true;

        resolvePromise({
          success: false,
          status: 'cleanup_failed',
          isAmbiguous: true,
          message: 'Ambiguous PUT permanently tracked as unresolved. 1-day lifecycle rule is backstop.',
        });
      } else {
        // KNOWN COMMIT / ABORTED CLEANUP CASE:
        if (s3Client) {
          if (req.s3Key) {
            await s3Client.deleteObject({ Bucket: run.bucketName, Key: req.s3Key });
          }
          if (req.uploadId) {
            await s3Client.abortMultipartUpload({
              Bucket: run.bucketName,
              Key: req.s3Key,
              UploadId: req.uploadId,
            });
          }
        }

        const targetState = (sourceState === 'aborted') ? 'consumed_failure' : 'consumed_success';
        const evidence = createTransitionEvidence({
          testRunId: run.id,
          requestId: req.id,
          operationId,
          expectedSourceState: 'reconciling',
          operationType: 'STANDARD_STORAGE_CLEANUP',
          verifiedOutcome: 'S3_RESOURCE_DELETED',
          metadata: { s3Key: req.s3Key || null },
        });

        transitionRequestState(run, req, targetState, evidence);

        resolvePromise({
          success: true,
          status: targetState,
          deletedKey: req.s3Key,
        });
      }
    } catch (err) {
      // Reconcile failed: create failure evidence and mark cleanup_failed
      try {
        const failEvidence = createTransitionEvidence({
          testRunId: run.id,
          requestId: req.id,
          operationId,
          expectedSourceState: 'reconciling',
          operationType: 'STORAGE_CLEANUP_ERROR',
          verifiedOutcome: 'CLEANUP_ATTEMPT_FAILED',
          metadata: { s3Key: req.s3Key || null, error: err.message },
        });
        transitionRequestState(run, req, 'cleanup_failed', failEvidence);
      } catch (transErr) {
        // Authoritative invariant preserved: never overwrite with direct state mutation
        console.error('[STATE TRANSITION FAILURE DURING RECONCILE ERROR]', transErr.message);
      }
      run.hasUnresolvedStorageState = true;
      rejectPromise(err);
    } finally {
      // Guaranteed Synchronous Tracker Cleanup
      req.reconcilingPromise = null;
      run.pendingCleanupPromises.delete(localPromise);
    }
  })();

  return localPromise;
}

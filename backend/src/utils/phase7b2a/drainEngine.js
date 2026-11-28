import { transitionRunState } from './stateMachine.js';
import { reconcileSingleRequest } from './reconciliationManager.js';

/**
 * Phase 7B.2A: Generation-Fenced Drain & Graceful Teardown Engine
 *
 * Requirements:
 * - Synchronous public entry wrapper (NOT async).
 * - Immediate generation increment (run.drainGeneration += 1) before async scheduling.
 * - Idempotent re-entrancy: returns existing published run.drainPromise if closing.
 * - 5000ms deadline / timeout applies to entire drain workflow.
 * - Rejects any new storage operations once closing starts.
 * - Cancels all active in-flight requests via their AbortController.
 * - Waits for inFlightCount === 0 with generational checks.
 * - Single-flight reconciliation adoption of all unconsumed storage requests.
 * - Stale generations cannot mutate run state, clear newer promises, or revoke runs.
 * - Never falsely revokes a run if ambiguous/unresolved items exist.
 */

export function endRunGraceful(run, timeoutMs = 5000, s3Client = null) {
  // If run is already in an active closing drain attempt, return existing published drainPromise
  if (run.state === 'closing' && run.drainPromise) {
    return run.drainPromise;
  }

  // If run is already terminal, return immediate resolved status
  if (run.state === 'closed' || run.state === 'revoked') {
    return Promise.resolve({
      runId: run.id,
      state: run.state,
      alreadyTerminal: true,
      revoked: run.state === 'revoked',
    });
  }

  // 1. Synchronously increment drain generation
  run.drainGeneration += 1;
  const currentGen = run.drainGeneration;

  // 2. Synchronously transition state to 'closing'
  transitionRunState(run, 'closing');

  // 3. Synchronously signal all active requests to abort immediately (zero-tick cancellation)
  for (const req of run.activeRequests.values()) {
    if (req.abortController && !req.abortController.signal.aborted) {
      req.abortController.abort(new Error('E_RUN_CLOSING: Teardown initiated'));
    }
  }

  // 4. Synchronously create abort controller & timeout
  const drainAbortController = new AbortController();
  const deadline = Date.now() + timeoutMs;

  let resolveDrain, rejectDrain;
  const localDrainPromise = new Promise((resolve, reject) => {
    resolveDrain = resolve;
    rejectDrain = reject;
  });

  // Synchronously publish drainPromise
  run.drainPromise = localDrainPromise;

  // Setup hard timeout
  const timer = setTimeout(() => {
    drainAbortController.abort(new Error(`E_DRAIN_TIMEOUT: Drain workflow exceeded ${timeoutMs}ms deadline`));
  }, timeoutMs);

  // 5. Asynchronous Core Execution scheduled in Microtask queue
  queueMicrotask(async () => {
    try {
      // Step B: Wait for in-flight requests to complete/abort
      while (run.inFlightCount > 0) {
        if (drainAbortController.signal.aborted) {
          throw new Error('E_DRAIN_TIMEOUT: In-flight requests did not drain within deadline');
        }
        await new Promise((r) => setTimeout(r, 10));

        // Generational Fence Check: If newer generation took over, abandon silently and settle stale promise
        if (run.drainGeneration !== currentGen) {
          clearTimeout(timer);
          rejectDrain(new Error('E_DRAIN_SUPERSEDED: Drain attempt superseded by newer generation'));
          return;
        }
      }

      // Step C: Single-Flight Reconciliation of all unconsumed storage requests
      const cleanupPromises = [];
      for (const req of run.activeRequests.values()) {
        if (['committed_known', 'aborted', 'committed_ambiguous'].includes(req.state)) {
          cleanupPromises.push(reconcileSingleRequest(run, req, s3Client));
        } else if (req.reconcilingPromise) {
          cleanupPromises.push(req.reconcilingPromise);
        }
      }

      await Promise.allSettled(cleanupPromises);

      // Generational Fence Check
      if (run.drainGeneration !== currentGen) {
        clearTimeout(timer);
        rejectDrain(new Error('E_DRAIN_SUPERSEDED: Drain attempt superseded by newer generation'));
        return;
      }

      // Step D: Verify Zero Active Reconciliations
      if (run.pendingCleanupPromises.size > 0) {
        await Promise.allSettled(Array.from(run.pendingCleanupPromises));
      }

      // Generational Fence Check
      if (run.drainGeneration !== currentGen) {
        clearTimeout(timer);
        rejectDrain(new Error('E_DRAIN_SUPERSEDED: Drain attempt superseded by newer generation'));
        return;
      }

      clearTimeout(timer);

      // Final Terminal State Resolution
      if (run.hasUnresolvedStorageState || run.hasAmbiguousOperations) {
        transitionRunState(run, 'closed');
        resolveDrain({
          runId: run.id,
          state: 'closed',
          revoked: false,
          reason: 'Closed with unresolved remote storage entities (1-day lifecycle protected)',
        });
      } else {
        transitionRunState(run, 'revoked');
        resolveDrain({
          runId: run.id,
          state: 'revoked',
          revoked: true,
          reason: 'All storage cleanly reconciled and attested',
        });
      }
    } catch (err) {
      clearTimeout(timer);
      if (run.drainGeneration === currentGen) {
        if (run.state !== 'closed' && run.state !== 'revoked') {
          transitionRunState(run, 'closed');
        }
        rejectDrain(err);
      } else {
        rejectDrain(new Error('E_DRAIN_SUPERSEDED: Drain attempt superseded by newer generation'));
      }
    } finally {
      if (run.drainGeneration === currentGen) {
        run.drainPromise = null;
      }
    }
  });

  return localDrainPromise;
}

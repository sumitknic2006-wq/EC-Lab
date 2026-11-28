import crypto from 'crypto';
import { consumeAndValidateEvidence } from './evidenceAuthority.js';

/**
 * Phase 7B.2A: State Machine & In-Flight Counter Engine
 *
 * Implements a single authoritative transition mechanism for Storage Requests and Test Runs.
 * - Direct state mutations outside this engine are strictly forbidden.
 * - Enforces atomic state transitions alongside synchronous in-flight counter adjustments.
 * - Invariant: inFlightCount >= 0 at all times. Any underflow triggers a controlled fatal panic.
 * - Terminal states cannot be transitioned away from.
 * - Ambiguous PUT outcomes are tracked permanently and can never become clean terminal outcomes.
 */

// Legal Storage Request State Transitions
const LEGAL_REQUEST_TRANSITIONS = new Map([
  ['idle', new Set(['in_flight'])],
  ['in_flight', new Set(['committed_known', 'committed_ambiguous', 'aborted'])],
  ['committed_known', new Set(['reconciling'])],
  ['committed_ambiguous', new Set(['reconciling'])],
  ['aborted', new Set(['reconciling'])],
  ['reconciling', new Set(['consumed_success', 'consumed_failure', 'cleanup_failed'])],
  ['consumed_success', new Set()], // Terminal
  ['consumed_failure', new Set()], // Terminal
  ['cleanup_failed', new Set()],   // Terminal (unresolved)
]);

// Legal Test Run State Transitions
const LEGAL_RUN_TRANSITIONS = new Map([
  ['uninitialized', new Set(['bootstrapping'])],
  ['bootstrapping', new Set(['active', 'closed'])],
  ['active', new Set(['closing'])],
  ['closing', new Set(['closed', 'revoked'])],
  ['closed', new Set()],  // Terminal
  ['revoked', new Set()], // Terminal
]);

/**
 * Controlled fatal panic function for invariant violations.
 */
export function fatalPanic(invariantMessage) {
  const errMsg = `[CRITICAL INVARIANT VIOLATION FATAL PANIC] ${invariantMessage}`;
  console.error(errMsg);
  if (process.env.NODE_ENV === 'test') {
    // In test environment, throw error so unit tests can assert panic
    const panicErr = new Error(errMsg);
    panicErr.isFatalPanic = true;
    throw panicErr;
  } else {
    process.exit(1);
  }
}

/**
 * Storage Request Factory
 */
export function createStorageRequest({ id, s3Key = null, uploadId = null }) {
  const reqId = id || crypto.randomUUID();
  return {
    id: reqId,
    state: 'idle',
    s3Key,
    uploadId,
    reconcilingPromise: null,
    abortController: new AbortController(),
    finalEvidence: null,
    createdAt: Date.now(),
    stateUpdatedAt: Date.now(),
  };
}

/**
 * Test Run Context Factory
 */
export function createTestRun({ id, bucketName }) {
  const runId = id || crypto.randomUUID();
  return {
    id: runId,
    bucketName: bucketName || '',
    state: 'bootstrapping',
    inFlightCount: 0,
    drainGeneration: 0,
    drainPromise: null,
    activeRequests: new Map(),
    pendingCleanupPromises: new Set(),
    hasUnresolvedStorageState: false,
    hasAmbiguousOperations: false,
    createdAt: Date.now(),
    closedAt: null,
  };
}

/**
 * Authoritative Storage Request State Transition
 */
export function transitionRequestState(run, req, targetState, evidenceToken = null) {
  const sourceState = req.state;

  if (sourceState === targetState) {
    throw new Error(`E_DOUBLE_TRANSITION: Request "${req.id}" is already in state "${targetState}"`);
  }

  const allowedTargets = LEGAL_REQUEST_TRANSITIONS.get(sourceState);
  if (!allowedTargets || !allowedTargets.has(targetState)) {
    throw new Error(`E_ILLEGAL_TRANSITION: Request "${req.id}" cannot transition from "${sourceState}" to "${targetState}"`);
  }

  // Evidence Requirement for terminal states transitioning from reconciling
  if (sourceState === 'reconciling') {
    if (!evidenceToken) {
      throw new Error(`E_MISSING_EVIDENCE: Transition from "reconciling" to "${targetState}" requires valid TransitionEvidenceToken`);
    }

    // Ambiguous PUT safety invariant: CANNOT transition to consumed_failure or consumed_success
    if (targetState === 'consumed_failure' && req.isAmbiguous) {
      throw new Error('E_AMBIGUOUS_SAFETY_VIOLATION: Ambiguous PUT can NEVER transition to "consumed_failure"');
    }
    if (targetState === 'consumed_success' && req.isAmbiguous) {
      throw new Error('E_AMBIGUOUS_SAFETY_VIOLATION: Ambiguous PUT can NEVER transition to "consumed_success"');
    }

    // Validate and consume evidence
    consumeAndValidateEvidence(evidenceToken, run.id, req.id, sourceState);
    req.finalEvidence = evidenceToken;
  }

  // In-Flight Counter Adjustments
  if (sourceState === 'idle' && targetState === 'in_flight') {
    run.inFlightCount += 1;
    run.activeRequests.set(req.id, req);
  } else if (sourceState === 'in_flight' && (targetState === 'committed_known' || targetState === 'committed_ambiguous' || targetState === 'aborted')) {
    run.inFlightCount -= 1;
    if (run.inFlightCount < 0) {
      fatalPanic(`inFlightCount dropped below zero (${run.inFlightCount}) after transition of request "${req.id}" to "${targetState}"`);
    }
    if (targetState === 'committed_ambiguous') {
      req.isAmbiguous = true;
      run.hasAmbiguousOperations = true;
      run.hasUnresolvedStorageState = true;
    }
  }

  if (targetState === 'cleanup_failed') {
    run.hasUnresolvedStorageState = true;
  }

  req.state = targetState;
  req.stateUpdatedAt = Date.now();
  return req;
}

/**
 * Authoritative Test Run State Transition
 */
export function transitionRunState(run, targetState) {
  const sourceState = run.state;

  if (sourceState === targetState) {
    throw new Error(`E_DOUBLE_RUN_TRANSITION: Run "${run.id}" is already in state "${targetState}"`);
  }

  const allowedTargets = LEGAL_RUN_TRANSITIONS.get(sourceState);
  if (!allowedTargets || !allowedTargets.has(targetState)) {
    throw new Error(`E_ILLEGAL_RUN_TRANSITION: Run "${run.id}" cannot transition from "${sourceState}" to "${targetState}"`);
  }

  // Revocation Inviolability: Must have ZERO in-flight requests and ZERO unresolved storage items
  if (targetState === 'revoked') {
    if (run.inFlightCount !== 0) {
      throw new Error(`E_REVOCATION_INVIOLABILITY: Cannot revoke run "${run.id}" with inFlightCount = ${run.inFlightCount} (must be 0)`);
    }
    if (run.hasUnresolvedStorageState || run.hasAmbiguousOperations) {
      throw new Error(`E_REVOCATION_INVIOLABILITY: Cannot revoke run "${run.id}" with unresolved or ambiguous storage state`);
    }
    for (const req of run.activeRequests.values()) {
      if (req.state === 'cleanup_failed' || req.state === 'committed_ambiguous' || req.isAmbiguous) {
        throw new Error(`E_REVOCATION_INVIOLABILITY: Request "${req.id}" is in unresolved state "${req.state}"`);
      }
    }
  }

  run.state = targetState;
  if (targetState === 'closed' || targetState === 'revoked') {
    run.closedAt = Date.now();
  }
  return run;
}

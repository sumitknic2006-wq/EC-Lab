import crypto from 'crypto';

/**
 * Phase 7B.2A: TransitionEvidence Authority
 *
 * Implements an unforgeable, module-private evidence store.
 * - Public token is a frozen empty object with no constructible prototype.
 * - Internal state and consumption tracking are sealed inside a module-private WeakMap.
 * - Enforces single-use consumption and validates all bindings.
 * - Deeply validates that metadata values are strictly primitives.
 */

// Module-private WeakMap store (completely unreachable outside this module)
const evidenceInternalStore = new WeakMap();

const PRIVATE_SEAL = Symbol('EC_LAB_EVIDENCE_PRIVATE_SEAL');

/**
 * Public Token Class: Unconstructible by external callers.
 */
export class TransitionEvidenceToken {
  constructor(seal) {
    if (seal !== PRIVATE_SEAL) {
      throw new Error('E_FORGERY_DETECTED: TransitionEvidenceToken cannot be constructed directly');
    }
    Object.freeze(this);
  }
}

/**
 * Validates that a value is strictly an allowed primitive (string, finite number, boolean, null).
 * Rejects objects, arrays, functions, undefined, symbols, NaN, and Infinity.
 */
function assertPrimitiveOnly(val, keyName) {
  if (val === null) return;
  const type = typeof val;
  if (type === 'string' || type === 'boolean') return;
  if (type === 'number') {
    if (!Number.isFinite(val) || Number.isNaN(val)) {
      throw new Error(`E_INVALID_PAYLOAD: Key "${keyName}" must be a finite number`);
    }
    return;
  }
  throw new Error(`E_INVALID_PAYLOAD: Key "${keyName}" must be a primitive (string, number, boolean, null). Received: ${type}`);
}

/**
 * Trusted Factory: Creates an authentic TransitionEvidenceToken.
 */
export function createTransitionEvidence({
  testRunId,
  requestId,
  operationId,
  expectedSourceState,
  operationType,
  verifiedOutcome,
  metadata = {},
}) {
  if (typeof testRunId !== 'string' || testRunId.trim().length === 0) {
    throw new Error('E_INVALID_RUN_ID: testRunId must be a non-empty string');
  }
  if (typeof requestId !== 'string' || requestId.trim().length === 0) {
    throw new Error('E_INVALID_REQUEST_ID: requestId must be a non-empty string');
  }
  if (typeof operationId !== 'string' || operationId.trim().length === 0) {
    throw new Error('E_INVALID_OP_ID: operationId must be a non-empty string');
  }
  if (typeof expectedSourceState !== 'string' || expectedSourceState.trim().length === 0) {
    throw new Error('E_INVALID_SRC_STATE: expectedSourceState must be a non-empty string');
  }
  if (typeof operationType !== 'string' || operationType.trim().length === 0) {
    throw new Error('E_INVALID_OP_TYPE: operationType must be a non-empty string');
  }
  if (typeof verifiedOutcome !== 'string' || verifiedOutcome.trim().length === 0) {
    throw new Error('E_INVALID_OUTCOME: verifiedOutcome must be a non-empty string');
  }

  // Validate metadata object structure (must be ordinary plain object or null prototype)
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    (Object.getPrototypeOf(metadata) !== Object.prototype && Object.getPrototypeOf(metadata) !== null)
  ) {
    throw new Error('E_INVALID_METADATA: Metadata must be a plain object');
  }

  // Validate that metadata contains no symbols, accessors, or non-primitive values
  const cleanMetadata = Object.create(null);
  for (const key of Object.getOwnPropertyNames(metadata)) {
    const desc = Object.getOwnPropertyDescriptor(metadata, key);
    if (!desc || desc.get || desc.set) {
      throw new Error(`E_INVALID_METADATA: Key "${key}" must not be an accessor property`);
    }
    assertPrimitiveOnly(metadata[key], key);
    cleanMetadata[key] = metadata[key];
  }
  Object.freeze(cleanMetadata);

  const token = new TransitionEvidenceToken(PRIVATE_SEAL);

  const internalRecord = {
    testRunId,
    requestId,
    operationId,
    expectedSourceState,
    operationType,
    verifiedOutcome,
    metadata: cleanMetadata,
    createdAt: Date.now(),
    consumed: false,
    consumedAt: null,
  };

  evidenceInternalStore.set(token, internalRecord);
  return token;
}

/**
 * Trusted Consumer: Validates authenticity and atomically marks token as consumed.
 * Throws on forgery, replay, wrong run ID, wrong request ID, or wrong expected source state.
 */
export function consumeAndValidateEvidence(token, expectedRunId, expectedRequestId, expectedSourceState) {
  if (!token || typeof token !== 'object') {
    throw new Error('E_EVIDENCE_INVALID: Expected a TransitionEvidenceToken instance');
  }

  const record = evidenceInternalStore.get(token);
  if (!record) {
    throw new Error('E_EVIDENCE_FORGERY: Token was not created by trusted evidence factory');
  }

  if (record.consumed === true) {
    throw new Error(`E_EVIDENCE_ALREADY_CONSUMED: Token for request "${record.requestId}" was already consumed at ${record.consumedAt}`);
  }

  if (record.testRunId !== expectedRunId) {
    throw new Error(`E_EVIDENCE_RUN_MISMATCH: Bound to run "${record.testRunId}", got "${expectedRunId}"`);
  }

  if (record.requestId !== expectedRequestId) {
    throw new Error(`E_EVIDENCE_REQUEST_MISMATCH: Bound to request "${record.requestId}", got "${expectedRequestId}"`);
  }

  if (record.expectedSourceState !== expectedSourceState) {
    throw new Error(`E_EVIDENCE_STATE_MISMATCH: Expected source state "${expectedSourceState}", recorded "${record.expectedSourceState}"`);
  }

  // Atomic consumption inside module-private record
  record.consumed = true;
  record.consumedAt = Date.now();

  return {
    operationId: record.operationId,
    operationType: record.operationType,
    verifiedOutcome: record.verifiedOutcome,
    metadata: record.metadata,
    consumedAt: record.consumedAt,
  };
}

/**
 * Inspector for testing and verification only (does not consume).
 */
export function inspectEvidence(token) {
  const record = evidenceInternalStore.get(token);
  if (!record) return null;
  return {
    testRunId: record.testRunId,
    requestId: record.requestId,
    operationId: record.operationId,
    expectedSourceState: record.expectedSourceState,
    operationType: record.operationType,
    verifiedOutcome: record.verifiedOutcome,
    metadata: { ...record.metadata },
    consumed: record.consumed,
    createdAt: record.createdAt,
    consumedAt: record.consumedAt,
  };
}

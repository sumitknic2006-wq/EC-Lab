/**
 * Bounded retry utility strictly scoped to safe, idempotent startup/read operations.
 * Non-idempotent mutations (POST, PUT, PATCH, DELETE) and permanent client/auth failures
 * are NEVER retried automatically.
 */

export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1200, 2400]);

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);
const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);

/**
 * Returns true only for transient transport/timeout errors or upstream server-unavailable
 * statuses (502, 503, 504). Auth (401/403), CSRF (403), validation (400/422), 404, 409,
 * rate-limit (429), and 500 errors return false.
 */
export function isTransientRetryableError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }

  // Caller-initiated cancellation must never retry
  if (err.name === 'AbortError' && !err.isTimeoutError) {
    return false;
  }

  if (err.isTimeoutError === true || err.isNetworkError === true) {
    return true;
  }

  if (typeof err.status === 'number' && TRANSIENT_HTTP_STATUSES.has(err.status)) {
    return true;
  }

  return false;
}

/**
 * Waits for `delayMs` while supporting clean AbortSignal cancellation and timer cleanup.
 */
export function waitWithAbort(delayMs, signal) {
  if (signal?.aborted) {
    const abortErr = new Error('Operation aborted');
    abortErr.name = 'AbortError';
    return Promise.reject(abortErr);
  }

  const safeDelay = Math.max(0, Number(delayMs) || 0);
  if (safeDelay === 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let timerId = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      cleanup();
      const abortErr = new Error('Operation aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timerId = setTimeout(() => {
      cleanup();
      resolve();
    }, safeDelay);
  });
}

/**
 * Executes an idempotent request function with bounded exponential backoff retries.
 * Refuses to retry non-idempotent HTTP methods (POST/PUT/PATCH/DELETE).
 */
export async function retryIdempotentRequest(
  requestFn,
  {
    method = 'GET',
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    signal,
    onRetry,
  } = {}
) {
  const cleanMethod = String(method || 'GET').trim().toUpperCase();
  const allowedRetries = IDEMPOTENT_METHODS.has(cleanMethod)
    ? Math.max(0, Math.min(Number(maxRetries) || 0, 5))
    : 0;

  let attempt = 0;

  while (true) {
    if (signal?.aborted) {
      const abortErr = new Error('Operation aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    try {
      return await requestFn(attempt);
    } catch (err) {
      const canRetry =
        attempt < allowedRetries &&
        !signal?.aborted &&
        isTransientRetryableError(err);

      if (!canRetry) {
        throw err;
      }

      const nextAttempt = attempt + 1;
      const delayMs =
        retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 1200;

      if (typeof onRetry === 'function') {
        onRetry({
          attempt: nextAttempt,
          maxRetries: allowedRetries,
          delayMs,
        });
      }

      attempt = nextAttempt;
      await waitWithAbort(delayMs, signal);
    }
  }
}

import { retryIdempotentRequest } from '../utils/retry';

const SERVICE_WAKING_MESSAGE =
  'Connecting to SMART LAB backend (service may be waking up). Retrying automatically...';

const SERVICE_UNAVAILABLE_MESSAGE =
  'The backend service is temporarily unavailable or waking up. Public pages remain accessible, or you can retry connecting.';

/**
 * Coordinates startup CSRF token initialization and session verification (/auth/me)
 * with bounded transient retries and zero retries on 401/403/4xx client errors.
 */
export async function runSessionBootstrap({
  fetchCsrf,
  fetchUser,
  retryFn = retryIdempotentRequest,
  signal,
  onStatusUpdate,
}) {
  const notifyRetry = ({ attempt, maxRetries }) => {
    if (typeof onStatusUpdate === 'function') {
      onStatusUpdate(`${SERVICE_WAKING_MESSAGE} (${attempt}/${maxRetries})`);
    }
  };

  try {
    await retryFn(() => fetchCsrf({ signal }), {
      method: 'GET',
      signal,
      onRetry: notifyRetry,
    });
  } catch (csrfErr) {
    if (csrfErr?.name === 'AbortError' && !csrfErr?.isTimeoutError) {
      throw csrfErr;
    }

    // If the backend itself is unreachable / waking up, stop cleanly so user sees manual retry UX
    if (csrfErr?.isNetworkError || csrfErr?.isTimeoutError || (csrfErr?.status >= 502 && csrfErr?.status <= 504)) {
      return {
        user: null,
        error: SERVICE_UNAVAILABLE_MESSAGE,
        isTransientFailure: true,
      };
    }
    // Non-transient CSRF edge response: continue to /me check below
  }

  try {
    const response = await retryFn(() => fetchUser({ signal }), {
      method: 'GET',
      signal,
      onRetry: notifyRetry,
    });

    return {
      user: response?.data?.user || null,
      error: null,
      isTransientFailure: false,
    };
  } catch (err) {
    if (err?.name === 'AbortError' && !err?.isTimeoutError) {
      throw err;
    }

    if (err?.isNetworkError || err?.isTimeoutError || (err?.status >= 502 && err?.status <= 504)) {
      return {
        user: null,
        error: SERVICE_UNAVAILABLE_MESSAGE,
        isTransientFailure: true,
      };
    }

    // Expected 401 unauthenticated state or other permanent client response: not an outage
    return {
      user: null,
      error: null,
      isTransientFailure: false,
    };
  }
}

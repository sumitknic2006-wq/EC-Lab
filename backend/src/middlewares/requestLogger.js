import crypto from 'crypto';

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Generates or validates an inbound request correlation ID without reflecting unsafe input.
 */
export function resolveRequestId(rawHeaderValue) {
  if (typeof rawHeaderValue === 'string') {
    const trimmed = rawHeaderValue.trim();
    if (SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return crypto.randomUUID();
}

/**
 * Resolves a safe, parameter-free route label without leaking query parameters or raw unknown paths.
 */
export function resolveSafeRouteLabel(req) {
  const routePath = typeof req?.route?.path === 'string' ? req.route.path : null;
  if (routePath) {
    const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl : '';
    return `${baseUrl}${routePath}` || '/';
  }
  return 'UNMATCHED_ROUTE';
}

/**
 * Creates sanitized HTTP access logging middleware.
 * Logs only method, normalized route pattern, status code, duration, and request correlation ID.
 * Never logs headers, cookies, Authorization, CSRF tokens, bodies, query strings, or presigned URLs.
 */
export function createRequestLogger({ logger = console.log } = {}) {
  return (req, res, next) => {
    const startNs = process.hrtime.bigint();
    const requestId = resolveRequestId(req.headers?.['x-request-id']);
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const entry = {
        type: 'http_access',
        requestId,
        method: String(req.method || 'UNKNOWN').toUpperCase(),
        route: resolveSafeRouteLabel(req),
        statusCode: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
      };
      logger(JSON.stringify(entry));
    });

    next();
  };
}

export const requestLogger = createRequestLogger();

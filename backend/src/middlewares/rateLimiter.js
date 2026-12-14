import { rateLimit } from 'express-rate-limit';

/**
 * Strict rate limiter for authentication endpoints (login, signup).
 * Prevents automated credential stuffing and brute-force attacks.
 * In-memory storage by default (suitable for single-instance deployments; does not offer distributed protection).
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 15, // 15 attempts per 15 minutes per IP
  standardHeaders: true, // Return RateLimit-* headers (RFC standard)
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    // In non-production test environments, allow isolated probe keys via x-test-client-id
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-client-id']) {
      return `test_${req.headers['x-test-client-id']}`;
    }
    return req.ip;
  },
  message: {
    status: 'fail',
    message: 'Too many authentication attempts. Please try again after 15 minutes.',
  },
});

/**
 * Returns true only for liveness and readiness probe paths exempt from general rate limiting.
 */
export function shouldSkipGeneralLimiter(req) {
  return req.path === '/api/v1/health' || req.path === '/api/v1/ready';
}

/**
 * General API rate limiter.
 * Protects server capacity while exempting liveness and readiness probe endpoints.
 * In-memory storage by default (suitable for single-instance deployments; does not offer distributed protection).
 */
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-client-id']) {
      return `general_test_${req.headers['x-test-client-id']}`;
    }
    return req.ip;
  },
  skip: shouldSkipGeneralLimiter,
  message: {
    status: 'fail',
    message: 'Too many requests. Please try again later.',
  },
});

/**
 * Rate limiter for public QR code verification and QR image endpoints.
 * Protects against high-frequency enumeration and denial-of-service.
 */
export const qrVerificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 60, // 60 verification requests per 15 minutes per IP
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-client-id']) {
      return `qr_test_${req.headers['x-test-client-id']}`;
    }
    return req.ip;
  },
  message: {
    status: 'fail',
    message: 'Too many verification requests. Please try again after 15 minutes.',
  },
});

export default {
  authLimiter,
  generalLimiter,
  qrVerificationLimiter,
};

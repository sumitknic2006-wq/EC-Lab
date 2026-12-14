import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import mongoose from 'mongoose';
import projectRoutes from './routes/projectRoutes.js';
import authRoutes from './routes/authRoutes.js';
import accessRequestRoutes from './routes/accessRequestRoutes.js';
import verificationRoutes from './routes/verificationRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import facultyRoutes from './routes/facultyRoutes.js';

import { generalLimiter } from './middlewares/rateLimiter.js';
import { requestLogger } from './middlewares/requestLogger.js';
import { clientPromise } from './config/db.js';
import { BootstrapController } from './utils/phase7b2a/index.js';
import { getCookieOptions } from './utils/cookieOptions.js';

const app = express();

// Phase 7B.2A Bootstrap Controller instance for isolated test server
export const serverBootstrapController = new BootstrapController({ port: 5098 });
if (process.env.NODE_ENV === 'test' && process.env.PHASE7B2A_REAL_S3_TEST === 'true') {
  try {
    serverBootstrapController.startBootstrap();
  } catch (bErr) {
    console.warn('[BOOTSTRAP NOTICE]', bErr.message);
  }
}

// Disable X-Powered-By header to prevent server technology fingerprinting
app.disable('x-powered-by');

// Configure trust proxy with a deliberate setting (only in production or when explicitly configured)
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === '1') {
  app.set('trust proxy', 1);
}

// Sanitized HTTP request/access logging (correlation ID + normalized route only)
app.use(requestLogger);

// Conservative HTTP security headers compatible with cross-origin frontend, QR SVG/PNG rendering, and S3 presigned downloads
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    xFrameOptions: { action: 'deny' },
  })
);

// Configure CORS for allowed client origins with credentials enabled
function normalizeOriginEntry(rawOrigin) {
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return null;
  }

  const trimmed = rawOrigin.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    // Reject URLs carrying paths, query strings, fragments, or embedded credentials
    if (
      parsed.username ||
      parsed.password ||
      (parsed.pathname && parsed.pathname !== '/') ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }

    return parsed.origin;
  } catch {
    return null;
  }
}

const configuredOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map(normalizeOriginEntry).filter(Boolean)
  : (process.env.NODE_ENV === 'production'
      ? []
      : ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173', 'http://127.0.0.1:5174']);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser requests (e.g., server-to-server, curl, Postman, test scripts)
      if (!origin) {
        return callback(null, true);
      }

      const canonicalOrigin = normalizeOriginEntry(origin);
      if (!canonicalOrigin) {
        return callback(null, false);
      }

      // In non-production environments, allow any localhost or 127.0.0.1 port (e.g. Vite dynamic ports: 5173, 5174, etc.)
      if (process.env.NODE_ENV !== 'production') {
        const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(canonicalOrigin);
        if (isLocalDev) {
          return callback(null, true);
        }
      }

      // Match explicitly configured canonical origins
      if (configuredOrigins.includes(canonicalOrigin)) {
        return callback(null, true);
      }

      // Disallow all other origins without crashing express
      return callback(null, false);
    },
    credentials: true,
  })
);

// Enforce request body size limit of 50 KB to mitigate payload-based DoS
app.use(express.json({ limit: '50kb' }));

// General API rate limiter (protects server capacity; skips health check)
app.use(generalLimiter);

// Validate session secret before initializing session middleware
const sessionSecret = process.env.SESSION_SECRET;
if (process.env.NODE_ENV === 'production') {
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error(
      'FATAL: In production, SESSION_SECRET must be set and contain at least 32 characters.'
    );
  }
}

// Development fallback with explicit length requirement
const activeSecret =
  sessionSecret || 'eclab_development_session_secret_key_minimum_32_characters_long!';

// Configure persistent server-side sessions stored in MongoDB Atlas using the existing Mongoose connection
export const sessionStore = MongoStore.create({
  clientPromise,
  collectionName: 'sessions',
  ttl: 7 * 24 * 60 * 60, // 7 days in seconds
  autoRemove: 'native',
});

// Prevent unhandled rejection from MongoStore's background collection/index init if shutdown interrupts startup
sessionStore.collectionP?.catch(() => {});

// Capture session store connection errors gracefully
sessionStore.on('error', (storeError) => {
  console.error('Session store connection error:', storeError.message);
});

app.use(
  session({
    name: 'eclab.sid',
    secret: activeSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    store: sessionStore,
    cookie: {
      ...getCookieOptions(),
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days in milliseconds
    },
  })
);

// Basic health check endpoint (exempt from session/auth requirements)
app.get('/api/v1/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    message: 'EC LAB API is running',
    timestamp: new Date().toISOString(),
  });
});

// MongoDB-aware readiness check endpoint (reports database readiness without leaking connection internals)
app.get('/api/v1/ready', (req, res) => {
  const isDatabaseReady = mongoose.connection.readyState === 1;
  if (!isDatabaseReady) {
    return res.status(503).json({
      status: 'error',
      ready: false,
      database: 'unavailable',
      timestamp: new Date().toISOString(),
    });
  }

  return res.status(200).json({
    status: 'ok',
    ready: true,
    database: 'connected',
    timestamp: new Date().toISOString(),
  });
});

// Test-server identity handshake endpoint (strictly loopback and test environment only)
app.get('/api/v1/test-server/handshake', (req, res) => {
  if (process.env.NODE_ENV !== 'test') {
    return res.status(404).json({ status: 'fail', message: 'Not found' });
  }

  const clientIp = req.ip || req.socket?.remoteAddress || '';
  const isLoopback =
    clientIp === '127.0.0.1' ||
    clientIp === '::1' ||
    clientIp === '::ffff:127.0.0.1';

  if (!isLoopback) {
    return res.status(403).json({ status: 'fail', message: 'Access denied: Loopback only' });
  }

  const dbHost = mongoose.connection.host || '';
  const isLocalDb = dbHost === 'localhost' || dbHost === '127.0.0.1';
  const isRealS3 = process.env.PHASE7B2A_REAL_S3_TEST === 'true';

  return res.status(200).json({
    status: 'success',
    data: {
      serverRole: isRealS3 ? 'isolated_real_s3_test_server' : 'isolated_test_server',
      environment: 'test',
      databaseMode: isLocalDb ? 'local_isolated' : 'unknown',
      s3Mode: isRealS3 ? 'real' : (process.env.AWS_S3_MOCK === 'true' ? 'mock' : 'real'),
      bootstrapStatus: isRealS3 ? serverBootstrapController.serverState : 'exempt',
      activeTestRunId: isRealS3 ? serverBootstrapController.activeTestRunId : null,
    },
  });
});

// Phase 7B.2A Loopback Bootstrap Handshake Routes
app.post('/api/v1/test-server/bootstrap-init', (req, res) => {
  if (process.env.NODE_ENV !== 'test' || process.env.PHASE7B2A_REAL_S3_TEST !== 'true') {
    return res.status(404).json({ status: 'fail', message: 'Not found' });
  }

  const clientIp = req.ip || req.socket?.remoteAddress || '';
  const isLoopback = clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
  if (!isLoopback) {
    return res.status(403).json({ status: 'fail', message: 'Access denied: Loopback only' });
  }

  try {
    const initRes = serverBootstrapController.handleInit();
    return res.status(200).json({ status: 'success', data: initRes });
  } catch (err) {
    return res.status(400).json({ status: 'fail', message: err.message });
  }
});

app.post('/api/v1/test-server/bootstrap-verify', (req, res) => {
  if (process.env.NODE_ENV !== 'test' || process.env.PHASE7B2A_REAL_S3_TEST !== 'true') {
    return res.status(404).json({ status: 'fail', message: 'Not found' });
  }

  const clientIp = req.ip || req.socket?.remoteAddress || '';
  const isLoopback = clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
  if (!isLoopback) {
    return res.status(403).json({ status: 'fail', message: 'Access denied: Loopback only' });
  }

  // Reject any attempt by client to supply an attestation secret over HTTP
  if (req.body && (req.body.secretHex !== undefined || req.body.secret !== undefined)) {
    return res.status(400).json({
      status: 'fail',
      message: 'Client-supplied attestation secrets are strictly prohibited.',
    });
  }

  // Verification secret is obtained exclusively from trusted server environment
  const serverSecret = process.env.PHASE7B_ATTESTATION_SECRET;
  if (!serverSecret || typeof serverSecret !== 'string' || serverSecret.length < 32 || !/^[0-9a-fA-F]+$/.test(serverSecret)) {
    return res.status(500).json({
      status: 'error',
      message: 'Server attestation secret is unconfigured, malformed, or has insufficient entropy.',
    });
  }

  const { expectedBucket } = req.body || {};
  try {
    const verifyRes = serverBootstrapController.handleVerify({
      expectedBucket,
      secretHex: serverSecret,
    });
    // Never echo secrets or HMAC signatures back to the HTTP client
    return res.status(200).json({
      status: 'success',
      data: {
        status: verifyRes.status,
        activeTestRunId: verifyRes.activeTestRunId,
      },
    });
  } catch (err) {
    return res.status(403).json({ status: 'fail', message: err.message });
  }
});

// Phase 7B.2A Gating Middleware: Blocks all standard application routes until server is ACTIVE
if (process.env.NODE_ENV === 'test' && process.env.PHASE7B2A_REAL_S3_TEST === 'true') {
  app.use(serverBootstrapController.middleware());
}

// Authentication Routes
app.use('/api/v1/auth', authRoutes);

// Public Project Repository Routes (unauthenticated access preserved)
app.use('/api/v1/projects', projectRoutes);

// Private Resource Access Request & Permission Management Routes
app.use('/api/v1/access-requests', accessRequestRoutes);

// Public Academic Project Verification Routes (Phase 7D.2A)
app.use('/api/v1/verify', verificationRoutes);

// Admin Institutional Management Routes (Phase 2)
app.use('/api/v1/admin', adminRoutes);

// Authenticated Active Faculty Directory Routes (Phase 2)
app.use('/api/v1/faculty', facultyRoutes);

// Catch-all 404 handler for unknown API routes
app.use((req, res) => {
  res.status(404).json({
    status: 'fail',
    message: `Cannot ${req.method} ${req.originalUrl}`,
  });
});

// Centralized error-handling middleware (never leaks stack traces, secrets, or raw database details)
app.use((err, req, res, _next) => {
  // Handle body parser payload too large error
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      status: 'fail',
      message: 'Request payload exceeds 50 KB size limit',
    });
  }

  console.error('Unhandled API error:', err.message || err);

  const statusCode = err.status || 500;
  // In production, mask internal server error messages to prevent database/stack leakage
  const safeMessage =
    statusCode >= 500 && process.env.NODE_ENV === 'production'
      ? 'An unexpected internal server error occurred'
      : err.message || 'Internal server error';

  return res.status(statusCode).json({
    status: 'error',
    message: safeMessage,
  });
});

export default app;

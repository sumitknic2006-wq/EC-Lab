import dotenv from 'dotenv';

// Load environment variables before initializing database and app
dotenv.config();

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import app, { sessionStore } from './app.js';
import connectDB from './config/db.js';
import { validateStorageConfig } from './services/s3StorageService.js';
import { getQrCanonicalHost } from './services/qrCodeService.js';
import { getCookieOptions } from './utils/cookieOptions.js';

const isTestEnv = process.env.NODE_ENV === 'test';
const isRealS3Test = isTestEnv && process.env.PHASE7B2A_REAL_S3_TEST === 'true';

const DEFAULT_PORT = isRealS3Test ? 5098 : (isTestEnv ? 5099 : 5001);
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : DEFAULT_PORT;
const HOST = isTestEnv ? '127.0.0.1' : undefined;

const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0:0:0:0:0:0:0:1',
  '[0:0:0:0:0:0:0:1]',
  '0.0.0.0',
]);

function isDisallowedProdHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return true;
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || /^127\./.test(host)) return true;
  return false;
}

function assertValidHttpsOrigin(rawValue, varName) {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) {
    throw new Error(`In production, ${varName} must be explicitly set to a valid HTTPS origin.`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`In production, ${varName} must be a valid HTTPS origin URL.`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`In production, ${varName} must use HTTPS protocol.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`In production, ${varName} must not contain embedded credentials.`);
  }

  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error(
      `In production, ${varName} must be an exact origin without paths, query strings, or fragments.`
    );
  }

  if (isDisallowedProdHostname(parsed.hostname)) {
    throw new Error(
      `In production, ${varName} cannot reference localhost, loopback, or unspecified addresses.`
    );
  }

  return parsed.origin;
}

/**
 * Validates required production environment configuration before DB connection or port binding.
 * Never logs or includes raw secret values or credentials in thrown errors.
 */
export function validateProductionConfig() {
  if (process.env.NODE_ENV !== 'production') {
    return { skipped: true };
  }

  // 1. Validate canonical QR host via authoritative QR service helper + strict origin check
  getQrCanonicalHost();
  assertValidHttpsOrigin(process.env.QR_CANONICAL_HOST, 'QR_CANONICAL_HOST');

  // 2. Validate CLIENT_URL as one or more comma-separated exact HTTPS origins
  const rawClientUrl = process.env.CLIENT_URL;
  if (!rawClientUrl || typeof rawClientUrl !== 'string' || !rawClientUrl.trim()) {
    throw new Error(
      'In production, CLIENT_URL must contain one or more comma-separated HTTPS frontend origins.'
    );
  }

  const clientEntries = rawClientUrl.split(',').map((entry) => entry.trim());
  if (clientEntries.some((entry) => !entry)) {
    throw new Error(
      'In production, CLIENT_URL must not contain empty comma-separated origin entries.'
    );
  }

  const validatedClientOrigins = clientEntries.map((entry) =>
    assertValidHttpsOrigin(entry, 'CLIENT_URL')
  );

  // 3. Validate explicit COOKIE_SAMESITE policy and Secure cookie invariant
  const rawSameSite = process.env.COOKIE_SAMESITE;
  if (!rawSameSite || typeof rawSameSite !== 'string' || !rawSameSite.trim()) {
    throw new Error(
      "In production, COOKIE_SAMESITE must be explicitly configured as 'none' (cross-site) or 'lax' (same-site HTTPS)."
    );
  }

  const normalizedSameSite = rawSameSite.trim().toLowerCase();
  if (normalizedSameSite !== 'none' && normalizedSameSite !== 'lax') {
    throw new Error(
      "In production, COOKIE_SAMESITE must be 'none' or 'lax'."
    );
  }

  const cookieOptions = getCookieOptions();
  if (cookieOptions.secure !== true) {
    throw new Error('In production, session cookies must have Secure enabled.');
  }
  if (normalizedSameSite === 'none' && cookieOptions.secure !== true) {
    throw new Error("In production, COOKIE_SAMESITE='none' requires Secure cookies.");
  }

  return {
    skipped: false,
    clientOrigins: validatedClientOrigins,
    sameSite: normalizedSameSite,
    secure: cookieOptions.secure,
  };
}

function getGracefulShutdownTimeoutMs() {
  if (process.env.NODE_ENV === 'test') {
    const parsed = Number(process.env.ECLAB_SHUTDOWN_TIMEOUT_MS);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 10_000;
}

/**
 * Extracts a sanitized, bounded error summary safe for stderr logging without leaking secrets or URIs.
 */
export function sanitizeFatalError(err) {
  const name =
    err && typeof err === 'object' && typeof err.name === 'string' && err.name.trim()
      ? err.name.trim().slice(0, 64)
      : 'Error';
  const rawMessage =
    err && typeof err === 'object' && typeof err.message === 'string'
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unknown fatal error';
  const redactedMessage = rawMessage
    .replace(/:\/\/[^@\s/]+@/g, '://[REDACTED]@')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 300);

  return {
    name,
    message: redactedMessage || 'Unknown fatal error',
  };
}

/**
 * Builds single-flight process fatal error handlers for unhandledRejection and uncaughtException,
 * reusing the server's gracefulShutdown lifecycle when available.
 */
export function createProcessErrorHandlers({
  getShutdownHandler,
  logger = console.error,
  exit = process.exit,
} = {}) {
  let fatalHandled = false;

  const triggerFatalShutdown = (eventType, err) => {
    const safeErr = sanitizeFatalError(err);
    logger(`[FATAL] ${eventType}: ${safeErr.name}: ${safeErr.message}`);

    if (fatalHandled) {
      return;
    }
    fatalHandled = true;

    const shutdown = typeof getShutdownHandler === 'function' ? getShutdownHandler() : null;
    if (typeof shutdown === 'function') {
      try {
        Promise.resolve(shutdown(eventType, 1)).catch((shutdownErr) => {
          const safeShutdownErr = sanitizeFatalError(shutdownErr);
          logger(
            `[FATAL] Shutdown failure after ${eventType}: ${safeShutdownErr.name}: ${safeShutdownErr.message}`
          );
          exit(1);
        });
      } catch (syncShutdownErr) {
        const safeSyncErr = sanitizeFatalError(syncShutdownErr);
        logger(
          `[FATAL] Synchronous shutdown failure after ${eventType}: ${safeSyncErr.name}: ${safeSyncErr.message}`
        );
        exit(1);
      }
      return;
    }

    exit(1);
  };

  return {
    onUnhandledRejection: (reason) => {
      triggerFatalShutdown('unhandledRejection', reason);
    },
    onUncaughtException: (error) => {
      triggerFatalShutdown('uncaughtException', error);
    },
  };
}

const startServer = async () => {
  let activeShutdownHandler = null;
  let startupFatalHandlersRegistered = false;

  const ensureFatalHandlersRegistered = () => {
    if (startupFatalHandlersRegistered) {
      return;
    }
    startupFatalHandlersRegistered = true;
    const { onUnhandledRejection, onUncaughtException } = createProcessErrorHandlers({
      getShutdownHandler: () => activeShutdownHandler,
    });
    process.on('unhandledRejection', onUnhandledRejection);
    process.on('uncaughtException', onUncaughtException);
  };

  try {
    ensureFatalHandlersRegistered();
    // In production, validate S3 storage configuration first, then app production config
    if (process.env.NODE_ENV === 'production') {
      const storageConfig = validateStorageConfig();
      if (!storageConfig.valid) {
        throw new Error(`In production, ${storageConfig.error}`);
      }
      validateProductionConfig();
    }

    // In test environment, enforce strict storage isolation
    if (isTestEnv) {
      if (isRealS3Test) {
        // Mode 3: Real S3 Isolated Testing
        if (process.env.AWS_S3_MOCK === 'true') {
          throw new Error(
            '[ISOLATION VIOLATION] Phase 7B.2A real-S3 test server requires AWS_S3_MOCK="false".'
          );
        }
        const storageConfig = validateStorageConfig();
        if (!storageConfig.valid || storageConfig.mode !== 's3') {
          throw new Error(
            `[ISOLATION VIOLATION] Phase 7B.2A requires valid real S3 configuration: ${storageConfig.error}`
          );
        }
      } else {
        // Mode 2: Mock S3 Offline Testing
        if (process.env.AWS_S3_MOCK !== 'true') {
          throw new Error(
            '[ISOLATION VIOLATION] Test server requires AWS_S3_MOCK="true". Real AWS S3 storage is prohibited in test mode.'
          );
        }
      }
    }

    // Connect to MongoDB before accepting incoming requests (validates local URI in test mode)
    await connectDB();

    const server = HOST
      ? app.listen(PORT, HOST, () => {
          console.log(`EC LAB isolated test server is running on ${HOST}:${PORT}`);
        })
      : app.listen(PORT, () => {
          console.log(`EC LAB server is running on port ${PORT}`);
        });

    // Idempotent single-flight graceful shutdown for SIGTERM and SIGINT
    const shutdownTimeoutMs = getGracefulShutdownTimeoutMs();
    const collectionWaitMs = Math.min(1000, Math.max(100, Math.floor(shutdownTimeoutMs / 2)));
    const forcedDbGraceMs = Math.min(1000, Math.max(150, shutdownTimeoutMs));
    let isShuttingDown = false;
    let dbClosePromise = null;

    const closeDatabaseOnce = () => {
      if (!dbClosePromise) {
        dbClosePromise = Promise.resolve().then(async () => {
          if (sessionStore?.collectionP) {
            let capTimer;
            try {
              await Promise.race([
                sessionStore.collectionP.then(
                  () => {},
                  () => {}
                ),
                new Promise((resolve) => {
                  capTimer = setTimeout(resolve, collectionWaitMs);
                  capTimer.unref?.();
                }),
              ]);
            } finally {
              if (capTimer) {
                clearTimeout(capTimer);
              }
            }
          }

          if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
          }
        });
      }

      return dbClosePromise;
    };

    let timedOut = false;

    const gracefulShutdown = async (signal, initialExitCode = 0) => {
      if (isShuttingDown) {
        return;
      }
      isShuttingDown = true;
      console.log(`Received ${signal}. Starting graceful shutdown...`);

      const forceTimer = setTimeout(async () => {
        timedOut = true;
        console.error(
          `Graceful shutdown timed out after ${shutdownTimeoutMs}ms; forcing remaining HTTP connections closed.`
        );
        try {
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
        } catch (closeAllErr) {
          console.error('Error force-closing HTTP connections:', closeAllErr.message);
        }

        let dbGraceTimer;
        try {
          const dbClose = closeDatabaseOnce();
          // Ensure late promise rejection after forced deadline cannot become unhandled
          dbClose.catch(() => {});
          await Promise.race([
            dbClose,
            new Promise((resolve) => {
              dbGraceTimer = setTimeout(resolve, forcedDbGraceMs);
              dbGraceTimer.unref?.();
            }),
          ]);
        } catch (dbErr) {
          console.error('Error closing MongoDB connection after timeout:', dbErr.message);
        } finally {
          if (dbGraceTimer) {
            clearTimeout(dbGraceTimer);
          }
        }

        process.exit(1);
      }, shutdownTimeoutMs);
      forceTimer.unref();

      let exitCode = initialExitCode;
      try {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        await new Promise((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      } catch (closeErr) {
        console.error('Error closing HTTP server:', closeErr.message);
        exitCode = 1;
      }

      try {
        await closeDatabaseOnce();
      } catch (dbErr) {
        console.error('Error closing MongoDB connection:', dbErr.message);
        exitCode = 1;
      }

      if (!timedOut) {
        clearTimeout(forceTimer);
        if (exitCode === 0) {
          console.log('Graceful shutdown completed cleanly.');
        }
        process.exit(exitCode);
      }
    };

    activeShutdownHandler = gracefulShutdown;

    process.on('SIGTERM', () => {
      void gracefulShutdown('SIGTERM');
    });
    process.on('SIGINT', () => {
      void gracefulShutdown('SIGINT');
    });

    // Graceful error handling for server startup failures
    server.on('error', (error) => {
      if (error.syscall !== 'listen') {
        console.error('Server encountered an error:', error);
        process.exit(1);
      }

      switch (error.code) {
        case 'EACCES':
          console.error(`Port ${PORT} requires elevated privileges.`);
          process.exit(1);
          break;
        case 'EADDRINUSE':
          console.error(`Port ${PORT} is already in use.`);
          process.exit(1);
          break;
        default:
          console.error('Server failed to start:', error.message);
          process.exit(1);
      }
    });
  } catch (error) {
    console.error('Server initialization failed:', error.message);
    process.exit(1);
  }
};

function isMainModuleExecution() {
  if (!process.argv[1] || typeof process.argv[1] !== 'string') {
    return false;
  }

  const resolvedEntry = path.resolve(process.argv[1]);
  if (!fs.existsSync(resolvedEntry)) {
    return false;
  }

  return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(resolvedEntry);
}

if (isMainModuleExecution()) {
  startServer();
}

import crypto from 'crypto';
import { ManifestManager } from './manifestManager.js';
import { ProcessLockManager } from './lockfileManager.js';

/**
 * Phase 7B.2A: Server Bootstrap Controller
 *
 * Implements the Two-Phase Loopback Handshake on Port 5098.
 *
 * State Machine:
 *   UNINITIALIZED -> BOOTSTRAPPING -> ACTIVE -> CLOSED
 *
 * Security Requirements:
 * - Only binds to loopback (127.0.0.1).
 * - In BOOTSTRAPPING mode, all standard API routes return HTTP 503.
 * - Single-flight /bootstrap-init: Generates activeTestRunId (UUID).
 * - Single-flight /bootstrap-verify: Verifies HMAC manifest & preflight assertions.
 * - Once ACTIVE, normal test operations proceed.
 */

export class BootstrapController {
  constructor({ port = 5098, lockPath = null, manifestDir = null } = {}) {
    this.port = port;
    this.serverState = 'UNINITIALIZED';
    this.activeTestRunId = null;
    this.lockManager = new ProcessLockManager(lockPath);
    this.manifestManager = new ManifestManager(manifestDir);
    this.initLock = false;
    this.verifyLock = false;
  }

  /**
   * Starts bootstrapping phase
   */
  startBootstrap() {
    this.lockManager.acquire();
    this.serverState = 'BOOTSTRAPPING';
    return {
      status: 'BOOTSTRAPPING',
      port: this.port,
    };
  }

  /**
   * Phase 1 Handshake Handler (/bootstrap-init)
   */
  handleInit() {
    if (this.serverState !== 'BOOTSTRAPPING') {
      throw new Error(`E_INVALID_BOOTSTRAP_STATE: Cannot init in state "${this.serverState}"`);
    }

    if (!this.activeTestRunId) {
      this.activeTestRunId = crypto.randomUUID();
    }

    return {
      status: 'INITIALIZED',
      activeTestRunId: this.activeTestRunId,
    };
  }

  /**
   * Phase 2 Handshake Handler (/bootstrap-verify)
   */
  handleVerify({ expectedBucket, secretHex, preflightChecker = null }) {
    if (this.serverState !== 'BOOTSTRAPPING') {
      throw new Error(`E_INVALID_BOOTSTRAP_STATE: Cannot verify in state "${this.serverState}"`);
    }

    if (!this.activeTestRunId) {
      throw new Error('E_NO_ACTIVE_RUN_ID: /bootstrap-init must be executed before /bootstrap-verify');
    }

    if (!secretHex || typeof secretHex !== 'string' || secretHex.length < 32 || !/^[0-9a-fA-F]+$/.test(secretHex)) {
      throw new Error('E_INVALID_ATTESTATION_SECRET: Attestation secret is missing or has insufficient entropy');
    }

    // 1. Verify Manifest HMAC
    const manifestResult = this.manifestManager.verifyManifest({
      testRunId: this.activeTestRunId,
      expectedBucket,
      secretHex,
    });

    // 2. Run optional preflight checker (e.g. S3 security validator)
    if (typeof preflightChecker === 'function') {
      preflightChecker();
    }

    // 3. Transition to ACTIVE
    this.serverState = 'ACTIVE';

    return {
      status: 'ACTIVE',
      activeTestRunId: this.activeTestRunId,
    };
  }

  /**
   * Express Middleware: Gates all normal API routes until ACTIVE.
   */
  middleware() {
    return (req, res, next) => {
      // Allow bootstrap endpoints in loopback
      const url = req.path || req.url;
      if (url.startsWith('/api/v1/test-server/bootstrap')) {
        return next();
      }

      if (this.serverState !== 'ACTIVE') {
        return res.status(503).json({
          status: 'fail',
          code: 'E_SERVER_BOOTSTRAPPING',
          message: `Test server is in "${this.serverState}" state. Bootstrap handshake incomplete.`,
        });
      }

      next();
    };
  }

  /**
   * Teardown and cleanup
   */
  shutdown() {
    this.serverState = 'CLOSED';
    if (this.activeTestRunId) {
      this.manifestManager.deleteManifest(this.activeTestRunId);
      this.activeTestRunId = null;
    }
    this.lockManager.release();
  }
}

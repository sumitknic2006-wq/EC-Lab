/**
 * EC LAB — Phase 2A Backend Security & Reliability Hardening Verification Suite
 *
 * Strictly offline / isolated test suite verifying:
 * - R2-02: Helmet HTTP security headers + cross-origin QR/API compatibility
 * - R2-03: /api/v1/health liveness & MongoDB-aware /api/v1/ready readiness endpoint
 * - R2-06: Sanitized HTTP request logging & single-flight unhandledRejection/uncaughtException handlers
 * - R2-07: Project faculty review compound index, rate-limiter skip accuracy, & returnDocument: 'after'
 *
 * Safety guarantees:
 * - Does not load production .env or connect to Atlas, S3, Render, or Vercel.
 */

import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');

process.env.NODE_ENV = 'test';
process.env.AWS_S3_MOCK = 'true';
process.env.PHASE7B2A_REAL_S3_TEST = 'false';
process.env.CLIENT_URL = 'https://ec-lab-pydz.vercel.app';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/eclab_phase2a_offline_unused';

const mongooseModule = await import('mongoose');
const mongoose = mongooseModule.default;

const { default: app } = await import('../src/app.js');
const { createProcessErrorHandlers, sanitizeFatalError } = await import('../src/server.js');
const { createRequestLogger, resolveRequestId, resolveSafeRouteLabel } = await import(
  '../src/middlewares/requestLogger.js'
);
const { shouldSkipGeneralLimiter } = await import('../src/middlewares/rateLimiter.js');
const { default: Project } = await import('../src/models/Project.js');

let passed = 0;

function check(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`[PASS] ${label}`);
    });
}

function requestJson(baseUrl, requestPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(requestPath, baseUrl);
    const req = http.request(
      url,
      {
        method,
        headers,
      },
      (res) => {
        let bodyText = '';
        res.on('data', (chunk) => {
          bodyText += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = bodyText ? JSON.parse(bodyText) : null;
          } catch (_err) {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, bodyText, json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // -------------------------------------------------------------------------
    // R2-02: Helmet Security Headers + CORS Compatibility
    // -------------------------------------------------------------------------
    await check('R2-02: Security headers and CORS compatibility on /api/v1/health', async () => {
      const res = await requestJson(baseUrl, '/api/v1/health', {
        headers: { Origin: 'https://ec-lab-pydz.vercel.app' },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers['x-powered-by'], undefined);
      assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(res.headers['x-frame-options'], 'DENY');
      assert.strictEqual(res.headers['referrer-policy'], 'no-referrer');
      assert.strictEqual(res.headers['cross-origin-resource-policy'], 'cross-origin');
      assert.ok(res.headers['content-security-policy']?.includes("default-src 'none'"));
      assert.ok(res.headers['content-security-policy']?.includes("frame-ancestors 'none'"));
      assert.ok(res.headers['strict-transport-security']?.includes('max-age='));
      assert.strictEqual(res.headers['access-control-allow-origin'], 'https://ec-lab-pydz.vercel.app');
      assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
      assert.ok(typeof res.headers['x-request-id'] === 'string' && res.headers['x-request-id'].length >= 8);
    });

    await check('R2-02: Preflight OPTIONS preserves CORS and Helmet headers', async () => {
      const res = await requestJson(baseUrl, '/api/v1/health', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://ec-lab-pydz.vercel.app',
          'Access-Control-Request-Method': 'GET',
        },
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers['access-control-allow-origin'], 'https://ec-lab-pydz.vercel.app');
      assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(res.headers['x-frame-options'], 'DENY');
    });

    // -------------------------------------------------------------------------
    // R2-03: /api/v1/health Liveness & MongoDB-Aware /api/v1/ready Readiness
    // -------------------------------------------------------------------------
    await check('R2-03: /api/v1/ready returns 503 sanitized payload when MongoDB disconnected', async () => {
      const healthRes = await requestJson(baseUrl, '/api/v1/health');
      assert.strictEqual(healthRes.status, 200);
      assert.strictEqual(healthRes.json?.status, 'ok');

      const readyRes = await requestJson(baseUrl, '/api/v1/ready');
      assert.strictEqual(readyRes.status, 503);
      assert.strictEqual(readyRes.json?.status, 'error');
      assert.strictEqual(readyRes.json?.ready, false);
      assert.strictEqual(readyRes.json?.database, 'unavailable');
      assert.ok(!readyRes.bodyText.includes('mongodb://'));
      assert.ok(!readyRes.bodyText.includes('127.0.0.1'));
    });

    await check('R2-03: /api/v1/ready returns 503 when connecting (2) and 200 when connected (1)', async () => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
      try {
        Object.defineProperty(mongoose.connection, 'readyState', {
          configurable: true,
          get: () => 2,
        });
        const connectingRes = await requestJson(baseUrl, '/api/v1/ready');
        assert.strictEqual(connectingRes.status, 503);
        assert.strictEqual(connectingRes.json?.ready, false);

        Object.defineProperty(mongoose.connection, 'readyState', {
          configurable: true,
          get: () => 1,
        });
        const readyRes = await requestJson(baseUrl, '/api/v1/ready');
        assert.strictEqual(readyRes.status, 200);
        assert.strictEqual(readyRes.json?.status, 'ok');
        assert.strictEqual(readyRes.json?.ready, true);
        assert.strictEqual(readyRes.json?.database, 'connected');
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(mongoose.connection, 'readyState', originalDescriptor);
        } else {
          delete mongoose.connection.readyState;
        }
      }
    });

    // -------------------------------------------------------------------------
    // R2-06: Sanitized Request Logger & Process-Level Fatal Error Handlers
    // -------------------------------------------------------------------------
    await check('R2-06: Sanitized request logger excludes headers, queries, and raw 404 paths', () => {
      const loggedLines = [];
      const middleware = createRequestLogger({ logger: (line) => loggedLines.push(line) });

      // Valid request ID preserved; unsafe request ID replaced
      assert.strictEqual(resolveRequestId('req-abc_123.xyz'), 'req-abc_123.xyz');
      const generated = resolveRequestId('bad\n{"injected":true}');
      assert.notStrictEqual(generated, 'bad\n{"injected":true}');
      assert.ok(/^[0-9a-f-]{36}$/i.test(generated));

      // Matched Express route pattern ignores query params & actual param value
      let finishCb = null;
      const reqMatched = {
        method: 'get',
        headers: {
          authorization: 'Bearer SECRET_JWT_TOKEN',
          cookie: 'eclab.sid=SECRET_COOKIE',
          'x-csrf-token': 'SECRET_CSRF',
          'x-request-id': 'req_valid_1234',
        },
        baseUrl: '/api/v1/projects',
        route: { path: '/:projectId/private-files/:fileId/download' },
        originalUrl:
          '/api/v1/projects/6b17ab76/private-files/f123/download?X-Amz-Signature=SECRET_SIG&token=SECRET_Q',
      };
      const resMatched = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        on(ev, cb) {
          if (ev === 'finish') finishCb = cb;
        },
      };
      middleware(reqMatched, resMatched, () => {});
      finishCb();

      // Unmatched 404 route uses UNMATCHED_ROUTE
      let finishUnmatched = null;
      middleware(
        {
          method: 'POST',
          headers: {},
          originalUrl: '/unknown/secret-slug/123?password=leaked_password',
        },
        {
          statusCode: 404,
          headers: {},
          setHeader() {},
          on(ev, cb) {
            if (ev === 'finish') finishUnmatched = cb;
          },
        },
        () => {}
      );
      finishUnmatched();

      assert.strictEqual(loggedLines.length, 2);
      const parsed1 = JSON.parse(loggedLines[0]);
      const parsed2 = JSON.parse(loggedLines[1]);

      assert.strictEqual(parsed1.type, 'http_access');
      assert.strictEqual(parsed1.requestId, 'req_valid_1234');
      assert.strictEqual(parsed1.method, 'GET');
      assert.strictEqual(parsed1.route, '/api/v1/projects/:projectId/private-files/:fileId/download');
      assert.strictEqual(parsed1.statusCode, 200);
      assert.strictEqual(typeof parsed1.durationMs, 'number');

      const allLogged = loggedLines.join('\n');
      for (const secret of [
        'SECRET_JWT_TOKEN',
        'SECRET_COOKIE',
        'SECRET_CSRF',
        'SECRET_SIG',
        'SECRET_Q',
        '6b17ab76',
        'secret-slug',
        'leaked_password',
      ]) {
        assert.ok(!allLogged.includes(secret), `Log unexpectedly leaked sensitive token: ${secret}`);
      }

      assert.strictEqual(parsed2.route, 'UNMATCHED_ROUTE');
      assert.strictEqual(resolveSafeRouteLabel({ originalUrl: '/foo?x=1' }), 'UNMATCHED_ROUTE');
    });

    await check('R2-06: Process fatal error handlers sanitize URIs and enforce single-flight shutdown', async () => {
      const sanitized = sanitizeFatalError(
        new Error('Connection failed for mongodb+srv://admin:SuperSecretPass@cluster0.mongodb.net/eclab\nextra')
      );
      assert.ok(!sanitized.message.includes('SuperSecretPass'));
      assert.ok(sanitized.message.includes('mongodb+srv://[REDACTED]@cluster0.mongodb.net/eclab'));
      assert.ok(!sanitized.message.includes('\n'));

      const logs = [];
      const shutdownCalls = [];
      const exitCalls = [];
      const handlers = createProcessErrorHandlers({
        getShutdownHandler: () => async (signal, code) => {
          shutdownCalls.push({ signal, code });
        },
        logger: (msg) => logs.push(msg),
        exit: (code) => exitCalls.push(code),
      });

      handlers.onUnhandledRejection(new Error('Async unhandled boom'));
      handlers.onUncaughtException(new Error('Second uncaught boom'));
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.strictEqual(shutdownCalls.length, 1);
      assert.deepStrictEqual(shutdownCalls[0], { signal: 'unhandledRejection', code: 1 });
      assert.strictEqual(logs.length, 2);

      // Before HTTP server starts (no shutdown handler yet), exits cleanly with code 1
      const startupExits = [];
      const startupHandlers = createProcessErrorHandlers({
        getShutdownHandler: () => null,
        logger: () => {},
        exit: (code) => startupExits.push(code),
      });
      startupHandlers.onUncaughtException(new Error('Early startup failure'));
      startupHandlers.onUnhandledRejection(new Error('Duplicate early failure'));
      assert.deepStrictEqual(startupExits, [1]);
    });

    await check('R2-06: Isolated Node child process verifies unhandledRejection & uncaughtException exit cleanly', () => {
      const serverModuleUrl = new URL('../src/server.js', import.meta.url).href;
      const script = `
        import { createProcessErrorHandlers } from ${JSON.stringify(serverModuleUrl)};
        const { onUnhandledRejection } = createProcessErrorHandlers({
          getShutdownHandler: () => (signal, code) => {
            console.error('SHUTDOWN_INVOKED:' + signal + ':' + code);
            process.exit(code);
          },
        });
        process.on('unhandledRejection', onUnhandledRejection);
        Promise.reject(new Error('child_rejection_mongodb://user:pass@localhost/eclab'));
      `;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, NODE_ENV: 'test' },
        encoding: 'utf8',
      });
      assert.strictEqual(child.status, 1);
      assert.ok(child.stderr.includes('[FATAL] unhandledRejection: Error:'));
      assert.ok(child.stderr.includes('mongodb://[REDACTED]@localhost/eclab'));
      assert.ok(!child.stderr.includes('user:pass'));
      assert.ok(child.stderr.includes('SHUTDOWN_INVOKED:unhandledRejection:1'));
    });

    // -------------------------------------------------------------------------
    // R2-07: Project Faculty Review Index, Rate Limiter, & returnDocument: 'after'
    // -------------------------------------------------------------------------
    await check('R2-07: Project schema declares faculty review compound index', () => {
      const indexes = Project.schema.indexes();
      const hasFacultyReviewIndex = indexes.some(([fields]) => {
        const keys = Object.keys(fields);
        return (
          keys.length === 3 &&
          keys[0] === 'facultyGuides.faculty' &&
          fields['facultyGuides.faculty'] === 1 &&
          keys[1] === 'status' &&
          fields.status === 1 &&
          keys[2] === 'createdAt' &&
          fields.createdAt === -1
        );
      });
      assert.strictEqual(hasFacultyReviewIndex, true);
    });

    await check('R2-07: generalLimiter exempts health/ready probes only, not public browsing', async () => {
      assert.strictEqual(shouldSkipGeneralLimiter({ path: '/api/v1/health' }), true);
      assert.strictEqual(shouldSkipGeneralLimiter({ path: '/api/v1/ready' }), true);
      assert.strictEqual(shouldSkipGeneralLimiter({ path: '/api/v1/projects' }), false);
      assert.strictEqual(shouldSkipGeneralLimiter({ path: '/api/v1/projects/public' }), false);
      assert.strictEqual(shouldSkipGeneralLimiter({ path: '/api/v1/verify/ECLAB-2026-TEST' }), false);

      const healthRes = await requestJson(baseUrl, '/api/v1/health');
      const readyRes = await requestJson(baseUrl, '/api/v1/ready');
      const unknownRes = await requestJson(baseUrl, '/api/v1/nonexistent-rate-check', {
        headers: { 'x-test-client-id': 'phase2a-rate-probe' },
      });

      assert.strictEqual(healthRes.headers['ratelimit-limit'], undefined);
      assert.strictEqual(readyRes.headers['ratelimit-limit'], undefined);
      assert.strictEqual(unknownRes.status, 404);
      assert.strictEqual(unknownRes.headers['ratelimit-limit'], '300');
    });

    await check('R2-07: No deprecated { new: true } option remains in backend/src/', () => {
      const srcDir = path.join(backendRoot, 'src');
      const files = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
        }
      };
      walk(srcDir);

      const matches = [];
      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        if (/\bnew\s*:\s*true\b/.test(content)) {
          matches.push(path.relative(backendRoot, file));
        }
      }
      assert.deepStrictEqual(matches, []);
    });

    console.log(`\nALL PHASE 2A CHECKS PASSED (${passed} checks).`);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

run().catch((err) => {
  console.error('Phase 2A verification failed:', err);
  process.exit(1);
});

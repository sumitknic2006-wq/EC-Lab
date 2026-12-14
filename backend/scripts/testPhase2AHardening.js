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
const {
  createProcessErrorHandlers,
  createGracefulShutdown,
  sanitizeFatalError,
  formatFatalLogLine,
  formatStartupInitErrorLog,
} = await import('../src/server.js');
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

    await check('R2-06: Process fatal error handlers enforce fixed allowlists and generic safe fatal logs', async () => {
      const sensitiveCases = [
        {
          input: Object.assign(
            new Error('Connection failed for mongodb+srv://admin:SuperSecretPass@cluster0.mongodb.net/eclab\nextra'),
            { name: 'MongoServerSelectionError', code: 'SECRET_CUSTOM_CODE_99' }
          ),
          forbidden: ['SuperSecretPass', 'cluster0.mongodb.net', 'SECRET_CUSTOM_CODE_99', '\n'],
          expectedCategory: 'database_error',
          expectedName: 'MongoServerSelectionError',
          expectedCode: null,
        },
        {
          input: Object.assign(new Error('Upstream failed with Authorization Bearer secret_bearer_tok_987654'), {
            name: 'SecretAlphaNumErrorName98765',
            code: 'AKIAIOSFODNN7EXAMPLE',
          }),
          forbidden: ['secret_bearer_tok_987654', 'SecretAlphaNumErrorName98765', 'AKIAIOSFODNN7EXAMPLE'],
          expectedCategory: 'runtime_error',
          expectedName: 'Error',
          expectedCode: null,
        },
        {
          input: Object.assign(new Error('Request failed with eyJhbGciOiJIUzI1NiJ9.payloadSecret.sigSecret123'), {
            name: 'ThirdPartyCustomLibError',
          }),
          forbidden: ['eyJhbGciOiJIUzI1NiJ9', 'payloadSecret', 'sigSecret123', 'ThirdPartyCustomLibError'],
          expectedCategory: 'runtime_error',
          expectedName: 'Error',
        },
        {
          input: new Error('S3 error key AKIAIOSFODNN7EXAMPLE aws_secret_access_key=wJalrXUtnFEMI/K7MDENG'),
          forbidden: ['AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG'],
        },
        {
          input: new Error('Request failed https://api.example.com/hook?password=pwSecret99&secret=secVal88&X-Amz-Signature=sigDeadBeef'),
          forbidden: ['pwSecret99', 'secVal88', 'sigDeadBeef', 'api.example.com'],
        },
        {
          input: new Error('Header parse Cookie: eclab.sid=s%3ASessSecretABC; csrfToken=CsrfSecretXYZ'),
          forbidden: ['SessSecretABC', 'CsrfSecretXYZ'],
        },
        {
          input: Object.assign(new Error('PlainAlphaSecretValue42\n  at internalHandler (/app/secret.js:12:4)'), {
            name: 'TypeError',
          }),
          forbidden: ['PlainAlphaSecretValue42', '\n', '/app/secret.js'],
          expectedCategory: 'runtime_error',
          expectedName: 'TypeError',
        },
        {
          input: 'raw string rejection with PlainSecretString999',
          forbidden: ['PlainSecretString999'],
          expectedCategory: 'non_error_rejection',
          expectedName: 'NonErrorRejection',
        },
        {
          input: { token: 'ObjRejectionSecret', password: 'ObjPasswordSecret' },
          forbidden: ['ObjRejectionSecret', 'ObjPasswordSecret'],
          expectedCategory: 'non_error_rejection',
          expectedName: 'NonErrorRejection',
        },
      ];

      for (const testCase of sensitiveCases) {
        const sanitized = sanitizeFatalError(testCase.input);
        const formatted = formatFatalLogLine('unhandledRejection', sanitized);
        assert.ok(!formatted.includes('\n') && !formatted.includes('\r'));
        assert.ok(sanitized.category);
        assert.ok(sanitized.name);
        if (testCase.expectedCategory) {
          assert.strictEqual(sanitized.category, testCase.expectedCategory);
        }
        if (testCase.expectedName) {
          assert.strictEqual(sanitized.name, testCase.expectedName);
        }
        if ('expectedCode' in testCase) {
          assert.strictEqual(sanitized.code, testCase.expectedCode);
        }
        for (const forbidden of testCase.forbidden) {
          assert.ok(
            !formatted.includes(forbidden) && !sanitized.message.includes(forbidden),
            `Sanitized fatal log unexpectedly contained forbidden value: ${forbidden}`
          );
        }
      }

      // Normal known allowlisted error metadata is preserved safely
      const normalKnown = sanitizeFatalError(
        Object.assign(new Error('Port busy details'), { name: 'Error', code: 'EADDRINUSE' })
      );
      assert.strictEqual(normalKnown.category, 'network_or_port_error');
      assert.strictEqual(normalKnown.name, 'Error');
      assert.strictEqual(normalKnown.code, 'EADDRINUSE');
      assert.strictEqual(normalKnown.message, 'Network or listener fatal error');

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

      handlers.onUnhandledRejection(new Error('Async unhandled boom with token=SecretTokenOnce'));
      handlers.onUncaughtException(new Error('Second uncaught boom should be suppressed'));
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.strictEqual(shutdownCalls.length, 1);
      assert.deepStrictEqual(shutdownCalls[0], { signal: 'unhandledRejection', code: 1 });
      assert.strictEqual(logs.length, 1);
      assert.ok(!logs[0].includes('SecretTokenOnce'));
      assert.ok(logs[0].includes('[FATAL] event=unhandledRejection'));
      assert.ok(logs[0].includes('message=Unexpected runtime fatal error'));

      // Before HTTP server starts (no shutdown handler yet), exits cleanly with code 1
      const startupExits = [];
      const startupLogs = [];
      const startupHandlers = createProcessErrorHandlers({
        getShutdownHandler: () => null,
        logger: (msg) => startupLogs.push(msg),
        exit: (code) => startupExits.push(code),
      });
      startupHandlers.onUncaughtException(new Error('Early startup failure'));
      startupHandlers.onUnhandledRejection(new Error('Duplicate early failure'));
      assert.deepStrictEqual(startupExits, [1]);
      assert.strictEqual(startupLogs.length, 1);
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
        Promise.reject(new Error('child_rejection mongodb://user:pass@localhost/eclab'));
      `;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, NODE_ENV: 'test' },
        encoding: 'utf8',
      });
      assert.strictEqual(child.status, 1);
      assert.ok(child.stderr.includes('[FATAL] event=unhandledRejection'));
      assert.ok(child.stderr.includes('message=Unexpected runtime fatal error'));
      assert.ok(!child.stderr.includes('user:pass'));
      assert.ok(!child.stderr.includes('localhost/eclab'));
      assert.ok(child.stderr.includes('SHUTDOWN_INVOKED:unhandledRejection:1'));
    });

    await check('R2-06: Startup init log rejects prefix-appended secrets and uses only fixed safe notices', () => {
      const previouslyAcceptedPrefixes = [
        'In production, AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.',
        'FATAL: In production, ',
        'In production, AWS S3 storage configuration is invalid.',
      ];
      const appendedSecrets =
        ' mongodb+srv://admin:PrefixDbPass99@cluster0.mongodb.net/eclab AKIAIOSFODNN7EXAMPLE ' +
        'Bearer secret_jwt_prefix.payload_sec.sig_sec eyJhbGciOiJIUzI1NiJ9.secretPayload.secretSig ' +
        'https://bucket.s3.amazonaws.com/doc?password=QueryPass99&X-Amz-Signature=SignedParamSecret';

      for (const prefix of previouslyAcceptedPrefixes) {
        const line = formatStartupInitErrorLog(new Error(`${prefix}${appendedSecrets}`));
        assert.ok(line.startsWith('Server initialization failed: [FATAL] event=server_init_error'));
        assert.ok(!line.includes('detail='));
        for (const secret of [
          'PrefixDbPass99',
          'cluster0.mongodb.net',
          'AKIAIOSFODNN7EXAMPLE',
          'secret_jwt_prefix',
          'eyJhbGciOiJIUzI1NiJ9',
          'secretPayload',
          'QueryPass99',
          'SignedParamSecret',
        ]) {
          assert.ok(!line.includes(secret), `Startup log unexpectedly leaked suffix secret: ${secret}`);
        }
      }

      // Exact predefined static notice still produces useful diagnostic
      const exactKnown = formatStartupInitErrorLog(
        new Error(
          'In production, AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.'
        )
      );
      assert.ok(
        exactKnown.includes(
          'notice=In production, AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.'
        )
      );

      // Unknown runtime error keeps generic safe fatal message
      const unknownInit = formatStartupInitErrorLog(new Error('OpaqueSecretString9988'));
      assert.ok(!unknownInit.includes('OpaqueSecretString9988'));
      assert.ok(unknownInit.includes('message=Unexpected runtime fatal error'));
    });

    await check('R2-06: Graceful and forced shutdown error catch blocks sanitize all secrets', async () => {
      const secretPayload =
        'mongodb+srv://admin:ShutDbPass88@cluster0.mongodb.net/eclab ' +
        'AKIAIOSFODNN7EXAMPLE Bearer shut_bearer_tok ' +
        'eyJhbGciOiJIUzI1NiJ9.shutPayload.shutSig ' +
        'https://bucket.s3.amazonaws.com/k?password=ShutQueryPw77&X-Amz-Signature=ShutSigDeadBeef' +
        '\n  at SecretShutdownFrame (src/server.js:999:1)';

      const forbiddenSecrets = [
        'ShutDbPass88',
        'cluster0.mongodb.net',
        'AKIAIOSFODNN7EXAMPLE',
        'shut_bearer_tok',
        'eyJhbGciOiJIUzI1NiJ9',
        'shutPayload',
        'shutSig',
        'ShutQueryPw77',
        'ShutSigDeadBeef',
        'SecretShutdownFrame',
      ];

      // 1. Standard shutdown path where server.close and closeDatabaseOnce fail with secrets
      const normalLogs = [];
      const normalExits = [];
      const normalShutdown = createGracefulShutdown({
        server: {
          closeIdleConnections() {},
          close(cb) {
            cb(
              Object.assign(new Error(`HTTP close failed ${secretPayload}`), {
                name: 'SecretHttpErrorName99',
                code: 'SECRET_HTTP_CODE',
              })
            );
          },
        },
        closeDatabaseOnce: async () => {
          throw Object.assign(new Error(`Mongo disconnect failed ${secretPayload}`), {
            name: 'MongoNetworkError',
            code: 'SECRET_DB_CODE',
          });
        },
        shutdownTimeoutMs: 5000,
        forcedDbGraceMs: 500,
        logger: {
          log: (m) => normalLogs.push(String(m)),
          error: (m) => normalLogs.push(String(m)),
        },
        exit: (code) => normalExits.push(code),
      });

      await normalShutdown('SIGTERM');
      assert.deepStrictEqual(normalExits, [1]);
      assert.ok(normalLogs.includes('Received SIGTERM. Starting graceful shutdown...'));
      const normalOutput = normalLogs.join('\n');
      assert.ok(normalOutput.includes('[FATAL] event=shutdown_http_close_error category=runtime_error name=Error'));
      assert.ok(normalOutput.includes('[FATAL] event=shutdown_db_close_error category=database_error name=MongoNetworkError'));
      for (const secret of [...forbiddenSecrets, 'SecretHttpErrorName99', 'SECRET_HTTP_CODE', 'SECRET_DB_CODE']) {
        assert.ok(!normalOutput.includes(secret), `Normal shutdown log leaked secret: ${secret}`);
      }

      // 2. Forced timeout shutdown path where closeAllConnections and closeDatabaseOnce fail with secrets
      const forcedLogs = [];
      const forcedExits = [];
      let resolveExit;
      const exitedPromise = new Promise((r) => {
        resolveExit = r;
      });
      const forcedShutdown = createGracefulShutdown({
        server: {
          closeIdleConnections() {},
          close() {
            // Stalls deliberately until forceTimer triggers
          },
          closeAllConnections() {
            throw Object.assign(new Error(`Force closeAllConnections failed ${secretPayload}`), {
              name: 'SecretForceName42',
            });
          },
        },
        closeDatabaseOnce: async () => {
          throw Object.assign(new Error(`Forced DB close failed ${secretPayload}`), {
            name: 'MongoServerError',
          });
        },
        shutdownTimeoutMs: 25,
        forcedDbGraceMs: 25,
        logger: {
          log: (m) => forcedLogs.push(String(m)),
          error: (m) => forcedLogs.push(String(m)),
        },
        exit: (code) => {
          forcedExits.push(code);
          resolveExit();
        },
      });

      void forcedShutdown('SIGINT');
      await exitedPromise;
      assert.deepStrictEqual(forcedExits, [1]);
      const forcedOutput = forcedLogs.join('\n');
      assert.ok(forcedOutput.includes('Graceful shutdown timed out after 25ms; forcing remaining HTTP connections closed.'));
      assert.ok(forcedOutput.includes('[FATAL] event=shutdown_force_close_http_error category=runtime_error name=Error'));
      assert.ok(forcedOutput.includes('[FATAL] event=shutdown_forced_db_close_error category=database_error name=MongoServerError'));
      for (const secret of [...forbiddenSecrets, 'SecretForceName42']) {
        assert.ok(!forcedOutput.includes(secret), `Forced shutdown log leaked secret: ${secret}`);
      }

      // 3. Clean informational shutdown logs remain preserved
      const cleanLogs = [];
      const cleanExits = [];
      const cleanShutdown = createGracefulShutdown({
        server: {
          closeIdleConnections() {},
          close(cb) {
            cb();
          },
        },
        closeDatabaseOnce: async () => {},
        shutdownTimeoutMs: 5000,
        forcedDbGraceMs: 500,
        logger: {
          log: (m) => cleanLogs.push(String(m)),
          error: (m) => cleanLogs.push(String(m)),
        },
        exit: (code) => cleanExits.push(code),
      });

      await cleanShutdown('SIGTERM');
      assert.deepStrictEqual(cleanExits, [0]);
      assert.deepStrictEqual(cleanLogs, [
        'Received SIGTERM. Starting graceful shutdown...',
        'Graceful shutdown completed cleanly.',
      ]);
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

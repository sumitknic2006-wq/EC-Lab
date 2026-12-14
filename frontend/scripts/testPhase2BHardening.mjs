/**
 * EC LAB — Phase 2B Frontend Security & Reliability Hardening Verification Suite
 *
 * Verifies:
 * - R2-02: Vercel security headers & preserved SPA rewrites
 * - R2-04A: React ErrorBoundary fallback rendering, secret-free output, & recovery
 * - R2-04B: Bounded AbortController API request timeout, signal cleanup, & CSRF preservation
 * - R2-04C: Bounded idempotent cold-start retries, manual recovery, & permanent/mutation non-retry
 * - R2-09: Code splitting chunks & reduced initial bundle size
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, '..');

let passed = 0;

async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`[PASS] ${name}`);
}

async function run() {
  const vite = await createServer({
    root: frontendRoot,
    mode: 'test',
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  });

  try {
    // -------------------------------------------------------------------------
    // R2-02: Vercel Security Headers & SPA Rewrites
    // -------------------------------------------------------------------------
    await check('R2-02: vercel.json configures security headers while preserving SPA rewrite', () => {
      const vercelPath = path.join(frontendRoot, 'vercel.json');
      const config = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));

      assert.deepStrictEqual(config.rewrites, [{ source: '/(.*)', destination: '/' }]);
      assert.ok(Array.isArray(config.headers) && config.headers.length >= 1);

      const globalRule = config.headers.find((rule) => rule.source === '/(.*)');
      assert.ok(globalRule, 'Expected global /(.*) header rule');

      const headerMap = Object.fromEntries(globalRule.headers.map((h) => [h.key, h.value]));
      assert.strictEqual(headerMap['X-Content-Type-Options'], 'nosniff');
      assert.strictEqual(headerMap['Referrer-Policy'], 'strict-origin-when-cross-origin');
      assert.strictEqual(headerMap['X-Frame-Options'], 'DENY');
      assert.ok(headerMap['Permissions-Policy']?.includes('camera=()'));
      assert.ok(headerMap['Permissions-Policy']?.includes('microphone=()'));
      assert.ok(headerMap['Permissions-Policy']?.includes('geolocation=()'));
      assert.ok(headerMap['Strict-Transport-Security']?.includes('max-age=31536000'));

      const csp = headerMap['Content-Security-Policy'];
      assert.ok(csp, 'Expected Content-Security-Policy header');
      assert.ok(csp.includes("default-src 'self'"));
      assert.ok(csp.includes("script-src 'self'"));
      assert.ok(csp.includes("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"));
      assert.ok(csp.includes("font-src 'self' https://fonts.gstatic.com data:"));
      assert.ok(
        csp.includes(
          "img-src 'self' https://ec-lab-backend-2rxn.onrender.com https://ec-lab-private-storage-2026.s3.ap-southeast-2.amazonaws.com https://raw.githubusercontent.com data:"
        )
      );
      assert.ok(!/img-src[^;]*\shttps:\s/.test(csp), 'img-src must not allow broad https: wildcard');
      assert.ok(csp.includes("object-src 'none'"));
      assert.ok(csp.includes("frame-ancestors 'none'"));
      assert.ok(!csp.includes("'unsafe-eval'"));
      assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"));
    });

    // -------------------------------------------------------------------------
    // R2-04A: React ErrorBoundary
    // -------------------------------------------------------------------------
    const { default: ErrorBoundary } = await vite.ssrLoadModule('/src/components/common/ErrorBoundary.jsx');

    await check('R2-04A: ErrorBoundary renders children normally and hides internals in fallback', () => {
      const normalMarkup = renderToStaticMarkup(
        React.createElement(ErrorBoundary, null, React.createElement('div', null, 'Healthy Content'))
      );
      assert.ok(normalMarkup.includes('Healthy Content'));

      assert.deepStrictEqual(ErrorBoundary.getDerivedStateFromError(new Error('SECRET_TOKEN_XYZ')), {
        hasError: true,
      });

      const originalConsoleError = console.error;
      const loggedArgs = [];
      console.error = (...args) => loggedArgs.push(args.map(String).join(' '));
      try {
        const sensitiveErrors = [
          {
            err: Object.assign(new Error('SECRET_TOKEN_XYZ\n  at SecretComponent (src/Secret.jsx:10:2)'), {
              name: 'SecretAlphaNumErrorName98765',
              stack: 'Error: SECRET_TOKEN_XYZ\n at SecretComponent',
            }),
            forbidden: ['SECRET_TOKEN_XYZ', 'SecretComponent', 'src/Secret.jsx', 'SecretAlphaNumErrorName98765', '\n'],
            expectedLog: 'Application render error category=ui_render_error name=RenderError',
          },
          {
            err: Object.assign(new Error('Sensitive payload leaked here'), {
              name: 'ThirdPartyVendorCustomError',
            }),
            forbidden: ['Sensitive payload', 'ThirdPartyVendorCustomError'],
            expectedLog: 'Application render error category=ui_render_error name=RenderError',
          },
          {
            err: Object.assign(new Error('API auth failed with Bearer secret_bearer_tok_987654'), {
              name: 'TypeError',
            }),
            forbidden: ['secret_bearer_tok_987654'],
            expectedLog: 'Application render error category=runtime_render_error name=TypeError',
          },
          {
            err: Object.assign(new Error('Loading chunk 4 failed at https://admin:SecretUriPass@internal.example.com/private'), {
              name: 'ChunkLoadError',
            }),
            forbidden: ['SecretUriPass', 'internal.example.com'],
            expectedLog: 'Application render error category=chunk_load_error name=ChunkLoadError',
          },
          {
            err: new Error('Credentials failed password=PlaintextPassword99 pwd="QuotedPassword88"'),
            forbidden: ['PlaintextPassword99', 'QuotedPassword88'],
            expectedLog: 'Application render error category=ui_render_error name=Error',
          },
          {
            err: new Error('Download link https://cdn.example.com/doc?X-Amz-Signature=sigSecret&token=qTokenSecret'),
            forbidden: ['sigSecret', 'qTokenSecret'],
            expectedLog: 'Application render error category=ui_render_error name=Error',
          },
          {
            err: new Error('Session parse Cookie: eclab.sid=s%3ASessSecret456; csrfToken=CsrfSecret789'),
            forbidden: ['SessSecret456', 'CsrfSecret789'],
            expectedLog: 'Application render error category=ui_render_error name=Error',
          },
        ];

        for (const item of sensitiveErrors) {
          loggedArgs.length = 0;
          const boundary = new ErrorBoundary({});
          boundary.state = { hasError: true };
          boundary.componentDidCatch(item.err);

          const fallbackHtml = renderToStaticMarkup(boundary.render());
          assert.ok(fallbackHtml.includes('role="alert"'));
          assert.ok(fallbackHtml.includes('Something went wrong'));
          assert.ok(fallbackHtml.includes('Try Again'));
          assert.ok(fallbackHtml.includes('Reload Page'));
          assert.strictEqual(loggedArgs.length, 1);
          assert.strictEqual(loggedArgs[0], item.expectedLog);

          for (const secret of item.forbidden) {
            assert.ok(!fallbackHtml.includes(secret), `Fallback UI leaked secret: ${secret}`);
            assert.ok(!loggedArgs[0].includes(secret), `ErrorBoundary log leaked secret: ${secret}`);
          }
        }
      } finally {
        console.error = originalConsoleError;
      }
    });

    await check('R2-04A: ErrorBoundary supports manual Try Again retry and route resetKey recovery', () => {
      let onResetCalled = false;
      const boundary = new ErrorBoundary({
        resetKey: '/review-dashboard',
        onReset: () => {
          onResetCalled = true;
        },
        children: React.createElement('p', null, 'Recovered Child'),
      });
      const stateUpdates = [];
      boundary.setState = (next) => {
        stateUpdates.push(next);
        boundary.state = { ...boundary.state, ...next };
      };
      boundary.state = { hasError: true };

      boundary.handleRetry();
      assert.strictEqual(boundary.state.hasError, false);
      assert.strictEqual(onResetCalled, true);

      const recoveredHtml = renderToStaticMarkup(boundary.render());
      assert.ok(recoveredHtml.includes('Recovered Child'));

      // Reset triggered automatically when resetKey changes
      boundary.state = { hasError: true };
      boundary.props = {
        ...boundary.props,
        resetKey: '/projects/demo',
      };
      boundary.componentDidUpdate({ resetKey: '/review-dashboard' });
      assert.strictEqual(boundary.state.hasError, false);
      assert.ok(stateUpdates.length >= 2);
    });

    // -------------------------------------------------------------------------
    // R2-04B: API Timeout, Signal Preservation & CSRF Handling
    // -------------------------------------------------------------------------
    const apiModule = await vite.ssrLoadModule('/src/services/api.js');
    const { apiRequest, DEFAULT_API_TIMEOUT_MS, setCsrfToken } = apiModule;

    await check('R2-04B: apiRequest aborts slow responses via bounded timeout with clean error', async () => {
      assert.ok(Number.isFinite(DEFAULT_API_TIMEOUT_MS) && DEFAULT_API_TIMEOUT_MS > 0);
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });

      try {
        await assert.rejects(
          () => apiRequest('/api/v1/health', { timeoutMs: 30 }),
          (err) => {
            assert.strictEqual(err.isTimeoutError, true);
            assert.strictEqual(err.isNetworkError, true);
            assert.strictEqual(err.status, 408);
            assert.ok(err.message.toLowerCase().includes('took too long'));
            return true;
          }
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    await check('R2-04B: apiRequest keeps timeout active through stalled response-body consumption', async () => {
      const originalFetch = globalThis.fetch;

      // Case 1: Headers arrive immediately, response.json() stalls beyond deadline (even without rejecting on abort)
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}),
      });

      try {
        await assert.rejects(
          () => apiRequest('/api/v1/projects', { timeoutMs: 35 }),
          (err) => {
            assert.strictEqual(err.isTimeoutError, true);
            assert.strictEqual(err.isNetworkError, true);
            assert.strictEqual(err.status, 408);
            return true;
          }
        );

        // Case 2: Headers arrive immediately, caller cancels via external AbortSignal during stalled response.json()
        const callerController = new AbortController();
        setTimeout(() => callerController.abort(), 20);
        await assert.rejects(
          () => apiRequest('/api/v1/projects', { signal: callerController.signal, timeoutMs: 500 }),
          (err) => err.name === 'AbortError' && !err.isTimeoutError
        );

        // Case 3: Non-OK JSON error response preserves status and message after body parses within timeout
        globalThis.fetch = async () =>
          new Response(JSON.stringify({ status: 'fail', message: 'Validation failure from server' }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          });

        await assert.rejects(
          () => apiRequest('/api/v1/projects', { timeoutMs: 500 }),
          (err) => err.status === 422 && err.message === 'Validation failure from server'
        );

        // Case 4: Non-JSON error body safely falls back to status message
        globalThis.fetch = async () =>
          new Response('Bad Gateway HTML', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          });

        await assert.rejects(
          () => apiRequest('/api/v1/projects', { timeoutMs: 500 }),
          (err) => err.status === 502 && err.message === 'Request failed with status 502'
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    await check('R2-04B: apiRequest preserves caller AbortSignal, listener cleanup, and CSRF token flow', async () => {
      const originalFetch = globalThis.fetch;

      // 1. Pre-aborted external signal rejects immediately without calling fetch
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls += 1;
        return new Response('{}');
      };

      try {
        const preAborted = new AbortController();
        preAborted.abort();
        await assert.rejects(
          () => apiRequest('/api/v1/projects', { signal: preAborted.signal }),
          (err) => err.name === 'AbortError' && !err.isTimeoutError
        );
        assert.strictEqual(fetchCalls, 0);

        // 2. Active external signal listener is removed after normal resolution + CSRF header/refresh intact
        setCsrfToken('csrf_test_before');
        const activeController = new AbortController();
        let added = 0;
        let removed = 0;
        const trackedSignal = {
          get aborted() {
            return activeController.signal.aborted;
          },
          get reason() {
            return activeController.signal.reason;
          },
          addEventListener(...args) {
            added += 1;
            return activeController.signal.addEventListener(...args);
          },
          removeEventListener(...args) {
            removed += 1;
            return activeController.signal.removeEventListener(...args);
          },
        };

        let capturedHeaders = null;
        let capturedCredentials = null;
        globalThis.fetch = async (_url, init) => {
          capturedHeaders = init.headers;
          capturedCredentials = init.credentials;
          return new Response(
            JSON.stringify({ status: 'success', data: { csrfToken: 'csrf_test_after' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        };

        await apiRequest('/api/v1/projects', {
          method: 'POST',
          body: JSON.stringify({ title: 'Demo' }),
          signal: trackedSignal,
        });

        assert.strictEqual(capturedCredentials, 'include');
        assert.strictEqual(capturedHeaders['x-csrf-token'], 'csrf_test_before');
        assert.strictEqual(apiModule.getCsrfToken(), 'csrf_test_after');
        assert.strictEqual(added, 1);
        assert.strictEqual(removed, 1);
      } finally {
        setCsrfToken(null);
        globalThis.fetch = originalFetch;
      }
    });

    // -------------------------------------------------------------------------
    // R2-04C: Cold-Start Retry & Idempotency Guards
    // -------------------------------------------------------------------------
    const { retryIdempotentRequest } = await vite.ssrLoadModule('/src/utils/retry.js');
    const { runSessionBootstrap } = await vite.ssrLoadModule('/src/context/sessionBootstrap.js');

    await check('R2-04C: Transient failures retry bounded times and recover cleanly', async () => {
      let attempts = 0;
      const retryEvents = [];

      const result = await retryIdempotentRequest(
        async () => {
          attempts += 1;
          if (attempts < 3) {
            const err = new Error('Service unavailable');
            err.status = 503;
            throw err;
          }
          return { ok: true };
        },
        {
          method: 'GET',
          maxRetries: 2,
          retryDelaysMs: [1, 1],
          onRetry: (info) => retryEvents.push(info),
        }
      );

      assert.deepStrictEqual(result, { ok: true });
      assert.strictEqual(attempts, 3);
      assert.strictEqual(retryEvents.length, 2);
      assert.deepStrictEqual(
        retryEvents.map((e) => e.attempt),
        [1, 2]
      );
    });

    await check('R2-04C: Non-idempotent mutations and permanent errors never retry', async () => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        let mutationCalls = 0;
        await assert.rejects(
          () =>
            retryIdempotentRequest(
              async () => {
                mutationCalls += 1;
                const err = new Error('Temporary outage');
                err.isNetworkError = true;
                throw err;
              },
              { method, maxRetries: 2, retryDelaysMs: [1, 1] }
            ),
          (err) => err.isNetworkError === true
        );
        assert.strictEqual(mutationCalls, 1, `Method ${method} must never retry`);
      }

      for (const status of [400, 401, 403, 404, 409, 422, 429, 500]) {
        let permCalls = 0;
        await assert.rejects(
          () =>
            retryIdempotentRequest(
              async () => {
                permCalls += 1;
                const err = new Error(`HTTP ${status}`);
                err.status = status;
                throw err;
              },
              { method: 'GET', maxRetries: 2, retryDelaysMs: [1, 1] }
            ),
          (err) => err.status === status
        );
        assert.strictEqual(permCalls, 1, `Status ${status} must never retry`);
      }
    });

    await check('R2-04C: Session bootstrap handles transient exhaustion, manual recovery, and 401 cleanly', async () => {
      const fastRetry = (fn, opts) => retryIdempotentRequest(fn, { ...opts, maxRetries: 2, retryDelaysMs: [1, 1] });
      const statusUpdates = [];
      let csrfCalls = 0;

      // 1. Transient exhaustion returns friendly outage error without retrying forever
      const exhausted = await runSessionBootstrap({
        fetchCsrf: async () => {
          csrfCalls += 1;
          const err = new Error('Cold start 503');
          err.status = 503;
          throw err;
        },
        fetchUser: async () => {
          throw new Error('Should not run after exhausted CSRF outage');
        },
        retryFn: fastRetry,
        onStatusUpdate: (msg) => statusUpdates.push(msg),
      });

      assert.strictEqual(csrfCalls, 3);
      assert.strictEqual(exhausted.user, null);
      assert.strictEqual(exhausted.isTransientFailure, true);
      assert.ok(exhausted.error.toLowerCase().includes('temporarily unavailable'));
      assert.ok(statusUpdates.length === 2);

      // 2. Manual retry recovery succeeds cleanly
      const recovered = await runSessionBootstrap({
        fetchCsrf: async () => 'csrf_ok',
        fetchUser: async () => ({ data: { user: { id: 'u1', role: 'student' } } }),
        retryFn: fastRetry,
      });
      assert.strictEqual(recovered.isTransientFailure, false);
      assert.strictEqual(recovered.error, null);
      assert.deepStrictEqual(recovered.user, { id: 'u1', role: 'student' });

      // 3. Expected 401 unauthenticated /me triggers zero retries and sets no error banner
      let me401Calls = 0;
      const loggedOut = await runSessionBootstrap({
        fetchCsrf: async () => 'csrf_ok',
        fetchUser: async () => {
          me401Calls += 1;
          const err = new Error('Authentication required');
          err.status = 401;
          throw err;
        },
        retryFn: fastRetry,
      });
      assert.strictEqual(me401Calls, 1);
      assert.strictEqual(loggedOut.user, null);
      assert.strictEqual(loggedOut.error, null);
      assert.strictEqual(loggedOut.isTransientFailure, false);
    });

    // -------------------------------------------------------------------------
    // R2-09: Code Splitting Build Verification & App Route Integrity
    // -------------------------------------------------------------------------
    await check('R2-09: Production build splits secondary routes into lazy chunks under 350 kB entry', () => {
      const assetsDir = path.join(frontendRoot, 'dist', 'assets');
      assert.ok(fs.existsSync(assetsDir), 'Expected frontend/dist/assets directory from Vite build');

      const assetFiles = fs.readdirSync(assetsDir);
      const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));
      const entryFiles = jsFiles.filter((f) => f.startsWith('index-'));
      assert.strictEqual(entryFiles.length, 1, 'Expected single main entry chunk');

      const entrySizeBytes = fs.statSync(path.join(assetsDir, entryFiles[0])).size;
      assert.ok(
        entrySizeBytes < 350 * 1024,
        `Expected main entry JS < 350 kB after splitting, got ${entrySizeBytes} bytes`
      );

      for (const expectedPrefix of [
        'AdminFacultyPage-',
        'SubmitProjectPage-',
        'ReviewDashboardPage-',
        'ProjectOverviewPage-',
        'ProjectVerificationPage-',
        'MySubmissionsPage-',
        'AccessManagementPage-',
        'MyAccessRequestsPage-',
        'PrivateDocumentsSection-',
        'LoginPage-',
        'SignupPage-',
        'ProfilePage-',
      ]) {
        assert.ok(
          jsFiles.some((f) => f.startsWith(expectedPrefix)),
          `Missing split chunk for ${expectedPrefix}`
        );
      }

      const appSource = fs.readFileSync(path.join(frontendRoot, 'src', 'App.jsx'), 'utf8');
      for (const routeToken of [
        '/login',
        '/signup',
        '/submit-project',
        '/my-submissions',
        '/review-dashboard',
        '/my-access-requests',
        '/access-requests',
        '/admin/faculty',
        '/profile',
        '/verify/qr/',
        '/projects/',
      ]) {
        assert.ok(appSource.includes(routeToken), `Missing preserved route ${routeToken}`);
      }
      assert.ok(appSource.includes('<ErrorBoundary'));
      assert.ok(appSource.includes('<Suspense fallback={<RouteLoadingFallback />}>'));
    });

    // -------------------------------------------------------------------------
    // Step 2A & Step 2B: Safari CSS Prefix & Approved-Origin Image CSP Guard
    // -------------------------------------------------------------------------
    await check('Step 2A: .breadcrumb-separator defines -webkit-user-select: none before user-select: none', () => {
      const css = fs.readFileSync(path.join(frontendRoot, 'src', 'index.css'), 'utf8');
      const blockMatch = css.match(/\.breadcrumb-separator\s*\{[^}]*\}/);
      assert.ok(blockMatch, 'Expected .breadcrumb-separator CSS rule');
      const block = blockMatch[0];
      const webkitIdx = block.indexOf('-webkit-user-select: none;');
      const stdIdx = block.indexOf('user-select: none;');
      assert.ok(webkitIdx !== -1 && stdIdx !== -1 && webkitIdx < stdIdx);
    });

    const { validateFlowchartImageUrl, isApprovedRenderableImageUrl } = await vite.ssrLoadModule(
      '/src/utils/imageUrlValidator.js'
    );

    await check('Step 2B: Flowchart image validator permits approved CSP origins and blocks SSRF/unapproved hosts', () => {
      const permitted = [
        'https://raw.githubusercontent.com/org/repo/main/diagram.png',
        'https://ec-lab-private-storage-2026.s3.ap-southeast-2.amazonaws.com/public/diagram.png',
        'https://ec-lab-backend-2rxn.onrender.com/api/v1/projects/123/qrcode?format=svg',
        '/images/smart-lab-icon.png',
      ];
      for (const url of permitted) {
        const res = validateFlowchartImageUrl(url, { currentOrigin: 'https://ec-lab-pydz.vercel.app' });
        assert.strictEqual(res.valid, true, `Expected permitted URL: ${url}`);
        assert.strictEqual(
          isApprovedRenderableImageUrl(url, 'https://ec-lab-pydz.vercel.app'),
          true,
          `Expected renderable URL: ${url}`
        );
      }

      const blocked = [
        'https://evil-tracker.example.com/pixel.png',
        'http://raw.githubusercontent.com/org/repo/main/diagram.png',
        'http://localhost:8080/internal.png',
        'https://127.0.0.1/internal.png',
        'https://169.254.169.254/latest/meta-data/',
        'https://10.0.0.8/secret.png',
        'https://192.168.1.5/router.png',
        'https://172.16.0.4/internal.png',
        'https://[::1]/loopback.png',
        'https://metadata.google.internal/computeMetadata/v1/',
        'https://user:pass@raw.githubusercontent.com/a.png',
        '//evil.example.com/protocol-relative.png',
        'javascript:alert(1)',
        'data:image/svg+xml,<svg/>',
      ];
      for (const url of blocked) {
        const res = validateFlowchartImageUrl(url, { currentOrigin: 'https://ec-lab-pydz.vercel.app' });
        assert.strictEqual(res.valid, false, `Expected blocked URL: ${url}`);
        assert.strictEqual(
          isApprovedRenderableImageUrl(url, 'https://ec-lab-pydz.vercel.app'),
          false,
          `Expected non-renderable URL: ${url}`
        );
      }
    });

    console.log(`\nALL PHASE 2B CHECKS PASSED (${passed} checks).`);
  } finally {
    await vite.close();
  }
}

run().catch((err) => {
  console.error('Phase 2B verification failed:', err);
  process.exit(1);
});

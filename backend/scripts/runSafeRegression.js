/**
 * EC LAB — Safe Unified Regression Test Runner
 *
 * Strictly executes ONLY audited SAFE tests and frontend static checks:
 * 1. testPhase7D2DCopyVerificationLink.js
 * 2. testPhase7D2DPrintableBadge.js
 * 3. testPhase7D2DStudentDashboardQR.js
 * 4. npm run lint --prefix frontend
 * 5. npm run build --prefix frontend -- --mode test
 *
 * Safety Guarantees:
 * - Hardcoded, immutable allowlist of exactly 3 approved SAFE tests.
 * - Zero MongoDB connections or database modifications.
 * - Zero AWS SDK, S3, IAM, or KMS calls.
 * - Zero execution of CONDITIONAL or DANGEROUS test scripts.
 * - Resolves all paths using absolute file URLs and process.execPath.
 * - Continues execution to report complete diagnostic results.
 * - Exits with code 0 ONLY if all tests and static checks pass.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

// -----------------------------------------------------------------------------
// 1. Path Resolution & Environment Anchors
// -----------------------------------------------------------------------------
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const scriptsDir = __dirname;
const projectRoot = path.resolve(scriptsDir, '../..');
const frontendDir = path.resolve(projectRoot, 'frontend');

// -----------------------------------------------------------------------------
// 2. Strict Hardcoded SAFE Allowlist
// -----------------------------------------------------------------------------
const APPROVED_SAFE_SCRIPTS = Object.freeze([
  'testPhase7D2DCopyVerificationLink.js',
  'testPhase7D2DPrintableBadge.js',
  'testPhase7D2DStudentDashboardQR.js',
]);

const FORBIDDEN_PATTERNS = Object.freeze([
  'testPhase7BPrivateStorage',
  'testPhase7B2RealAwsS3',
  'testPhase7D2CRealAwsKms',
  'testAuth',
  'testFacultyProjectReview',
  'testProjectSubmission',
  'testPublicProjectApi',
  'testPhase6EndToEndAudit',
  'testPhase7AAccessApi',
  'testPhase7CFrontendIntegration',
  'testPhase7D2AQRCode',
  'testPhase7D2BCrypto',
  'testPhase7D2CKeyManagement',
  'testPhase7D2DTagLifecycle',
  'testFrontendAuth',
  'testFrontendProjectApi',
]);

// -----------------------------------------------------------------------------
// 3. Safety Guard Validation
// -----------------------------------------------------------------------------
function assertSafetyGuards() {
  if (APPROVED_SAFE_SCRIPTS.length !== 3) {
    console.error('❌ SAFETY VIOLATION: Allowlist must contain exactly 3 approved SAFE scripts.');
    process.exit(1);
  }

  const expectedSet = new Set([
    'testPhase7D2DCopyVerificationLink.js',
    'testPhase7D2DPrintableBadge.js',
    'testPhase7D2DStudentDashboardQR.js',
  ]);

  for (const script of APPROVED_SAFE_SCRIPTS) {
    if (!expectedSet.has(script)) {
      console.error(`❌ SAFETY VIOLATION: Unauthorized script in allowlist: "${script}"`);
      process.exit(1);
    }
    for (const forbidden of FORBIDDEN_PATTERNS) {
      if (script.includes(forbidden)) {
        console.error(`❌ CRITICAL SECURITY ERROR: Forbidden script pattern matched: "${script}"`);
        process.exit(1);
      }
    }
  }
}

// -----------------------------------------------------------------------------
// 4. Execution Engine
// -----------------------------------------------------------------------------
function runNodeScript(scriptName) {
  const fullPath = path.resolve(scriptsDir, scriptName);
  console.log(`\n================================================================`);
  console.log(`RUNNING SAFE TEST: ${scriptName}`);
  console.log(`Target: ${fullPath}`);
  console.log(`================================================================`);

  const startTime = Date.now();
  const result = spawnSync(process.execPath, [fullPath], {
    cwd: scriptsDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'test',
    },
  });
  const durationMs = Date.now() - startTime;

  if (result.error) {
    console.error(`❌ Failed to spawn process for ${scriptName}:`, result.error.message);
    return {
      name: scriptName,
      type: 'safe_unit_test',
      passed: false,
      exitCode: result.status ?? 1,
      durationMs,
      error: result.error.message,
    };
  }

  const passed = result.status === 0;
  return {
    name: scriptName,
    type: 'safe_unit_test',
    passed,
    exitCode: result.status,
    durationMs,
  };
}

function runNpmCommand(args, label) {
  console.log(`\n================================================================`);
  console.log(`RUNNING STATIC CHECK: ${label}`);
  console.log(`Command: npm ${args.join(' ')} (cwd: ${projectRoot})`);
  console.log(`================================================================`);

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const startTime = Date.now();
  const result = spawnSync(npmCmd, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    env: process.env,
  });
  const durationMs = Date.now() - startTime;

  if (result.error) {
    console.error(`❌ Failed to execute npm command "${label}":`, result.error.message);
    return {
      name: label,
      type: 'frontend_static_check',
      passed: false,
      exitCode: result.status ?? 1,
      durationMs,
      error: result.error.message,
    };
  }

  const passed = result.status === 0;
  return {
    name: label,
    type: 'frontend_static_check',
    passed,
    exitCode: result.status,
    durationMs,
  };
}

// -----------------------------------------------------------------------------
// 5. Main Runner Routine
// -----------------------------------------------------------------------------
function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║        EC LAB — SAFE REGRESSION TEST RUNNER v1.0.0           ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log(`[Configuration] Project Root:   ${projectRoot}`);
  console.log(`[Configuration] Node Binary:    ${process.execPath}`);
  console.log(`[Configuration] Execution Mode: SAFE-ONLY (No DB, No Cloud)\n`);

  // Step 1: Pre-execution Safety Guard Check
  assertSafetyGuards();
  console.log('✅ Safety Guard: Approved SAFE allowlist verified (3 unit tests).');

  const results = [];

  // Step 2: Execute SAFE Unit / Security Tests
  for (const scriptName of APPROVED_SAFE_SCRIPTS) {
    const outcome = runNodeScript(scriptName);
    results.push(outcome);
  }

  // Step 3: Execute Frontend Static Checks
  const lintOutcome = runNpmCommand(['run', 'lint', '--prefix', 'frontend'], 'Frontend Lint (eslint .)');
  results.push(lintOutcome);

  const buildOutcome = runNpmCommand(
    ['run', 'build', '--prefix', 'frontend', '--', '--mode', 'test'],
    'Frontend Build (vite build --mode test)'
  );
  results.push(buildOutcome);

  // Step 4: Summary Report
  console.log('\n\n════════════════════════════════════════════════════════════════');
  console.log('                    EXECUTION SUMMARY');
  console.log('════════════════════════════════════════════════════════════════');

  let allPassed = true;
  for (const r of results) {
    const statusIcon = r.passed ? '✅ PASS' : '❌ FAIL';
    const exitText = r.exitCode !== null ? `(exit ${r.exitCode})` : '(error)';
    const durationText = `${r.durationMs}ms`;
    console.log(` ${statusIcon.padEnd(8)} | ${r.name.padEnd(42)} | ${exitText.padEnd(10)} | ${durationText}`);
    if (!r.passed) {
      allPassed = false;
    }
  }

  console.log('────────────────────────────────────────────────────────────────');
  const passedCount = results.filter((r) => r.passed).length;
  console.log(`Result: ${passedCount}/${results.length} stages passed.`);
  console.log(`Database / Cloud Operations: 0 (Strictly Isolated).`);
  console.log('════════════════════════════════════════════════════════════════\n');

  if (!allPassed) {
    console.error('❌ Safe regression runner completed with one or more failures.');
    process.exit(1);
  }

  console.log('✅ All safe regression tests and static checks passed successfully.');
  process.exit(0);
}

main();


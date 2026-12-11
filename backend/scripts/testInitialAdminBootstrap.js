/**
 * EC LAB — Phase 1: Isolated Initial Admin Provisioning Security Test Suite
 *
 * Isolation Guarantees:
 * - Strictly sets NODE_ENV='test' and never reads backend/.env or touches Atlas/production.
 * - Tests standalone rejection against ephemeral local DB on 127.0.0.1:27017 (`eclab_bootstrap_test_*_standalone`).
 * - Boots an ephemeral, strictly local (`127.0.0.1`) disposable single-node replica set (`mongod --replSet`)
 *   with an `os.tmpdir()` `--dbpath` to exercise the real `session.withTransaction()` execution path.
 * - Drops ephemeral DBs, stops the disposable `mongod`, and deletes temporary directories in `finally`.
 */

import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn, spawnSync } from 'child_process';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';

const bootstrapMod = await import('./bootstrapInitialAdmin.js');
const {
  BCRYPT_ROUNDS,
  LOCK_COLLECTION,
  LOCK_DOC_ID,
  LOCK_TTL_MS,
  parseCliArgs,
  classifyMongoUriTarget,
  resolveBootstrapRuntimeEnv,
  validateBootstrapDatabaseSafety,
  validateBootstrapInputs,
  detectTransactionSupport,
  provisionInitialAdmin,
} = bootstrapMod;
const { default: User } = await import('../src/models/User.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOOTSTRAP_CLI_PATH = path.resolve(__dirname, 'bootstrapInitialAdmin.js');

const RUN_ID = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const EPHEMERAL_RS_DB_NAME = `eclab_bootstrap_test_${RUN_ID}_rs`;
const EPHEMERAL_STANDALONE_DB_NAME = `eclab_bootstrap_test_${RUN_ID}_standalone`;
const EPHEMERAL_STANDALONE_URI = `mongodb://127.0.0.1:27017/${EPHEMERAL_STANDALONE_DB_NAME}`;

let totalAssertions = 0;
let passedAssertions = 0;

function assert(condition, message) {
  totalAssertions++;
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  passedAssertions++;
  console.log(`✅ PASS: ${message}`);
}

function assertThrowsCode(fn, expectedCode, message) {
  totalAssertions++;
  try {
    fn();
    console.error(`❌ FAIL: ${message} (did not throw)`);
    throw new Error(`Expected throw [${expectedCode}] for: ${message}`);
  } catch (err) {
    const allowed = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
    const matched = allowed.some(
      (code) => err.code === code || (err.message && err.message.includes(code))
    );
    if (matched) {
      passedAssertions++;
      console.log(`✅ PASS: ${message}`);
      return err;
    }
    console.error(`❌ FAIL: ${message} (got code=${err.code}, msg=${err.message})`);
    throw err;
  }
}

async function assertRejectsCode(promiseFn, expectedCode, message) {
  totalAssertions++;
  try {
    await promiseFn();
    console.error(`❌ FAIL: ${message} (resolved unexpectedly)`);
    throw new Error(`Expected rejection [${expectedCode}] for: ${message}`);
  } catch (err) {
    const allowed = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
    const matched = allowed.some(
      (code) => err.code === code || (err.message && err.message.includes(code))
    );
    if (matched) {
      passedAssertions++;
      console.log(`✅ PASS: ${message}`);
      return err;
    }
    console.error(`❌ FAIL: ${message} (got code=${err.code}, msg=${err.message})`);
    throw err;
  }
}

function validCandidate(overrides = {}) {
  return {
    name: 'Dr. Institutional Admin',
    email: 'Admin.One@ECLab.Edu',
    department: 'Administration',
    password: 'StrongPassword123',
    confirmPassword: 'StrongPassword123',
    ...overrides,
  };
}

function findFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 27029;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDisposableReplicaSet(dbDir) {
  const port = await findFreeLocalPort();
  const rsName = 'eclab_test_rs0';
  const child = spawn(
    'mongod',
    [
      '--replSet',
      rsName,
      '--port',
      String(port),
      '--bind_ip',
      '127.0.0.1',
      '--dbpath',
      dbDir,
      '--logpath',
      path.join(dbDir, 'mongod.log'),
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  );

  let earlyExitErr = null;
  let mongodStderr = '';
  child.stderr.on('data', (d) => {
    mongodStderr += d.toString('utf8');
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      earlyExitErr = new Error(`Disposable mongod exited early with code ${code}: ${mongodStderr}`);
    }
  });

  const adminClient = new mongoose.mongo.MongoClient(
    `mongodb://127.0.0.1:${port}/admin?directConnection=true`,
    { serverSelectionTimeoutMS: 1000, connectTimeoutMS: 1000 }
  );

  const deadline = Date.now() + 20_000;
  try {
    let connected = false;
    while (Date.now() < deadline) {
      if (earlyExitErr) throw earlyExitErr;
      try {
        await adminClient.connect();
        await adminClient.db('admin').command({ ping: 1 });
        connected = true;
        break;
      } catch {
        await sleep(200);
      }
    }
    if (!connected) {
      throw new Error('Timed out waiting for disposable local mongod to start');
    }

    try {
      await adminClient.db('admin').command({
        replSetInitiate: {
          _id: rsName,
          members: [{ _id: 0, host: `127.0.0.1:${port}` }],
        },
      });
    } catch (initErr) {
      if (!String(initErr.message).includes('already initialized')) {
        throw initErr;
      }
    }

    let isPrimary = false;
    while (Date.now() < deadline) {
      if (earlyExitErr) throw earlyExitErr;
      const hello = await adminClient.db('admin').command({ hello: 1 });
      if (
        hello?.isWritablePrimary &&
        hello?.setName === rsName &&
        typeof hello?.logicalSessionTimeoutMinutes === 'number' &&
        hello.logicalSessionTimeoutMinutes > 0
      ) {
        isPrimary = true;
        break;
      }
      await sleep(200);
    }

    if (!isPrimary) {
      throw new Error('Disposable local replica set did not elect a writable primary in time');
    }
  } finally {
    await adminClient.close().catch(() => {});
  }

  return {
    port,
    rsName,
    child,
    uri: `mongodb://127.0.0.1:${port}/${EPHEMERAL_RS_DB_NAME}?replicaSet=${rsName}`,
  };
}

async function stopDisposableReplicaSet(rsHandle) {
  if (!rsHandle?.child) return;
  const { child } = rsHandle;
  if (child.exitCode !== null || child.signalCode !== null) return;

  await new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already exited
      }
      resolve();
    }, 4000);

    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });

    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

async function resetEphemeralDb(uri) {
  // Use native MongoClient rather than mongoose.connect() so Mongoose autoIndex
  // cannot race asynchronously against dropDatabase() and leave an index stub behind.
  const client = new mongoose.mongo.MongoClient(uri);
  try {
    await client.connect();
    const dbName = client.db().databaseName;
    if (!dbName || !dbName.startsWith('eclab_bootstrap_test_')) {
      throw new Error(`Refusing to clear non-ephemeral DB: ${dbName || '<empty>'}`);
    }
    await client.db(dbName).dropDatabase();
  } finally {
    await client.close();
  }
}

function spawnChildBootstrapWorker(targetUri, email, name) {
  const inlineScript = `
    process.env.NODE_ENV = 'test';
    const { provisionInitialAdmin } = await import(${JSON.stringify(BOOTSTRAP_CLI_PATH)});
    try {
      const created = await provisionInitialAdmin({
        env: { NODE_ENV: 'test', MONGODB_URI: ${JSON.stringify(targetUri)} },
        getInputs: async () => ({
          name: ${JSON.stringify(name)},
          email: ${JSON.stringify(email)},
          department: 'Administration',
          password: 'StrongPassword123',
          confirmPassword: 'StrongPassword123',
        }),
        confirmAction: async () => true,
      });
      console.log(JSON.stringify({ ok: true, id: created.id, email: created.email }));
      process.exit(0);
    } catch (err) {
      console.error(JSON.stringify({ ok: false, code: err.code || 'ERR', message: err.message }));
      process.exit(1);
    }
  `;

  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', inlineScript],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { PATH: process.env.PATH, NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

async function runTests() {
  console.log('================================================================');
  console.log('EC LAB — Phase 1: Replica-Set Initial Admin Security Tests');
  console.log(`Ephemeral RS DB:         ${EPHEMERAL_RS_DB_NAME}`);
  console.log(`Ephemeral Standalone DB: ${EPHEMERAL_STANDALONE_DB_NAME}`);
  console.log('================================================================\n');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eclab-bootstrap-env-'));
  const rsDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eclab-bootstrap-rs-'));
  let rsHandle = null;

  try {
    // -------------------------------------------------------------------------
    // 1. Database Safety, Remote Authorization (F2) & CLI Argument Guards
    // -------------------------------------------------------------------------
    console.log('--- 1. Database Safety, Remote Auth (F2) & CLI Argument Guards ---');
    assertThrowsCode(
      () => parseCliArgs(['--force']),
      'FORBIDDEN_BYPASS_FLAG',
      'Rejects --force bypass flag'
    );
    assertThrowsCode(
      () => parseCliArgs(['-f']),
      'FORBIDDEN_BYPASS_FLAG',
      'Rejects -f bypass flag'
    );
    assertThrowsCode(
      () => parseCliArgs(['--password=Secret123']),
      'FORBIDDEN_PASSWORD_CLI_ARG',
      'Rejects --password CLI argument'
    );
    assertThrowsCode(
      () => parseCliArgs(['-p', 'Secret123']),
      'FORBIDDEN_PASSWORD_CLI_ARG',
      'Rejects -p CLI argument'
    );
    assertThrowsCode(
      () => parseCliArgs(['unexpected-arg']),
      'UNEXPECTED_CLI_ARGUMENT',
      'Rejects unexpected positional CLI arguments'
    );
    assertThrowsCode(
      () => validateBootstrapDatabaseSafety({ NODE_ENV: 'test' }),
      'MISSING_MONGODB_URI',
      'Rejects missing MONGODB_URI'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb+srv://user:secretpass@cluster0.abcde.mongodb.net/eclab',
        }),
      'ISOLATION VIOLATION',
      'Rejects remote Atlas SRV URI in test mode'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb+srv://user:secretpass@cluster0.abcde.mongodb.net/eclab_test',
          ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
          ECLAB_BOOTSTRAP_CONFIRM_PROD: 'true',
        }),
      'ISOLATION VIOLATION',
      'Test mode still rejects remote URIs even when auth/confirm env flags are set'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb://10.0.0.5:27017/eclab_test',
        }),
      'ISOLATION VIOLATION',
      'Rejects non-local MongoDB host in test mode'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/eclab',
        }),
      'TEST_DB_ISOLATION_VIOLATION',
      'Rejects prohibited DB name "eclab" in test mode'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/my_local_db',
        }),
      'TEST_DB_ISOLATION_VIOLATION',
      'Rejects test DB without explicit "test" in database name'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'development',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/eclab',
        }),
      'BOOTSTRAP_NOT_AUTHORIZED',
      'Refuses development execution without explicit ECLAB_BOOTSTRAP_AUTHORIZED=true'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'development',
          MONGODB_URI: 'mongodb+srv://user:secretpass@cluster0.abcde.mongodb.net/eclab',
          ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
        }),
      'PRODUCTION_CONFIRMATION_REQUIRED',
      'Rejects remote SRV URI in NODE_ENV=development without ECLAB_BOOTSTRAP_CONFIRM_PROD=true'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          MONGODB_URI: 'mongodb+srv://user:secretpass@cluster0.abcde.mongodb.net/eclab',
          ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
        }),
      'PRODUCTION_CONFIRMATION_REQUIRED',
      'Rejects remote SRV URI when NODE_ENV is unset without ECLAB_BOOTSTRAP_CONFIRM_PROD=true'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'development',
          MONGODB_URI: 'mongodb://user:secretpass@db.cluster.example.net:27017/eclab',
          ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
          ECLAB_BOOTSTRAP_CONFIRM_PROD: 'yes',
        }),
      'PRODUCTION_CONFIRMATION_REQUIRED',
      'Rejects remote standard URI with invalid ECLAB_BOOTSTRAP_CONFIRM_PROD value'
    );
    assertThrowsCode(
      () =>
        validateBootstrapDatabaseSafety({
          NODE_ENV: 'production',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/eclab',
          ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
        }),
      'PRODUCTION_CONFIRMATION_REQUIRED',
      'Refuses production execution without explicit ECLAB_BOOTSTRAP_CONFIRM_PROD=true'
    );
    assertThrowsCode(
      () => classifyMongoUriTarget('mongodb://0.0.0.0:27017/eclab'),
      'AMBIGUOUS_MONGODB_HOST',
      'Rejects wildcard 0.0.0.0 host by default'
    );
    assertThrowsCode(
      () => classifyMongoUriTarget('mongodb://unknownhost/eclab'),
      'AMBIGUOUS_MONGODB_HOST',
      'Rejects unrecognized single-label non-localhost host by default'
    );
    assertThrowsCode(
      () => classifyMongoUriTarget('mongodb:///eclab'),
      'AMBIGUOUS_MONGODB_HOST',
      'Rejects empty host authority by default'
    );

    const remoteAuthorizedCheck = validateBootstrapDatabaseSafety({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb+srv://user:secretpass@cluster0.abcde.mongodb.net/eclab',
      ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
      ECLAB_BOOTSTRAP_CONFIRM_PROD: 'true',
    });
    assert(
      remoteAuthorizedCheck.targetType === 'remote',
      'Classifies Atlas SRV URI as remote and allows only with both explicit flags'
    );

    const poisonedEnvPath = path.join(tempDir, '.env.poisoned');
    fs.writeFileSync(
      poisonedEnvPath,
      [
        'MONGODB_URI=mongodb://127.0.0.1:27017/eclab_dev',
        'ECLAB_BOOTSTRAP_AUTHORIZED=true',
        'ECLAB_BOOTSTRAP_CONFIRM_PROD=true',
        'UNRELATED_SECRET=should_never_be_loaded',
      ].join('\n')
    );
    const poisonedResolvedEnv = resolveBootstrapRuntimeEnv(
      { NODE_ENV: 'development' },
      poisonedEnvPath
    );
    assert(
      poisonedResolvedEnv.ECLAB_BOOTSTRAP_AUTHORIZED === undefined &&
        poisonedResolvedEnv.ECLAB_BOOTSTRAP_CONFIRM_PROD === undefined &&
        poisonedResolvedEnv.UNRELATED_SECRET === undefined,
      'resolveBootstrapRuntimeEnv never loads auth flags or unrelated secrets from .env'
    );
    assertThrowsCode(
      () => validateBootstrapDatabaseSafety(poisonedResolvedEnv),
      'ENV_FILE_AUTHORIZATION_FORBIDDEN',
      'Rejects execution when bootstrap authorization flags are present in .env'
    );

    const cleanEnvPath = path.join(tempDir, '.env.clean');
    fs.writeFileSync(
      cleanEnvPath,
      ['MONGODB_URI=mongodb://127.0.0.1:27017/eclab_dev', 'UNRELATED_SECRET=ignored'].join('\n')
    );
    const cleanResolvedEnv = resolveBootstrapRuntimeEnv(
      { NODE_ENV: 'development', ECLAB_BOOTSTRAP_AUTHORIZED: 'true' },
      cleanEnvPath
    );
    assert(
      cleanResolvedEnv.MONGODB_URI === 'mongodb://127.0.0.1:27017/eclab_dev' &&
        cleanResolvedEnv.UNRELATED_SECRET === undefined,
      'Loads strictly MONGODB_URI from clean .env without loading unrelated secrets'
    );

    const cliForceRes = spawnSync(process.execPath, [BOOTSTRAP_CLI_PATH, '--force'], {
      env: { ...process.env, NODE_ENV: 'test', MONGODB_URI: EPHEMERAL_STANDALONE_URI },
      encoding: 'utf8',
    });
    assert(cliForceRes.status !== 0, 'CLI process exits non-zero when --force flag is passed');

    const cliRemoteDevRes = spawnSync(process.execPath, [BOOTSTRAP_CLI_PATH], {
      env: {
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb+srv://user:SuperSecretCred@cluster0.abcde.mongodb.net/eclab',
        ECLAB_BOOTSTRAP_AUTHORIZED: 'true',
      },
      encoding: 'utf8',
    });
    assert(
      cliRemoteDevRes.status !== 0 &&
        !cliRemoteDevRes.stderr.includes('SuperSecretCred') &&
        !cliRemoteDevRes.stderr.includes('cluster0.abcde.mongodb.net'),
      'CLI process exits non-zero for unconfirmed remote URI and never leaks URI, creds, or hostname'
    );

    // -------------------------------------------------------------------------
    // 2. Connection Error Sanitization & Input Validation
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Connection Error Sanitization & Input Validation ---');
    const closedPort = await findFreeLocalPort();
    const connErr = await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: {
            NODE_ENV: 'test',
            MONGODB_URI: `mongodb://127.0.0.1:${closedPort}/eclab_bootstrap_test_${RUN_ID}_closed`,
          },
          getInputs: async () => validCandidate(),
          confirmAction: async () => true,
        }),
      'DATABASE_CONNECTION_FAILED',
      'Sanitizes MongoDB connection failures cleanly'
    );
    assert(
      !connErr.message.includes('127.0.0.1') &&
        !connErr.message.includes(String(closedPort)) &&
        !connErr.message.includes('MongoServerSelectionError'),
      'Sanitized connection error omits hostnames, ports, and raw driver error text'
    );

    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ name: ' ' })),
      'INVALID_NAME',
      'Rejects missing/blank name'
    );
    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ email: '' })),
      'INVALID_EMAIL',
      'Rejects missing email'
    );
    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ email: 'not-an-email' })),
      'INVALID_EMAIL',
      'Rejects malformed email'
    );
    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ department: '' })),
      'INVALID_DEPARTMENT',
      'Rejects empty department'
    );
    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ password: '' })),
      'MISSING_PASSWORD',
      'Rejects missing password'
    );
    assertThrowsCode(
      () => validateBootstrapInputs(validCandidate({ password: 'Ab1', confirmPassword: 'Ab1' })),
      'WEAK_PASSWORD',
      'Rejects short password (< 8 chars)'
    );
    assertThrowsCode(
      () =>
        validateBootstrapInputs(
          validCandidate({ password: 'lowercase123', confirmPassword: 'lowercase123' })
        ),
      'WEAK_PASSWORD',
      'Rejects password missing uppercase letter'
    );
    assertThrowsCode(
      () =>
        validateBootstrapInputs(
          validCandidate({ password: 'UPPERCASE123', confirmPassword: 'UPPERCASE123' })
        ),
      'WEAK_PASSWORD',
      'Rejects password missing lowercase letter'
    );
    assertThrowsCode(
      () =>
        validateBootstrapInputs(
          validCandidate({ password: 'NoDigitsPassword', confirmPassword: 'NoDigitsPassword' })
        ),
      'WEAK_PASSWORD',
      'Rejects password missing numeric digit'
    );
    assertThrowsCode(
      () =>
        validateBootstrapInputs(
          validCandidate({ confirmPassword: 'DifferentPassword123' })
        ),
      'PASSWORD_MISMATCH',
      'Rejects mismatched password confirmation'
    );

    // -------------------------------------------------------------------------
    // 3. Unknown & Standalone Topology Fail-Closed Enforcement
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Unknown & Standalone Topology Fail-Closed Checks ---');
    const nullTopo = await detectTransactionSupport(null);
    assert(
      nullTopo.supportsTransactions === false && nullTopo.topology === 'unknown',
      'Null database handle fails closed as unknown topology'
    );

    const errTopo = await detectTransactionSupport({
      admin: () => ({
        command: async () => {
          throw new Error('command failed');
        },
      }),
    });
    assert(
      errTopo.supportsTransactions === false && errTopo.topology === 'unknown',
      'Failed topology command fails closed as unknown topology'
    );

    const notPrimaryTopo = await detectTransactionSupport({
      admin: () => ({
        command: async () => ({
          setName: 'rs0',
          isWritablePrimary: false,
          logicalSessionTimeoutMinutes: 30,
        }),
      }),
    });
    assert(
      notPrimaryTopo.supportsTransactions === false &&
        notPrimaryTopo.topology === 'replica_set_not_ready',
      'Non-writable replica node fails closed as replica_set_not_ready'
    );

    await resetEphemeralDb(EPHEMERAL_STANDALONE_URI);
    let standaloneHashInvoked = false;
    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: { NODE_ENV: 'test', MONGODB_URI: EPHEMERAL_STANDALONE_URI },
          getInputs: async () => validCandidate(),
          confirmAction: async () => true,
          onBeforeHash: async () => {
            standaloneHashInvoked = true;
          },
        }),
      'REPLICA_SET_REQUIRED',
      'Rejects standalone MongoDB topology with REPLICA_SET_REQUIRED'
    );
    assert(
      standaloneHashInvoked === false,
      'Standalone topology is rejected BEFORE bcrypt hashing'
    );
    assert(
      mongoose.connection.readyState === 0,
      'MongoDB connection closes cleanly after REPLICA_SET_REQUIRED rejection'
    );

    await mongoose.connect(EPHEMERAL_STANDALONE_URI);
    try {
      const standaloneTopo = await detectTransactionSupport(mongoose.connection.db);
      assert(
        standaloneTopo.supportsTransactions === false && standaloneTopo.topology === 'standalone',
        'Standalone local test DB detected accurately as standalone'
      );
      const standaloneAdminCount = await User.countDocuments({ role: 'admin' });
      const standaloneLockCount = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .countDocuments({});
      assert(
        standaloneAdminCount === 0 && standaloneLockCount === 0,
        'Standalone rejection leaves zero Admin users and zero locks'
      );
    } finally {
      await mongoose.disconnect();
    }

    // -------------------------------------------------------------------------
    // 4. Boot Disposable Local Single-Node Replica Set for Real Tx Testing
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Disposable Local Replica-Set Startup & ACID Tx Tests ---');
    rsHandle = await startDisposableReplicaSet(rsDbDir);
    const rsTestEnv = { NODE_ENV: 'test', MONGODB_URI: rsHandle.uri };

    await resetEphemeralDb(rsHandle.uri);
    await mongoose.connect(rsHandle.uri);
    try {
      const rsTopo = await detectTransactionSupport(mongoose.connection.db);
      assert(
        rsTopo.supportsTransactions === true && rsTopo.topology === 'replica_set',
        'Disposable local replica set confirms real transaction support'
      );
    } finally {
      await mongoose.disconnect();
    }

    // Confirmation cancellation
    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () => validCandidate(),
          confirmAction: async () => false,
        }),
      'BOOTSTRAP_CANCELLED',
      'Aborts cleanly when operator cancels confirmation'
    );
    assert(
      mongoose.connection.readyState === 0,
      'MongoDB connection stays closed after confirmation cancellation'
    );

    // Mid-transaction failure leaves zero Admin and zero completed sentinel
    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () => validCandidate({ email: 'aborted.tx@eclab.edu' }),
          confirmAction: async () => true,
          onTransactionBeforeReturn: async () => {
            throw new Error('simulated_tx_abort');
          },
        }),
      'BOOTSTRAP_EXECUTION_FAILED',
      'Mid-transaction abort fails cleanly without crashing caller'
    );
    assert(mongoose.connection.readyState === 0, 'DB closed after mid-transaction abort');

    await mongoose.connect(rsHandle.uri);
    try {
      const abortedUsers = await User.countDocuments({ role: 'admin' });
      const abortedLocks = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .countDocuments({});
      assert(
        abortedUsers === 0 && abortedLocks === 0,
        'Aborted replica-set transaction rolls back Admin creation and leaves zero sentinel/lock'
      );
    } finally {
      await mongoose.disconnect();
    }

    // Successful creation via actual session.withTransaction()
    const prevGlobalMongoUri = process.env.MONGODB_URI;
    const createdAdmin = await provisionInitialAdmin({
      env: rsTestEnv,
      getInputs: async () => validCandidate(),
      confirmAction: async (summary) => {
        assert(summary.role === 'admin', 'Confirmation summary shows role: admin');
        assert(summary.email === 'admin.one@eclab.edu', 'Confirmation summary shows normalized email');
        assert(!('password' in summary), 'Confirmation summary never includes password');
        return true;
      },
    });

    assert(
      process.env.MONGODB_URI === prevGlobalMongoUri,
      'Global process.env.MONGODB_URI is never mutated by programmatic env overrides'
    );
    assert(createdAdmin.role === 'admin', 'Created account via transaction has role: admin');
    assert(createdAdmin.email === 'admin.one@eclab.edu', 'Email normalized to lowercase');
    assert(createdAdmin.name === 'Dr. Institutional Admin', 'Name preserved cleanly');
    assert(
      mongoose.connection.readyState === 0,
      'MongoDB connection is closed immediately after replica-set provisioning'
    );

    await mongoose.connect(rsHandle.uri);
    try {
      const defaultFetch = await User.findById(createdAdmin.id).lean();
      assert(defaultFetch && defaultFetch.passwordHash === undefined, 'Default query excludes passwordHash');
      assert(defaultFetch.isActive === true, 'Created initial Admin is active');

      const withHash = await User.findById(createdAdmin.id).select('+passwordHash').lean();
      assert(
        typeof withHash.passwordHash === 'string' && withHash.passwordHash !== 'StrongPassword123',
        'Stored passwordHash is hashed, never plaintext'
      );
      assert(
        bcrypt.getRounds(withHash.passwordHash) === BCRYPT_ROUNDS,
        `Password hash uses bcrypt cost factor ${BCRYPT_ROUNDS}`
      );
      const hashMatches = await bcrypt.compare('StrongPassword123', withHash.passwordHash);
      assert(hashMatches === true, 'bcrypt.compare validates operator password against stored hash');

      const completionSentinel = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .findOne({ _id: LOCK_DOC_ID });
      assert(
        completionSentinel?.status === 'completed' &&
          String(completionSentinel.adminUserId) === createdAdmin.id,
        'Completion sentinel committed atomically with completed status and adminUserId'
      );
    } finally {
      await mongoose.disconnect();
    }

    // Second provisioning rejected
    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () =>
            validCandidate({ email: 'second.admin@eclab.edu', name: 'Second Admin' }),
          confirmAction: async () => true,
        }),
      'ACTIVE_ADMIN_EXISTS',
      'Rejects creating a second Admin when an active Admin already exists'
    );
    assert(
      mongoose.connection.readyState === 0,
      'MongoDB connection is closed after ACTIVE_ADMIN_EXISTS failure'
    );

    // -------------------------------------------------------------------------
    // 5. Duplicate Email Rejection & Retry Recovery (Replica Set)
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Duplicate Email Rejection & Failure Lock Recovery ---');
    await resetEphemeralDb(rsHandle.uri);
    await mongoose.connect(rsHandle.uri);
    try {
      const studentHash = await bcrypt.hash('StudentPass123', BCRYPT_ROUNDS);
      await User.create({
        name: 'Existing Student',
        email: 'taken@eclab.edu',
        passwordHash: studentHash,
        role: 'student',
        department: 'Electronics & Communication Engineering',
      });
    } finally {
      await mongoose.disconnect();
    }

    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () => validCandidate({ email: 'TAKEN@ECLAB.EDU' }),
          confirmAction: async () => true,
        }),
      'DUPLICATE_EMAIL',
      'Rejects provisioning when email matches an existing account'
    );
    assert(
      mongoose.connection.readyState === 0,
      'MongoDB connection is closed after DUPLICATE_EMAIL failure'
    );

    await mongoose.connect(rsHandle.uri);
    try {
      const leftoverLock = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .findOne({ _id: LOCK_DOC_ID });
      assert(leftoverLock === null, 'Failed bootstrap cleans up lock without leaving completed sentinel');
    } finally {
      await mongoose.disconnect();
    }

    const recoveredAdmin = await provisionInitialAdmin({
      env: rsTestEnv,
      getInputs: async () => validCandidate({ email: 'recovery.admin@eclab.edu' }),
      confirmAction: async () => true,
    });
    assert(
      recoveredAdmin.role === 'admin' && recoveredAdmin.email === 'recovery.admin@eclab.edu',
      'Retry succeeds cleanly after a prior failed bootstrap attempt'
    );

    // -------------------------------------------------------------------------
    // 6. Lock Ownership, Expiry Recovery & Stale Writer Fencing Inside Tx
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Lock Ownership, Expiry Recovery & In-Tx Stale Fencing ---');

    // Active non-expired lock cannot be deleted by competing caller
    await resetEphemeralDb(rsHandle.uri);
    await mongoose.connect(rsHandle.uri);
    try {
      await mongoose.connection.db.collection(LOCK_COLLECTION).insertOne({
        _id: LOCK_DOC_ID,
        ownerToken: 'holder-owner-token-123',
        pid: 99999,
        status: 'in_progress',
        acquiredAt: new Date(),
      });
    } finally {
      await mongoose.disconnect();
    }

    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () => validCandidate({ email: 'challenger@eclab.edu' }),
          confirmAction: async () => true,
        }),
      'CONCURRENT_BOOTSTRAP_CONFLICT',
      'Blocks competing caller when non-expired active lock exists'
    );
    assert(mongoose.connection.readyState === 0, 'DB closed after active lock conflict');

    await mongoose.connect(rsHandle.uri);
    try {
      const preservedLock = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .findOne({ _id: LOCK_DOC_ID });
      assert(
        preservedLock && preservedLock.ownerToken === 'holder-owner-token-123',
        'Active non-expired lock remains untouched; competing process cannot delete another lock'
      );
    } finally {
      await mongoose.disconnect();
    }

    // Expired lock recovery via transaction
    await resetEphemeralDb(rsHandle.uri);
    await mongoose.connect(rsHandle.uri);
    try {
      await mongoose.connection.db.collection(LOCK_COLLECTION).insertOne({
        _id: LOCK_DOC_ID,
        ownerToken: 'crashed-proc-token',
        pid: 88888,
        status: 'in_progress',
        acquiredAt: new Date(Date.now() - LOCK_TTL_MS - 60_000),
      });
    } finally {
      await mongoose.disconnect();
    }

    const reclaimedAdmin = await provisionInitialAdmin({
      env: rsTestEnv,
      getInputs: async () => validCandidate({ email: 'reclaimed.admin@eclab.edu' }),
      confirmAction: async () => true,
    });
    assert(
      reclaimedAdmin.role === 'admin',
      'Reclaims expired lock from crashed process and commits Admin inside transaction'
    );

    // Stale process loses ownership prior to transaction commit -> aborted cleanly
    await resetEphemeralDb(rsHandle.uri);
    await assertRejectsCode(
      () =>
        provisionInitialAdmin({
          env: rsTestEnv,
          getInputs: async () => validCandidate({ email: 'stale.writer@eclab.edu' }),
          confirmAction: async () => true,
          onLockAcquired: async ({ ownerToken }) => {
            await mongoose.connection.db.collection(LOCK_COLLECTION).updateOne(
              { _id: LOCK_DOC_ID, ownerToken },
              {
                $set: {
                  ownerToken: 'newer-owner-token-xyz',
                  pid: 77777,
                  status: 'in_progress',
                  acquiredAt: new Date(),
                },
              }
            );
          },
        }),
      'LOCK_OWNERSHIP_LOST',
      'Stale process aborts transaction with LOCK_OWNERSHIP_LOST after losing ownership'
    );
    assert(mongoose.connection.readyState === 0, 'DB closed after LOCK_OWNERSHIP_LOST');

    await mongoose.connect(rsHandle.uri);
    try {
      const staleUserCount = await User.countDocuments({ role: 'admin' });
      const newerLock = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .findOne({ _id: LOCK_DOC_ID });
      assert(staleUserCount === 0, 'Stale process created zero Admin accounts');
      assert(
        newerLock && newerLock.ownerToken === 'newer-owner-token-xyz',
        'Stale process did not delete the newer owner lock on abort'
      );
    } finally {
      await mongoose.disconnect();
    }

    // -------------------------------------------------------------------------
    // 7. Concurrent Execution Across Separate OS Processes (Replica Set)
    // -------------------------------------------------------------------------
    console.log('\n--- 7. Cross-Process Concurrent Bootstrap on Replica Set ---');
    await resetEphemeralDb(rsHandle.uri);

    const [procA, procB] = await Promise.all([
      spawnChildBootstrapWorker(rsHandle.uri, 'process.a@eclab.edu', 'Process A Admin'),
      spawnChildBootstrapWorker(rsHandle.uri, 'process.b@eclab.edu', 'Process B Admin'),
    ]);

    const procSuccesses = [procA, procB].filter((p) => p.code === 0);
    const procFailures = [procA, procB].filter((p) => p.code !== 0);

    assert(procSuccesses.length === 1, 'Exactly 1 OS child process succeeded on replica set');
    assert(procFailures.length === 1, 'Exactly 1 OS child process failed cleanly on replica set');
    assert(
      procFailures[0].stderr.includes('CONCURRENT_BOOTSTRAP_CONFLICT') ||
        procFailures[0].stderr.includes('ACTIVE_ADMIN_EXISTS'),
      'Losing OS child process exited with structured concurrency/admin error'
    );

    await mongoose.connect(rsHandle.uri);
    try {
      const adminCount = await User.countDocuments({ role: 'admin' });
      const rsSentinel = await mongoose.connection.db
        .collection(LOCK_COLLECTION)
        .findOne({ _id: LOCK_DOC_ID });
      assert(
        adminCount === 1 && rsSentinel?.status === 'completed',
        'Replica set contains strictly 1 Admin user and 1 completed sentinel after contention'
      );
    } finally {
      await mongoose.disconnect();
    }

    // -------------------------------------------------------------------------
    // 8. F4: Safe Handling of Mongoose Disconnecting State (readyState === 3)
    // -------------------------------------------------------------------------
    console.log('\n--- 8. Mongoose Disconnecting State Handling (F4) ---');
    await resetEphemeralDb(rsHandle.uri);
    await mongoose.connect(rsHandle.uri);
    const pendingDisconnect = mongoose.disconnect(); // readyState === 3 immediately
    const postDisconnectAdmin = await provisionInitialAdmin({
      env: rsTestEnv,
      getInputs: async () => validCandidate({ email: 'state3.admin@eclab.edu' }),
      confirmAction: async () => true,
    });
    await pendingDisconnect;
    assert(
      postDisconnectAdmin.role === 'admin' && mongoose.connection.readyState === 0,
      'Safely waits for readyState === 3 disconnection, executes tx on replica set, and disconnects'
    );

    console.log('\n================================================================');
    console.log(`Initial Admin Bootstrap Test Summary: ${passedAssertions}/${totalAssertions} passed.`);
    console.log('================================================================');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    try {
      await resetEphemeralDb(EPHEMERAL_STANDALONE_URI);
    } catch (cleanupErr) {
      console.error('Warning: standalone ephemeral DB cleanup error:', cleanupErr.message);
    }
    if (rsHandle) {
      try {
        await resetEphemeralDb(rsHandle.uri);
      } catch (cleanupErr) {
        console.error('Warning: replica-set ephemeral DB cleanup error:', cleanupErr.message);
      }
      await stopDisposableReplicaSet(rsHandle);
    }
    fs.rmSync(rsDbDir, { recursive: true, force: true });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

runTests().catch((err) => {
  console.error('\n❌ Bootstrap Test Suite Failed:', err.message);
  process.exit(1);
});

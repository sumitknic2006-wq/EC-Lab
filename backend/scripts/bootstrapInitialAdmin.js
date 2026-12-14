/**
 * EC LAB — Phase 1: Secure One-Time Initial Admin Provisioning CLI
 *
 * Purpose:
 * - Creates the first authorized institutional administrator (`role: 'admin'`).
 * - Strictly fails closed if an active administrator already exists.
 * - Provides NO `--force`, `--bypass`, or CLI password flags.
 * - Uses hidden TTY password input so credentials never appear in shell history or process args.
 * - Eliminates lock-expiry races via lease fencing (`ownerToken` + TTL check), completion sentinel,
 *   and ACID MongoDB transactions on replica-set deployments (including Atlas).
 * - Never trusts authorization flags loaded from `.env`; enforces explicit confirmation on any remote URI.
 * - Never prints MongoDB URIs, credentials, session tokens, hostnames, or password hashes.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { validateTestMongoUri } from '../src/config/db.js';
import User from '../src/models/User.js';

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export const BCRYPT_ROUNDS = 12;
export const LOCK_COLLECTION = 'eclab_bootstrap_locks';
export const LOCK_DOC_ID = 'initial_admin_bootstrap';
export const LOCK_TTL_MS = 5 * 60 * 1000;
const REQUIRED_CONFIRMATION_PHRASE = 'PROVISION INITIAL ADMIN';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ENV_PATH = path.resolve(__dirname, '../.env');

const PROHIBITED_TEST_DB_NAMES = new Set([
  'ec-lab',
  'eclab',
  'ec-lab-production',
  'production',
  'prod',
  'admin',
  'local',
  'config',
]);

export class BootstrapError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BootstrapError';
    this.code = code;
  }
}

/**
 * Rejects unsafe or prohibited CLI arguments (`--force`, `--password`, `-p`, etc.).
 * Password input must never be supplied via command-line arguments.
 *
 * @param {string[]} argv
 */
export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  for (const arg of args) {
    if (typeof arg !== 'string') continue;
    const normalized = arg.toLowerCase();
    if (
      normalized === '--force' ||
      normalized === '-f' ||
      normalized === '--bypass' ||
      normalized.startsWith('--force=')
    ) {
      throw new BootstrapError(
        'FORBIDDEN_BYPASS_FLAG',
        'Bypass or --force flags are strictly prohibited by institutional security policy.'
      );
    }
    if (
      normalized === '-p' ||
      normalized === '--password' ||
      normalized.startsWith('--password=') ||
      normalized.startsWith('-p=') ||
      normalized.startsWith('--pass=')
    ) {
      throw new BootstrapError(
        'FORBIDDEN_PASSWORD_CLI_ARG',
        'Supplying passwords via command-line arguments is strictly prohibited. Use the secure interactive prompt.'
      );
    }
    throw new BootstrapError(
      'UNEXPECTED_CLI_ARGUMENT',
      `Unexpected CLI argument "${arg}". This command accepts no positional or flag arguments.`
    );
  }
  return {};
}

/**
 * Classifies a MongoDB URI as strictly `local` (`localhost` / `127.0.0.1` over `mongodb://`)
 * or `remote`, rejecting malformed, wildcard, socket, or ambiguous/unrecognized hosts by default.
 * Never includes the URI, credentials, or hostnames in thrown errors.
 *
 * @param {string} uri
 * @returns {{ targetType: 'local' | 'remote', isLocal: boolean, isSrv: boolean, dbNameNormalized: string }}
 */
export function classifyMongoUriTarget(uri) {
  if (!uri || typeof uri !== 'string' || !uri.trim()) {
    throw new BootstrapError(
      'MISSING_MONGODB_URI',
      'MONGODB_URI is required before running initial admin provisioning.'
    );
  }

  const trimmed = uri.trim();
  const isSrv = trimmed.startsWith('mongodb+srv://');
  const isStandard = trimmed.startsWith('mongodb://');

  if (!isSrv && !isStandard) {
    throw new BootstrapError(
      'INVALID_MONGODB_URI',
      'Invalid MongoDB URI protocol. URI must begin with "mongodb://" or "mongodb+srv://".'
    );
  }

  const withoutScheme = isSrv
    ? trimmed.slice('mongodb+srv://'.length)
    : trimmed.slice('mongodb://'.length);

  const queryIdx = withoutScheme.indexOf('?');
  const preQuery = queryIdx >= 0 ? withoutScheme.slice(0, queryIdx) : withoutScheme;
  const slashIdx = preQuery.indexOf('/');

  if (slashIdx < 0) {
    throw new BootstrapError(
      'AMBIGUOUS_MONGODB_HOST',
      'MONGODB_URI must include an explicit target database path.'
    );
  }

  const authority = preQuery.slice(0, slashIdx);
  const rawDbName = preQuery.slice(slashIdx + 1).trim();

  if (!rawDbName || rawDbName.includes('/')) {
    throw new BootstrapError(
      'AMBIGUOUS_MONGODB_HOST',
      'MONGODB_URI must specify a valid, unambiguous database name.'
    );
  }

  if (!authority || authority.includes('%2f') || authority.includes('%2F')) {
    throw new BootstrapError(
      'AMBIGUOUS_MONGODB_HOST',
      'Ambiguous or unsupported MongoDB host authority rejected.'
    );
  }

  const atIdx = authority.lastIndexOf('@');
  const hostsSegment = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
  if (!hostsSegment) {
    throw new BootstrapError(
      'AMBIGUOUS_MONGODB_HOST',
      'MONGODB_URI is missing a recognizable database host.'
    );
  }

  const hostEntries = hostsSegment.split(',');
  if (isSrv && hostEntries.length !== 1) {
    throw new BootstrapError(
      'INVALID_MONGODB_URI',
      'mongodb+srv:// URIs must specify a single SRV hostname.'
    );
  }

  const parsedHosts = hostEntries.map((entry) => {
    if (!entry || /\s/.test(entry)) {
      throw new BootstrapError(
        'AMBIGUOUS_MONGODB_HOST',
        'Ambiguous or malformed MongoDB host specification rejected.'
      );
    }

    if (entry.startsWith('[')) {
      throw new BootstrapError(
        'AMBIGUOUS_MONGODB_HOST',
        'Bracketed or IPv6 MongoDB host addresses are not permitted unless explicitly verified.'
      );
    }

    const colonCount = (entry.match(/:/g) || []).length;
    if (colonCount > 1) {
      throw new BootstrapError(
        'AMBIGUOUS_MONGODB_HOST',
        'Malformed MongoDB host and port specification rejected.'
      );
    }

    let hostname = entry;
    if (colonCount === 1) {
      const idx = entry.indexOf(':');
      hostname = entry.slice(0, idx);
      const portStr = entry.slice(idx + 1);
      if (isSrv) {
        throw new BootstrapError(
          'INVALID_MONGODB_URI',
          'mongodb+srv:// URIs must not include an explicit port.'
        );
      }
      if (!/^\d+$/.test(portStr)) {
        throw new BootstrapError('INVALID_MONGODB_URI', 'Invalid numeric MongoDB port.');
      }
      const port = Number.parseInt(portStr, 10);
      if (!Number.isFinite(port) || port <= 0 || port > 65535) {
        throw new BootstrapError(
          'INVALID_MONGODB_URI',
          'MongoDB port must be between 1 and 65535.'
        );
      }
    }

    const lowerHost = hostname.toLowerCase();
    if (!lowerHost || lowerHost === '0.0.0.0' || lowerHost.includes('*')) {
      throw new BootstrapError(
        'AMBIGUOUS_MONGODB_HOST',
        'Ambiguous wildcard or unspecified MongoDB host rejected.'
      );
    }

    const isExplicitLocal = lowerHost === 'localhost' || lowerHost === '127.0.0.1';
    if (!isExplicitLocal) {
      const isIpv4 =
        /^(\d{1,3}\.){3}\d{1,3}$/.test(lowerHost) &&
        lowerHost.split('.').every((octet) => Number(octet) >= 0 && Number(octet) <= 255);
      const isFqdn =
        lowerHost.length <= 253 &&
        lowerHost.includes('.') &&
        /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(lowerHost) &&
        !lowerHost.split('.').some((label) => label.startsWith('-') || label.endsWith('-'));

      if (!isIpv4 && !isFqdn) {
        throw new BootstrapError(
          'AMBIGUOUS_MONGODB_HOST',
          'Ambiguous or unrecognized MongoDB hostname rejected by default.'
        );
      }
    }

    return lowerHost;
  });

  const isLocal =
    isStandard &&
    parsedHosts.length === 1 &&
    (parsedHosts[0] === 'localhost' || parsedHosts[0] === '127.0.0.1');

  return {
    targetType: isLocal ? 'local' : 'remote',
    isLocal,
    isSrv,
    dbNameNormalized: rawDbName.toLowerCase(),
  };
}

/**
 * Loads strictly the database configuration (`MONGODB_URI`) from `.env` outside test mode,
 * ignoring and flagging any persisted bootstrap authorization env vars so `.env` can never
 * authorize privileged bootstrap execution. Does not mutate `process.env`.
 *
 * @param {NodeJS.ProcessEnv} [baseEnv=process.env]
 * @param {string|null} [envFilePath=DEFAULT_ENV_PATH]
 */
export function resolveBootstrapRuntimeEnv(
  baseEnv = process.env,
  envFilePath = DEFAULT_ENV_PATH
) {
  const nodeEnv = String(baseEnv.NODE_ENV || '').trim().toLowerCase();
  const resolved = { ...baseEnv };
  let envFileAuthFlagsDetected = false;

  if (nodeEnv !== 'test' && envFilePath && fs.existsSync(envFilePath)) {
    const parsed = dotenv.parse(fs.readFileSync(envFilePath, 'utf8'));

    if (
      (typeof parsed.ECLAB_BOOTSTRAP_AUTHORIZED === 'string' &&
        parsed.ECLAB_BOOTSTRAP_AUTHORIZED.trim() !== '') ||
      (typeof parsed.ECLAB_BOOTSTRAP_CONFIRM_PROD === 'string' &&
        parsed.ECLAB_BOOTSTRAP_CONFIRM_PROD.trim() !== '')
    ) {
      envFileAuthFlagsDetected = true;
    }

    // Load strictly MONGODB_URI if absent in caller runtime env; ignore unrelated .env keys and auth flags
    if ((!resolved.MONGODB_URI || !String(resolved.MONGODB_URI).trim()) && parsed.MONGODB_URI) {
      resolved.MONGODB_URI = parsed.MONGODB_URI;
    }
  }

  Object.defineProperty(resolved, '__envFileAuthFlagsDetected', {
    value: envFileAuthFlagsDetected,
    enumerable: false,
  });

  return resolved;
}

/**
 * Enforces explicit environment, host locality, and authorization safeguards before touching MongoDB.
 *
 * Rules:
 * - Never logs or includes the raw URI, hostnames, or credentials in error messages.
 * - Rejects any execution where bootstrap authorization flags originated from `.env`.
 * - In `NODE_ENV=test`: delegates to `validateTestMongoUri()` AND enforces `"test"` in DB name.
 * - Outside `test`: requires `ECLAB_BOOTSTRAP_AUTHORIZED=true` for every execution.
 * - Whenever `NODE_ENV=production` OR the target URI is remote (`!target.isLocal`),
 *   additionally requires explicit `ECLAB_BOOTSTRAP_CONFIRM_PROD=true`.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
export function validateBootstrapDatabaseSafety(env = process.env) {
  if (env?.__envFileAuthFlagsDetected) {
    throw new BootstrapError(
      'ENV_FILE_AUTHORIZATION_FORBIDDEN',
      'Bootstrap authorization flags must be supplied explicitly at runtime and never stored in .env.'
    );
  }

  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  const uri = env.MONGODB_URI;

  if (!uri || typeof uri !== 'string' || !uri.trim()) {
    throw new BootstrapError(
      'MISSING_MONGODB_URI',
      'MONGODB_URI is required before running initial admin provisioning.'
    );
  }

  const trimmedUri = uri.trim();

  if (nodeEnv === 'test') {
    try {
      validateTestMongoUri(trimmedUri);
    } catch (err) {
      throw new BootstrapError('TEST_DB_ISOLATION_VIOLATION', err.message);
    }
    const target = classifyMongoUriTarget(trimmedUri);

    if (!target.isLocal) {
      throw new BootstrapError(
        'TEST_DB_ISOLATION_VIOLATION',
        'In test mode, MONGODB_URI must strictly target localhost or 127.0.0.1.'
      );
    }

    if (
      PROHIBITED_TEST_DB_NAMES.has(target.dbNameNormalized) ||
      !target.dbNameNormalized.includes('test')
    ) {
      throw new BootstrapError(
        'TEST_DB_ISOLATION_VIOLATION',
        'In test mode, MONGODB_URI must target a local database whose name explicitly includes "test".'
      );
    }

    return { mode: 'test_isolated', nodeEnv, targetType: 'local' };
  }

  const target = classifyMongoUriTarget(trimmedUri);

  if (env.ECLAB_BOOTSTRAP_AUTHORIZED !== 'true') {
    throw new BootstrapError(
      'BOOTSTRAP_NOT_AUTHORIZED',
      'Refusing to connect: set ECLAB_BOOTSTRAP_AUTHORIZED=true explicitly for authorized institutional provisioning.'
    );
  }

  const requiresProdConfirm = nodeEnv === 'production' || !target.isLocal;
  if (requiresProdConfirm && env.ECLAB_BOOTSTRAP_CONFIRM_PROD !== 'true') {
    throw new BootstrapError(
      'PRODUCTION_CONFIRMATION_REQUIRED',
      'Refusing to connect to production or remote database without explicit ECLAB_BOOTSTRAP_CONFIRM_PROD=true.'
    );
  }

  return { mode: nodeEnv, nodeEnv, targetType: target.targetType };
}

/**
 * Validates initial Admin fields strictly matching User.js and authController.js policies.
 *
 * @param {Object} input
 * @returns {{ name: string, email: string, department: string, password: string }}
 */
export function validateBootstrapInputs({
  name,
  email,
  department,
  password,
  confirmPassword,
} = {}) {
  if (!name || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
    throw new BootstrapError(
      'INVALID_NAME',
      'Name is required and must be between 2 and 100 characters.'
    );
  }

  if (!email || typeof email !== 'string') {
    throw new BootstrapError('INVALID_EMAIL', 'Academic email is required.');
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    throw new BootstrapError('INVALID_EMAIL', 'Please provide a valid academic email address.');
  }

  if (
    !department ||
    typeof department !== 'string' ||
    !department.trim() ||
    department.trim().length > 120
  ) {
    throw new BootstrapError(
      'INVALID_DEPARTMENT',
      'Department is required and must not exceed 120 characters.'
    );
  }

  if (!password || typeof password !== 'string') {
    throw new BootstrapError('MISSING_PASSWORD', 'Password is required.');
  }

  if (password.length < 8 || password.length > 128) {
    throw new BootstrapError(
      'WEAK_PASSWORD',
      'Password must be between 8 and 128 characters.'
    );
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);

  if (!hasLower || !hasUpper || !hasNumber) {
    throw new BootstrapError(
      'WEAK_PASSWORD',
      'Password must include at least one uppercase letter, one lowercase letter, and one number.'
    );
  }

  if (confirmPassword !== undefined && password !== confirmPassword) {
    throw new BootstrapError('PASSWORD_MISMATCH', 'Password confirmation does not match.');
  }

  return {
    name: name.trim(),
    email: normalizedEmail,
    department: department.trim(),
    password,
  };
}

/**
 * Connects cleanly without mutating global `process.env` or leaking hostnames/driver internals.
 * Always enforces `validateTestMongoUri` in test mode and catches connection errors behind a
 * sanitized `DATABASE_CONNECTION_FAILED` `BootstrapError`.
 */
async function connectForBootstrap(env) {
  if (mongoose.connection.readyState === 3) {
    await new Promise((resolve) => {
      if (mongoose.connection.readyState === 0) {
        resolve();
        return;
      }
      mongoose.connection.once('disconnected', resolve);
      setTimeout(resolve, 2000).unref();
    });
  }

  if (mongoose.connection.readyState === 1) {
    return;
  }

  if (mongoose.connection.readyState === 2) {
    try {
      await mongoose.connection.asPromise();
      return;
    } catch {
      throw new BootstrapError(
        'DATABASE_CONNECTION_FAILED',
        'Unable to connect to the target MongoDB deployment. Verify network connectivity and replica-set availability.'
      );
    }
  }

  if (String(env.NODE_ENV || '').trim().toLowerCase() === 'test') {
    validateTestMongoUri(env.MONGODB_URI);
  }

  try {
    const connectOpts =
      String(env.NODE_ENV || '').trim().toLowerCase() === 'test'
        ? { serverSelectionTimeoutMS: 2000 }
        : {};
    await mongoose.connect(env.MONGODB_URI, connectOpts);
  } catch {
    throw new BootstrapError(
      'DATABASE_CONNECTION_FAILED',
      'Unable to connect to the target MongoDB deployment. Verify network connectivity, credentials, and replica-set availability.'
    );
  }
}

/**
 * Detects whether connected MongoDB deployment supports multi-document ACID transactions.
 * Only writable replica-set primaries and mongos routers with logical sessions return `supportsTransactions: true`.
 * Standalone, unknown, or non-ready topologies fail closed (`supportsTransactions: false`).
 */
export async function detectTransactionSupport(db) {
  if (!db) {
    return { supportsTransactions: false, topology: 'unknown' };
  }

  try {
    const hello = await db.admin().command({ hello: 1 });
    if (!hello || typeof hello !== 'object') {
      return { supportsTransactions: false, topology: 'unknown' };
    }

    const hasReplSetName =
      typeof hello.setName === 'string' && hello.setName.trim().length > 0;
    const isMongos = hello.msg === 'isdbgrid';
    const hasLogicalSessions =
      typeof hello.logicalSessionTimeoutMinutes === 'number' &&
      hello.logicalSessionTimeoutMinutes > 0;
    const isWritablePrimary = Boolean(hello.isWritablePrimary || hello.ismaster);

    if ((hasReplSetName || isMongos) && hasLogicalSessions && isWritablePrimary) {
      return {
        supportsTransactions: true,
        topology: isMongos ? 'mongos' : 'replica_set',
      };
    }

    if (hasReplSetName || isMongos) {
      return {
        supportsTransactions: false,
        topology: isMongos ? 'mongos_unavailable' : 'replica_set_not_ready',
      };
    }

    return { supportsTransactions: false, topology: 'standalone' };
  } catch {
    return { supportsTransactions: false, topology: 'unknown' };
  }
}

/**
 * Acquires an atomic lease document in MongoDB to serialize concurrent bootstrap runs.
 * Reclaims only non-completed locks older than `LOCK_TTL_MS`.
 */
async function acquireBootstrapLock(ownerToken) {
  const db = mongoose.connection.db;
  if (!db) {
    throw new BootstrapError('DB_NOT_CONNECTED', 'Database handle unavailable for lock acquisition.');
  }

  const locks = db.collection(LOCK_COLLECTION);
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - LOCK_TTL_MS);

  try {
    const lockDoc = await locks.findOneAndUpdate(
      {
        _id: LOCK_DOC_ID,
        status: { $ne: 'completed' },
        acquiredAt: { $lte: staleCutoff },
      },
      {
        $set: {
          ownerToken,
          pid: process.pid,
          status: 'in_progress',
          acquiredAt: now,
        },
        $unset: {
          committingAt: '',
          adminUserId: '',
          completedAt: '',
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
      }
    );

    if (!lockDoc || lockDoc.ownerToken !== ownerToken) {
      throw new BootstrapError(
        'CONCURRENT_BOOTSTRAP_CONFLICT',
        'Another initial admin bootstrap operation is currently in progress.'
      );
    }
  } catch (err) {
    if (err instanceof BootstrapError) {
      throw err;
    }
    if (err && (err.code === 11000 || String(err.message).includes('E11000'))) {
      const existingLock = await locks.findOne({ _id: LOCK_DOC_ID });
      if (existingLock?.status === 'completed') {
        const existingAdmin = await User.findOne({ role: 'admin', isActive: true })
          .select('_id')
          .lean();
        if (existingAdmin) {
          throw new BootstrapError(
            'ACTIVE_ADMIN_EXISTS',
            'An active administrator account already exists. Initial admin bootstrap is strictly one-time.'
          );
        }
        throw new BootstrapError(
          'BOOTSTRAP_ALREADY_COMPLETED',
          'Initial admin bootstrap sentinel is already marked completed.'
        );
      }

      throw new BootstrapError(
        'CONCURRENT_BOOTSTRAP_CONFLICT',
        'Another initial admin bootstrap operation is currently in progress.'
      );
    }
    throw err;
  }
}

/**
 * Releases only an uncompleted lock owned by `ownerToken`.
 */
async function releaseBootstrapLock(ownerToken) {
  try {
    const db = mongoose.connection.db;
    if (!db || mongoose.connection.readyState !== 1) return;
    await db.collection(LOCK_COLLECTION).deleteOne({
      _id: LOCK_DOC_ID,
      ownerToken,
      status: { $ne: 'completed' },
    });
  } catch {
    // Best-effort cleanup; stale lock TTL ensures eventual recovery
  }
}

/**
 * Commits initial Admin creation exclusively inside a MongoDB multi-document ACID transaction.
 * Fails closed (`REPLICA_SET_REQUIRED`) unless replica-set / mongos transaction support is verified.
 */
async function commitInitialAdminWithLock({
  ownerToken,
  validated,
  passwordHash,
  onTransactionBeforeReturn,
}) {
  const db = mongoose.connection.db;
  const { supportsTransactions, topology } = await detectTransactionSupport(db);

  if (!supportsTransactions) {
    throw new BootstrapError(
      'REPLICA_SET_REQUIRED',
      `Initial Admin provisioning requires a MongoDB replica set or mongos primary supporting multi-document ACID transactions (detected topology: ${topology}).`
    );
  }

  // Ensure User collection & unique/partial indexes exist prior to opening multi-doc transaction
  await User.init();

  const locks = db.collection(LOCK_COLLECTION);
  const session = await mongoose.connection.getClient().startSession();
  let createdAdminDoc = null;

  try {
    await session.withTransaction(async () => {
      const nowFence = new Date();
      const validCutoff = new Date(nowFence.getTime() - LOCK_TTL_MS);
      const fenced = await locks.findOneAndUpdate(
        {
          _id: LOCK_DOC_ID,
          ownerToken,
          status: 'in_progress',
          acquiredAt: { $gt: validCutoff },
        },
        {
          $set: { status: 'committing', committingAt: nowFence },
        },
        { session, returnDocument: 'after' }
      );

      if (!fenced || fenced.ownerToken !== ownerToken) {
        throw new BootstrapError(
          'LOCK_OWNERSHIP_LOST',
          'Bootstrap lock ownership expired or was lost prior to commit; transaction aborted.'
        );
      }

      const existingAdmin = await User.findOne({ role: 'admin', isActive: true })
        .session(session)
        .select('_id')
        .lean();
      if (existingAdmin) {
        throw new BootstrapError(
          'ACTIVE_ADMIN_EXISTS',
          'An active administrator account already exists. Initial admin bootstrap is strictly one-time.'
        );
      }

      const existingEmail = await User.findOne({ email: validated.email })
        .session(session)
        .select('_id')
        .lean();
      if (existingEmail) {
        throw new BootstrapError(
          'DUPLICATE_EMAIL',
          'An account with this email already exists.'
        );
      }

      const [created] = await User.create(
        [
          {
            name: validated.name,
            email: validated.email,
            passwordHash,
            role: 'admin',
            department: validated.department,
            isActive: true,
            isEmailVerified: false,
          },
        ],
        { session }
      );
      createdAdminDoc = created;

      const sentinelRes = await locks.updateOne(
        { _id: LOCK_DOC_ID, ownerToken, status: 'committing' },
        {
          $set: {
            status: 'completed',
            adminUserId: created._id,
            completedAt: new Date(),
          },
        },
        { session }
      );

      if (!sentinelRes || sentinelRes.matchedCount !== 1) {
        throw new BootstrapError(
          'LOCK_OWNERSHIP_LOST',
          'Failed to transition bootstrap completion sentinel under owned lease; transaction aborted.'
        );
      }

      if (typeof onTransactionBeforeReturn === 'function') {
        await onTransactionBeforeReturn({ session, createdAdmin: created });
      }
    });
  } finally {
    await session.endSession();
  }

  return createdAdminDoc;
}

let activeProvisions = 0;
const ownedTokensInProcess = new Set();

/**
 * Executes the core one-time initial Admin provisioning workflow.
 * Requires replica-set/mongos transaction support before lock acquisition, password hashing,
 * or Admin creation, and guarantees owned lock cleanup + disconnect on all failure paths.
 *
 * @param {Object} params
 * @param {Function} [params.getInputs]
 * @param {Function} [params.confirmAction]
 * @param {Function} [params.onBeforeHash] - Optional observer called immediately prior to bcrypt hashing
 * @param {Function} [params.onLockAcquired] - Optional lifecycle hook invoked after acquiring lease & hashing
 * @param {Function} [params.onTransactionBeforeReturn] - Optional hook inside transaction prior to commit
 * @param {NodeJS.ProcessEnv} [params.env=process.env]
 */
export async function provisionInitialAdmin({
  getInputs,
  confirmAction,
  onBeforeHash,
  onLockAcquired,
  onTransactionBeforeReturn,
  env = process.env,
} = {}) {
  let lockAcquired = false;
  const ownerToken = crypto.randomBytes(16).toString('hex');
  activeProvisions++;

  try {
    // 1. Validate database isolation & authorization guards before touching network
    validateBootstrapDatabaseSafety(env);

    // 2. Gather and validate operator input before touching MongoDB
    if (typeof getInputs !== 'function') {
      throw new BootstrapError('MISSING_INPUT_PROVIDER', 'Credential input provider is required.');
    }

    const rawInputs = await getInputs();
    const validated = validateBootstrapInputs(rawInputs);

    // 3. Explicit confirmation gate before database connection
    if (typeof confirmAction !== 'function') {
      throw new BootstrapError(
        'CONFIRMATION_REQUIRED',
        'Explicit operator confirmation handler is required.'
      );
    }

    const confirmed = await confirmAction({
      name: validated.name,
      email: validated.email,
      department: validated.department,
      role: 'admin',
    });

    if (!confirmed) {
      throw new BootstrapError(
        'BOOTSTRAP_CANCELLED',
        'Initial admin provisioning cancelled by operator.'
      );
    }

    // 4. Connect cleanly without mutating global process.env or printing hostnames
    await connectForBootstrap(env);

    // 5. Fail closed BEFORE locking, hashing, or user creation unless replica-set/mongos transactions exist
    const topologyInfo = await detectTransactionSupport(mongoose.connection.db);
    if (!topologyInfo.supportsTransactions) {
      throw new BootstrapError(
        'REPLICA_SET_REQUIRED',
        `Initial Admin provisioning requires a MongoDB replica set or mongos primary supporting multi-document ACID transactions (detected topology: ${topologyInfo.topology}).`
      );
    }

    // 6. Initialize indexes prior to multi-document transaction
    await User.init();

    // 7. Acquire concurrency lock
    await acquireBootstrapLock(ownerToken);
    lockAcquired = true;
    ownedTokensInProcess.add(ownerToken);

    // 8. Preliminary active-admin & duplicate-email validation prior to expensive hashing
    const preliminaryAdmin = await User.findOne({ role: 'admin', isActive: true })
      .select('_id')
      .lean();
    if (preliminaryAdmin) {
      throw new BootstrapError(
        'ACTIVE_ADMIN_EXISTS',
        'An active administrator account already exists. Initial admin bootstrap is strictly one-time.'
      );
    }

    const preliminaryEmail = await User.findOne({ email: validated.email })
      .select('_id')
      .lean();
    if (preliminaryEmail) {
      throw new BootstrapError(
        'DUPLICATE_EMAIL',
        'An account with this email already exists.'
      );
    }

    // 9. Hash password strictly with project bcrypt cost factor (12 rounds)
    if (typeof onBeforeHash === 'function') {
      await onBeforeHash();
    }
    const passwordHash = await bcrypt.hash(validated.password, BCRYPT_ROUNDS);

    if (typeof onLockAcquired === 'function') {
      await onLockAcquired({
        ownerToken,
        lockCollection: LOCK_COLLECTION,
        lockDocId: LOCK_DOC_ID,
      });
    }

    // 10. Commit exclusively via replica-set ACID transaction
    const adminUser = await commitInitialAdminWithLock({
      ownerToken,
      validated,
      passwordHash,
      onTransactionBeforeReturn,
    });

    return {
      id: String(adminUser._id),
      name: adminUser.name,
      email: adminUser.email,
      role: adminUser.role,
      department: adminUser.department,
      createdAt: adminUser.createdAt,
    };
  } catch (error) {
    if (error instanceof BootstrapError) {
      throw error;
    }
    if (String(error?.message || '').includes('[ISOLATION VIOLATION]')) {
      throw new BootstrapError('TEST_DB_ISOLATION_VIOLATION', error.message);
    }
    if (error?.code === 11000) {
      throw new BootstrapError(
        'DUPLICATE_EMAIL',
        'Account credentials conflict with an existing record.'
      );
    }
    throw new BootstrapError(
      'BOOTSTRAP_EXECUTION_FAILED',
      `Initial admin provisioning failed safely (${error?.name || 'Error'}).`
    );
  } finally {
    ownedTokensInProcess.delete(ownerToken);
    if (lockAcquired) {
      await releaseBootstrapLock(ownerToken);
    }
    activeProvisions = Math.max(0, activeProvisions - 1);
    if (activeProvisions === 0 && mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup
      }
    }
  }
}

/**
 * Interactive hidden prompt for password entry without echoing characters to stdout.
 */
function promptHidden(questionText) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    if (!stdin.isTTY) {
      reject(
        new BootstrapError(
          'NON_INTERACTIVE_STDIN',
          'Password entry requires an interactive TTY terminal so secrets are not exposed in process pipes or shell history.'
        )
      );
      return;
    }

    stdout.write(questionText);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let value = '';

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY) {
        stdin.setRawMode(Boolean(wasRaw));
      }
      stdin.pause();
    };

    const onData = (chunk) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new BootstrapError('BOOTSTRAP_CANCELLED', 'Aborted by operator interrupt.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

function createPromptHelper() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const ask = (question) =>
    new Promise((resolve) => {
      rl.question(question, (answer) => resolve(answer));
    });

  return {
    ask,
    close: () => rl.close(),
  };
}

let signalShutdownStarted = false;

function registerCliSignalHandlers() {
  const handleSignal = async (signal) => {
    if (signalShutdownStarted) return;
    signalShutdownStarted = true;

    try {
      if (process.stdin.isTTY && process.stdin.isRaw) {
        process.stdin.setRawMode(false);
      }
      for (const token of ownedTokensInProcess) {
        await releaseBootstrapLock(token);
      }
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
    } catch {
      // Best-effort cleanup; stale TTL covers crash fallback
    }

    console.error(`\n❌ Initial Admin Provisioning Interrupted (${signal}). Cleaned up safely.`);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

async function runCli() {
  registerCliSignalHandlers();

  console.log('\n============================================================');
  console.log('EC LAB — Institutional Initial Admin Provisioning (One-Time)');
  console.log('============================================================\n');

  try {
    // 1. Reject CLI passwords, --force, or unknown args before loading config
    parseCliArgs(process.argv.slice(2));

    // 2. Load strictly MONGODB_URI from .env (if unset) without trusting .env auth flags
    const runtimeEnv = resolveBootstrapRuntimeEnv(process.env, DEFAULT_ENV_PATH);

    // 3. Fail closed immediately if authorization/DB safety flags are absent or invalid
    validateBootstrapDatabaseSafety(runtimeEnv);

    const created = await provisionInitialAdmin({
      env: runtimeEnv,
      getInputs: async () => {
        const prompter = createPromptHelper();
        try {
          const name = await prompter.ask('Administrator Full Name: ');
          const email = await prompter.ask('Institutional Email: ');
          const departmentInput = await prompter.ask('Department [Administration]: ');
          const department = departmentInput.trim() || 'Administration';
          prompter.close();

          const password = await promptHidden(
            'Password (8-128 chars, upper/lower/number): '
          );
          const confirmPassword = await promptHidden('Confirm Password: ');

          return {
            name,
            email,
            department,
            password,
            confirmPassword,
          };
        } catch (err) {
          prompter.close();
          throw err;
        }
      },
      confirmAction: async (summary) => {
        console.log('\n--- Provisioning Summary (Review Carefully) ---');
        console.log(`  Name:       ${summary.name}`);
        console.log(`  Email:      ${summary.email}`);
        console.log(`  Department: ${summary.department}`);
        console.log(`  Role:       ${summary.role}`);
        console.log('-----------------------------------------------\n');

        const prompter = createPromptHelper();
        try {
          const answer = await prompter.ask(
            `Type "${REQUIRED_CONFIRMATION_PHRASE}" to create the initial admin: `
          );
          prompter.close();
          return answer.trim() === REQUIRED_CONFIRMATION_PHRASE;
        } catch (err) {
          prompter.close();
          throw err;
        }
      },
    });

    console.log('\n✅ Initial Administrator provisioned successfully.');
    console.log(`   ID:         ${created.id}`);
    console.log(`   Name:       ${created.name}`);
    console.log(`   Email:      ${created.email}`);
    console.log(`   Role:       ${created.role}`);
    console.log(`   Department: ${created.department}`);
    process.exit(0);
  } catch (err) {
    const code = err instanceof BootstrapError && err.code ? `[${err.code}] ` : '[BOOTSTRAP_ERROR] ';
    const safeMessage =
      err instanceof BootstrapError
        ? err.message
        : 'Initial admin provisioning terminated due to an unexpected error.';
    console.error(`\n❌ Initial Admin Provisioning Failed: ${code}${safeMessage}`);
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runCli();
}

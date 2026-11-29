/**
 * EC LAB — Automated Database Restoration Verification Harness (Phase 7C.1)
 *
 * Target Script: backend/scripts/testBackupRestoration.js
 * Execution Target: Local development / test environment with standalone MongoDB
 *
 * Strict Safety Invariants:
 * 1. ZERO cloud calls: No AWS, S3, KMS, or remote cloud connections.
 * 2. ZERO production database mutations: Prohibits connecting to MongoDB Atlas or mutating "eclab".
 * 3. STRICT loopback isolation: Binds exclusively to 127.0.0.1:27017.
 * 4. EPHEMERAL target database: Restores strictly into a uniquely generated database
 *    matching /^eclab_restore_[0-9]+_[0-9a-fA-F]{32}$/ (exactly 60 chars, conforming to MongoDB's 63-char namespace limit).
 * 5. IMMUTABILITY of backups: Never modifies, overwrites, renames, or deletes source archives.
 * 6. NO DESTRUCTIVE --drop: Pre-verifies target database absence; drops are strictly scoped.
 * 7. TOCTOU defense: Descriptor-based fstat() identity capture and pre/post validation.
 * 8. RELIABLE termination: Two-stage child process exit confirmation (SIGTERM -> SIGKILL -> close).
 * 9. CONCURRENCY serialization: Exclusive lockfile in ~/.ec-lab-backups/tmp/restore_harness.lock.
 * 10. PRESERVATION of orphans: Scans and reports orphaned verification databases without auto-deleting.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import mongoose from 'mongoose';

const execFileAsync = promisify(execFile);
const { MongoClient } = mongoose.mongo;

// =============================================================================
// 1. Standardized Exit Codes & Custom Error Types
// =============================================================================

export const EXIT_CODES = {
  SUCCESS: 0,
  ARCHIVE_NOT_FOUND: 10,
  GZIP_INTEGRITY_FAILED: 11,
  CHECKSUM_MISMATCH: 12,
  TARGET_DB_COLLISION: 20,
  PRECONDITION_FAILED: 21,
  RESTORE_PROCESS_FAILED: 22,
  ASSERTION_FAILED: 23,
  LOCKFILE_COLLISION: 24,
  CHILD_TERMINATION_FAILED: 25,
  CLEANUP_FAILED: 26,
  SIGINT: 130,
  SIGTERM: 143,
};

export class ArchiveNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArchiveNotFoundError';
    this.exitCode = EXIT_CODES.ARCHIVE_NOT_FOUND;
  }
}

export class GzipIntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GzipIntegrityError';
    this.exitCode = EXIT_CODES.GZIP_INTEGRITY_FAILED;
  }
}

export class ChecksumMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChecksumMismatchError';
    this.exitCode = EXIT_CODES.CHECKSUM_MISMATCH;
  }
}

export class TargetDbCollisionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TargetDbCollisionError';
    this.exitCode = EXIT_CODES.TARGET_DB_COLLISION;
  }
}

export class PreconditionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PreconditionError';
    this.exitCode = EXIT_CODES.PRECONDITION_FAILED;
  }
}

export class RestoreProcessError extends Error {
  constructor(message, stderr = '') {
    super(message);
    this.name = 'RestoreProcessError';
    this.exitCode = EXIT_CODES.RESTORE_PROCESS_FAILED;
    this.stderr = stderr;
  }
}

export class AssertionFailedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionFailedError';
    this.exitCode = EXIT_CODES.ASSERTION_FAILED;
  }
}

export class LockCollisionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockCollisionError';
    this.exitCode = EXIT_CODES.LOCKFILE_COLLISION;
  }
}

export class ChildTerminationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChildTerminationError';
    this.exitCode = EXIT_CODES.CHILD_TERMINATION_FAILED;
  }
}

// =============================================================================
// 2. Constants & Isolation Configurations
// =============================================================================

const LOCAL_MONGO_URI = 'mongodb://127.0.0.1:27017';
const MONGORESTORE_BIN = '/opt/homebrew/bin/mongorestore';
const GZIP_BIN = '/usr/bin/gzip';

const HOME_DIR = process.env.HOME || '/Users/sumitkumar';
const RAW_BACKUP_DIR = path.resolve(HOME_DIR, '.ec-lab-backups');

export const TARGET_DB_REGEX = /^eclab_restore_[0-9]+_[0-9a-fA-F]{32}$/;
export const ARCHIVE_FILENAME_REGEX = /^eclab-\d{4}-\d{2}-\d{2}-\d{6}\.archive\.gz$/;

export const PROHIBITED_DBS = new Set([
  'eclab',
  'ec-lab',
  'ec-lab-production',
  'production',
  'prod',
  'admin',
  'local',
  'config',
  'eclab_phase7b_test',
]);

// Model validation regexes strictly grounded in source code
const USER_EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/; // User.js:18
const TAG_IDENTIFIER_REGEX = /^[A-Z0-9_-]{5,64}$/;                           // HardwareTag.js:29
const TAG_UID_REGEX = /^[0-9A-F]{14}$/;                                     // HardwareTag.js:51
const ACADEMIC_YEAR_REGEX = /^\d{4}-\d{4}$/;                                // Project.js:127

const VALID_USER_ROLES = new Set(['student', 'faculty', 'admin']);           // User.js:31
const VALID_PROJECT_CATEGORIES = new Set([                                  // Project.js:185-192
  'Embedded Systems',
  'IoT & Smart Systems',
  'VLSI & Microelectronics',
  'Robotics & Automation',
  'Communication & Signal Processing',
  'Edge AI & Computer Vision',
  'Power Electronics & Renewable Energy',
  'Other',
]);
const VALID_PROJECT_STATUSES = new Set(['draft', 'submitted', 'under_review', 'approved', 'rejected']); // Project.js:250

// =============================================================================
// 3. Harness Module State
// =============================================================================

let activeRestoreChild = null;
let childExitPromise = null;
let activeTargetDbName = null;
let activeMongoClient = null;
let activeLockInfo = null; // { path, token, dev, ino }
let cleanupPromise = null;

// =============================================================================
// 4. Archive Path Resolution & TOCTOU Identity Capture
// =============================================================================

/**
 * Resolves the canonical realpath of the authorized backup directory.
 * Fails closed if the path does not exist, is not a directory, or is a symlink.
 */
export function resolveCanonicalBackupDirectory() {
  if (!fs.existsSync(RAW_BACKUP_DIR)) {
    throw new PreconditionError(`Backup directory does not exist: ${RAW_BACKUP_DIR}`);
  }
  const lstat = fs.lstatSync(RAW_BACKUP_DIR);
  if (lstat.isSymbolicLink()) {
    throw new PreconditionError(`Backup directory cannot be a symbolic link: ${RAW_BACKUP_DIR}`);
  }
  const realDir = fs.realpathSync(RAW_BACKUP_DIR);
  if (!fs.statSync(realDir).isDirectory()) {
    throw new PreconditionError(`Canonical backup directory is not a directory: ${realDir}`);
  }
  return realDir;
}

/**
 * Scans canonical backup directory and deterministically returns the newest archive
 * based on descending lexicographical timestamp sorting.
 */
export function selectNewestArchive(canonicalDir) {
  const entries = fs.readdirSync(canonicalDir, { withFileTypes: true });
  const matchingFiles = entries
    .filter((entry) => entry.isFile() && ARCHIVE_FILENAME_REGEX.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a)); // Descending timestamp sort

  if (matchingFiles.length === 0) {
    throw new ArchiveNotFoundError(`No valid backup archives matching ${ARCHIVE_FILENAME_REGEX} found in ${canonicalDir}`);
  }

  return path.resolve(canonicalDir, matchingFiles[0]);
}

/**
 * Validates candidate archive path with strict path.relative containment against canonical directory.
 * Rejects external paths, symlinks, directories, empty files, and invalid filenames.
 */
export function validateAndResolveArchivePath(rawInputPath, canonicalDir) {
  let candidatePath;

  if (!rawInputPath) {
    candidatePath = selectNewestArchive(canonicalDir);
  } else {
    // If input contains path separators or relative prefixes, resolve directly; otherwise resolve in backup dir
    if (rawInputPath.includes(path.sep) || rawInputPath.startsWith('.')) {
      candidatePath = path.resolve(rawInputPath);
    } else {
      candidatePath = path.resolve(canonicalDir, rawInputPath);
    }
  }

  // 1. Strict path.relative containment check against canonical backup directory
  const rel = path.relative(canonicalDir, candidatePath);
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') {
    throw new PreconditionError(
      `[SECURITY REJECTION] Candidate archive path "${candidatePath}" is outside authorized backup directory "${canonicalDir}"`
    );
  }

  // 2. Reject if candidate is a symbolic link
  if (fs.lstatSync(candidatePath).isSymbolicLink()) {
    throw new PreconditionError(`[SECURITY REJECTION] Archive cannot be a symbolic link: "${candidatePath}"`);
  }

  // 3. Resolve canonical realpath of the file and verify containment again
  const realFile = fs.realpathSync(candidatePath);
  const relReal = path.relative(canonicalDir, realFile);
  if (relReal.startsWith('..') || path.isAbsolute(relReal) || relReal === '') {
    throw new PreconditionError(
      `[SECURITY REJECTION] Resolved archive realpath "${realFile}" escapes authorized directory "${canonicalDir}"`
    );
  }

  // 4. Filename pattern enforcement
  const baseName = path.basename(realFile);
  if (!ARCHIVE_FILENAME_REGEX.test(baseName)) {
    throw new PreconditionError(`[VALIDATION REJECTION] Filename "${baseName}" does not match required pattern ${ARCHIVE_FILENAME_REGEX}`);
  }

  // 5. File type and non-empty checks
  const stat = fs.statSync(realFile);
  if (!stat.isFile()) {
    throw new PreconditionError(`[VALIDATION REJECTION] Target "${realFile}" is not a regular file.`);
  }
  if (stat.size === 0) {
    throw new PreconditionError(`[VALIDATION REJECTION] Archive "${realFile}" is 0 bytes (empty).`);
  }

  return realFile;
}

/**
 * Opens candidate archive strictly read-only with O_NOFOLLOW and captures fstat identity.
 * Fails closed if O_NOFOLLOW is unsupported on platform.
 */
export async function openArchiveDescriptorAndCaptureIdentity(canonicalPath) {
  if (typeof fs.constants.O_NOFOLLOW !== 'number') {
    throw new PreconditionError('[SECURITY FATAL] O_NOFOLLOW is not supported on this platform. Failing closed.');
  }

  const openFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
  let fd;
  try {
    fd = fs.openSync(canonicalPath, openFlags);
  } catch (err) {
    throw new PreconditionError(`Failed to open archive descriptor (O_RDONLY|O_NOFOLLOW): ${err.message}`);
  }

  const stat = fs.fstatSync(fd);
  const identity = {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };

  // Compute SHA-256 directly from the open descriptor stream
  let sha256;
  try {
    sha256 = await new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(null, { fd, autoClose: false, start: 0 });
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', (err) => reject(err));
    });
  } finally {
    fs.closeSync(fd);
  }

  return { identity, sha256 };
}

/**
 * Re-validates that archive on disk matches the descriptor-captured identity.
 * Note: External binaries reopen by pathname; this provides a best-effort guard against TOCTOU.
 */
export function assertArchiveIdentity(canonicalPath, expectedIdentity) {
  const currentStat = fs.statSync(canonicalPath);
  if (
    currentStat.dev !== expectedIdentity.dev ||
    currentStat.ino !== expectedIdentity.ino ||
    currentStat.size !== expectedIdentity.size ||
    currentStat.mtimeMs !== expectedIdentity.mtimeMs
  ) {
    throw new PreconditionError(
      `[CRITICAL TOCTOU FAULT] Archive identity altered during execution: ${canonicalPath} (dev/ino/size/mtime mismatch)`
    );
  }
}

// =============================================================================
// 5. Checksum Integrity & Advisory Provenance
// =============================================================================

/**
 * Evaluates calculated SHA-256 against companion checksum or backup.log records.
 * Local references are treated strictly as advisory provenance.
 */
export function checkAdvisoryChecksum(canonicalArchivePath, calculatedSha256, canonicalDir) {
  const archiveBase = path.basename(canonicalArchivePath);
  const companionPath = `${canonicalArchivePath}.sha256`;
  const logPath = path.resolve(canonicalDir, 'logs', 'backup.log');

  let expectedDigest = null;
  let referenceSource = null;

  // 1. Check companion .sha256 file
  if (fs.existsSync(companionPath)) {
    try {
      const content = fs.readFileSync(companionPath, 'utf8').trim();
      const match = content.match(/^[0-9a-fA-F]{64}/);
      if (match) {
        expectedDigest = match[0].toLowerCase();
        referenceSource = companionPath;
      }
    } catch (_err) {
      // Companion read error
    }
  }

  // 2. Check backup.log if companion not present
  if (!expectedDigest && fs.existsSync(logPath)) {
    try {
      const logContent = fs.readFileSync(logPath, 'utf8');
      const lines = logContent.split('\n').reverse(); // Search newest first
      for (const line of lines) {
        if (line.includes(archiveBase) && line.includes('"sha256":')) {
          const match = line.match(/"sha256"\s*:\s*"([0-9a-fA-F]{64})"/);
          if (match) {
            expectedDigest = match[1].toLowerCase();
            referenceSource = logPath;
            break;
          }
        }
      }
    } catch (_err) {
      // Log read error
    }
  }

  if (expectedDigest) {
    if (calculatedSha256.toLowerCase() !== expectedDigest) {
      throw new ChecksumMismatchError(
        `Calculated SHA-256 (${calculatedSha256}) does not match advisory reference (${expectedDigest}) from ${referenceSource}`
      );
    }
    return {
      status: 'CHECKSUM_MATCH_ADVISORY',
      digest: calculatedSha256,
      referenceSource,
    };
  }

  return {
    status: 'AUDIT_DIGEST_UNVERIFIED',
    digest: calculatedSha256,
    referenceSource: null,
  };
}

/**
 * Verifies gzip stream compression integrity via /usr/bin/gzip -t with a 60-second timeout.
 */
export async function verifyGzipIntegrity(canonicalArchivePath, expectedIdentity) {
  assertArchiveIdentity(canonicalArchivePath, expectedIdentity);

  if (!fs.existsSync(GZIP_BIN)) {
    throw new PreconditionError(`gzip binary not found at ${GZIP_BIN}`);
  }

  try {
    await execFileAsync(GZIP_BIN, ['-t', canonicalArchivePath], {
      timeout: 60000,
    });
  } catch (err) {
    throw new GzipIntegrityError(`gzip -t compression integrity check failed on ${canonicalArchivePath}: ${err.message}`);
  }

  assertArchiveIdentity(canonicalArchivePath, expectedIdentity);
}

// =============================================================================
// 6. Concurrency Serialization Lockfile
// =============================================================================

export function acquireConcurrencyLock(canonicalDir, targetDbName) {
  const tmpDir = path.resolve(canonicalDir, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });

  const lockPath = path.resolve(tmpDir, 'restore_harness.lock');
  const lockToken = crypto.randomBytes(16).toString('hex'); // 128-bit random token

  let lockFd;
  try {
    lockFd = fs.openSync(lockPath, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') {
      let existingInfo = 'unknown';
      try {
        existingInfo = fs.readFileSync(lockPath, 'utf8').trim();
      } catch (_readErr) {}
      throw new LockCollisionError(
        `Exclusive lockfile already exists: ${lockPath}\n` +
        `Another restoration harness may be running (lock content: ${existingInfo}).\n` +
        `Manual remediation: Check running processes (ps aux | grep mongorestore), then remove lock if stale.`
      );
    }
    throw new PreconditionError(`Failed to acquire concurrency lock: ${err.message}`);
  }

  const stat = fs.fstatSync(lockFd);
  const lockPayload = JSON.stringify({
    pid: process.pid,
    token: lockToken,
    targetDb: targetDbName,
    acquiredAt: new Date().toISOString(),
  });

  fs.writeSync(lockFd, lockPayload);
  fs.closeSync(lockFd);

  activeLockInfo = {
    path: lockPath,
    token: lockToken,
    dev: stat.dev,
    ino: stat.ino,
  };

  return activeLockInfo;
}

export function releaseConcurrencyLock() {
  if (!activeLockInfo) {
    return { released: true, reason: 'no_lock_held' };
  }

  const { path: lockPath, token, dev, ino } = activeLockInfo;

  if (!fs.existsSync(lockPath)) {
    activeLockInfo = null;
    return { released: false, error: 'lockfile_missing_on_disk' };
  }

  try {
    const currentStat = fs.statSync(lockPath);
    if (currentStat.dev !== dev || currentStat.ino !== ino) {
      return { released: false, error: 'lockfile_inode_mismatch_refusing_unlink' };
    }

    const content = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(content);
    if (parsed.token !== token) {
      return { released: false, error: 'lockfile_token_mismatch_refusing_unlink' };
    }

    fs.unlinkSync(lockPath);
    activeLockInfo = null;
    return { released: true };
  } catch (err) {
    return { released: false, error: err.message };
  }
}

// =============================================================================
// 7. Target Database Isolation & MongoDB Preconditions
// =============================================================================

export function generateTargetDbName() {
  const timestamp = Date.now();
  const randomHex = crypto.randomBytes(16).toString('hex'); // 128-bit random entropy = 32 hex chars
  // Format: eclab_restore_<timestamp>_<32-hex-chars> (exactly 60 chars, conforming to MongoDB's 63-char namespace limit)
  const dbName = `eclab_restore_${timestamp}_${randomHex}`;

  if (!TARGET_DB_REGEX.test(dbName)) {
    throw new PreconditionError(`Generated target database name failed regex invariant: ${dbName}`);
  }

  return dbName;
}

export async function assertMongoPreconditions(client, targetDbName) {
  if (!TARGET_DB_REGEX.test(targetDbName)) {
    throw new PreconditionError(`Target database name does not match required regex: ${targetDbName}`);
  }

  if (PROHIBITED_DBS.has(targetDbName)) {
    throw new PreconditionError(`Target database name "${targetDbName}" is in the prohibited database blocklist.`);
  }

  const adminDb = client.db().admin();
  const { databases } = await adminDb.listDatabases();

  // Audit existing orphaned verification databases without auto-deleting
  const orphans = databases
    .map((d) => d.name)
    .filter((name) => TARGET_DB_REGEX.test(name));

  if (orphans.length > 0) {
    console.warn(`[AUDIT WARNING] Detected ${orphans.length} orphaned verification database(s) from prior runs:`);
    orphans.forEach((name) => console.warn(`  - ${name}`));
    console.warn(`[AUDIT NOTICE] Orphaned databases are preserved for operator review. (Auto-delete is disabled)`);
  }

  // Pre-verification: Target database MUST NOT already exist
  const collision = databases.some((d) => d.name === targetDbName);
  if (collision) {
    throw new TargetDbCollisionError(`Target database "${targetDbName}" already exists on 127.0.0.1:27017! Failing closed.`);
  }
}

// =============================================================================
// 8. Restore Process & Child Termination Protocol
// =============================================================================

export function spawnRestoreChild(canonicalArchivePath, targetDbName, expectedIdentity) {
  assertArchiveIdentity(canonicalArchivePath, expectedIdentity);

  if (!fs.existsSync(MONGORESTORE_BIN)) {
    throw new PreconditionError(`mongorestore binary not found at ${MONGORESTORE_BIN}`);
  }
  fs.accessSync(MONGORESTORE_BIN, fs.constants.X_OK);

  // Exact approved argument array (without --drop, strictly bound to loopback)
  const restoreArgs = [
    '--host=127.0.0.1',
    '--port=27017',
    '--gzip',
    `--archive=${canonicalArchivePath}`,
    '--nsInclude=eclab.*',
    '--nsFrom=eclab.*',
    `--nsTo=${targetDbName}.*`,
  ];

  return new Promise((resolve, reject) => {
    let stderrOutput = '';

    const child = execFile(MONGORESTORE_BIN, restoreArgs, {
      timeout: 180000, // 3-minute execution timeout
      maxBuffer: 10 * 1024 * 1024,
    });

    activeRestoreChild = child;

    childExitPromise = new Promise((exitResolve) => {
      child.on('close', (code, signal) => {
        activeRestoreChild = null;
        exitResolve({ code, signal });
      });
    });

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderrOutput += chunk.toString();
      });
    }

    child.on('error', (err) => {
      activeRestoreChild = null;
      reject(new RestoreProcessError(`Failed to spawn mongorestore: ${err.message}`));
    });

    childExitPromise.then(({ code, signal }) => {
      // Re-verify identity after restore completes
      try {
        assertArchiveIdentity(canonicalArchivePath, expectedIdentity);
      } catch (toctouErr) {
        return reject(toctouErr);
      }

      if (code === 0) {
        resolve();
      } else {
        reject(new RestoreProcessError(`mongorestore exited with code ${code} (signal: ${signal})`, stderrOutput));
      }
    });
  });
}

/**
 * Two-stage process termination protocol: SIGTERM -> 4s wait -> SIGKILL -> 3s wait.
 * Never relies on child.killed; confirms exit strictly via OS close event.
 */
export async function ensureChildProcessTerminated() {
  if (!activeRestoreChild || !childExitPromise) {
    return true; // No active child process
  }

  const child = activeRestoreChild;
  const childPid = child.pid;

  // Step 1: Send SIGTERM
  try {
    process.kill(childPid, 'SIGTERM');
  } catch (err) {
    if (err.code === 'ESRCH') {
      activeRestoreChild = null;
      return true; // Already exited
    }
  }

  // Await close event up to 4000ms
  const termExited = await Promise.race([
    childExitPromise.then(() => true),
    new Promise((res) => setTimeout(() => res(false), 4000)),
  ]);

  if (termExited) {
    activeRestoreChild = null;
    return true;
  }

  // Step 2: Escalate to SIGKILL
  console.warn(`[WARN] Child PID ${childPid} did not exit on SIGTERM after 4s. Sending SIGKILL...`);
  try {
    process.kill(childPid, 'SIGKILL');
  } catch (err) {
    if (err.code === 'ESRCH') {
      activeRestoreChild = null;
      return true;
    }
  }

  // Await close event up to 3000ms
  const killExited = await Promise.race([
    childExitPromise.then(() => true),
    new Promise((res) => setTimeout(() => res(false), 3000)),
  ]);

  if (killExited) {
    activeRestoreChild = null;
    return true;
  }

  // Step 3: Unconfirmed termination state
  console.error(`[CRITICAL] Child PID ${childPid} termination unconfirmed after SIGKILL.`);
  return false;
}

// =============================================================================
// 9. Single-Flight Cleanup Architecture
// =============================================================================

/**
 * Sequenced teardown using a shared, memoized cleanup Promise.
 * Returns structured CleanupResult.
 */
export function performSingleFlightCleanup(reason = 'normal') {
  if (!cleanupPromise) {
    cleanupPromise = (async () => {
      const result = {
        success: true,
        childTerminated: false,
        databaseDropped: false,
        clientClosed: false,
        lockReleased: false,
        errors: [],
      };

      console.log(`[CLEANUP] Executing teardown sequence (trigger: ${reason})...`);

      // Stage 1: Confirm Child Process Termination
      const childDead = await ensureChildProcessTerminated();
      result.childTerminated = childDead;

      if (!childDead) {
        result.success = false;
        result.errors.push(
          'Child process termination unconfirmed. Prohibiting database drop to prevent storage corruption.'
        );
        console.error(`[SAFETY HALT] Database drop prohibited because child process did not confirm exit.`);
      } else {
        // Stage 2: Drop Ephemeral Target Database (ONLY if child confirmed dead and targetDb matches regex)
        if (activeMongoClient && activeTargetDbName) {
          if (!TARGET_DB_REGEX.test(activeTargetDbName)) {
            result.success = false;
            result.errors.push(`Target database "${activeTargetDbName}" does not match TARGET_DB_REGEX. Drop prohibited.`);
          } else {
            try {
              const adminDb = activeMongoClient.db().admin();
              const { databases } = await adminDb.listDatabases();
              if (databases.some((d) => d.name === activeTargetDbName)) {
                await activeMongoClient.db(activeTargetDbName).dropDatabase();
                result.databaseDropped = true;
                console.log(`[CLEANUP] Successfully dropped ephemeral verification database: ${activeTargetDbName}`);
              } else {
                result.databaseDropped = true; // DB was never created or already dropped
              }
            } catch (err) {
              result.success = false;
              result.errors.push(`Failed to drop database "${activeTargetDbName}": ${err.message}`);
              console.error(`[CLEANUP ERROR] Database drop failed: ${err.message}`);
            }
          }
        } else {
          result.databaseDropped = true;
        }
      }

      // Stage 3: Release Concurrency Lock
      try {
        const lockRes = releaseConcurrencyLock();
        result.lockReleased = lockRes.released;
        if (!lockRes.released && lockRes.error) {
          result.success = false;
          result.errors.push(`Lock release failed: ${lockRes.error}`);
          console.error(`[CLEANUP ERROR] Lock release failed: ${lockRes.error}`);
        } else if (lockRes.released) {
          console.log('[CLEANUP] Concurrency lock released.');
        }
      } catch (lockErr) {
        result.success = false;
        result.errors.push(`Lock release exception: ${lockErr.message}`);
      }

      // Stage 4: Close MongoDB Client
      if (activeMongoClient) {
        try {
          await activeMongoClient.close();
          result.clientClosed = true;
          activeMongoClient = null;
          console.log('[CLEANUP] MongoDB client closed cleanly.');
        } catch (closeErr) {
          result.success = false;
          result.clientClosed = false;
          result.errors.push(`MongoDB client close failed: ${closeErr.message}`);
        }
      } else {
        result.clientClosed = true;
      }

      return result;
    })();
  }
  return cleanupPromise;
}

// =============================================================================
// 10. Post-Restore Schema & Index Assertions
// =============================================================================

export async function verifyRestoredData(client, targetDbName) {
  const db = client.db(targetDbName);
  const collections = await db.listCollections().toArray();
  const collectionNames = new Set(collections.map((c) => c.name));

  console.log(`[VERIFY] Restored collections discovered (${collectionNames.size}):`, Array.from(collectionNames).join(', '));

  // --- 1. Mandatory Base Collections ---
  const mandatoryCollections = ['users', 'projects'];
  for (const col of mandatoryCollections) {
    if (!collectionNames.has(col)) {
      throw new AssertionFailedError(`Mandatory collection "${col}" is missing from restored database.`);
    }
  }

  // --- 2. Contextual Evolution Collections ---
  const contextualCollections = ['projectaccesses', 'hardwaretags', 'sessions'];
  for (const col of contextualCollections) {
    if (!collectionNames.has(col)) {
      console.log(`[INFO] Contextual collection "${col}" absent from restored namespace (consistent with historical archives).`);
    }
  }

  // --- 3. Collection Details & Assertions ---

  // A. USERS COLLECTION
  {
    const col = db.collection('users');
    const count = await col.countDocuments();
    if (!Number.isFinite(count) || count < 0) {
      throw new AssertionFailedError(`Invalid user document count: ${count}`);
    }
    console.log(`  ✓ users count: ${count}`);

    // Mandatory core index
    const indexes = await col.indexes();
    const hasEmailIndex = indexes.some((idx) => idx.key && idx.key.email === 1 && idx.unique === true);
    if (!hasEmailIndex) {
      throw new AssertionFailedError('Mandatory unique index on users.email is missing.');
    }
    console.log('  ✓ users.email unique index verified');

    // Conditional schema validation if documents exist
    if (count > 0) {
      const sample = await col.findOne({});
      if (!sample.name || typeof sample.name !== 'string' || sample.name.length > 100) {
        throw new AssertionFailedError('User sample failed name schema validation.');
      }
      if (!sample.email || !USER_EMAIL_REGEX.test(sample.email)) {
        throw new AssertionFailedError(`User sample email invalid: "${sample.email}"`);
      }
      if (!sample.role || !VALID_USER_ROLES.has(sample.role)) {
        throw new AssertionFailedError(`User sample role invalid: "${sample.role}"`);
      }
      if (typeof sample.isActive !== 'boolean') {
        throw new AssertionFailedError('User sample isActive must be boolean.');
      }
      console.log('  ✓ users document schema validation passed');
    }
  }

  // B. PROJECTS COLLECTION
  {
    const col = db.collection('projects');
    const count = await col.countDocuments();
    if (!Number.isFinite(count) || count < 0) {
      throw new AssertionFailedError(`Invalid project document count: ${count}`);
    }
    console.log(`  ✓ projects count: ${count}`);

    // Mandatory core index
    const indexes = await col.indexes();
    const hasSlugIndex = indexes.some((idx) => idx.key && idx.key.slug === 1 && idx.unique === true);
    if (!hasSlugIndex) {
      throw new AssertionFailedError('Mandatory unique index on projects.slug is missing.');
    }
    const hasQrIndex = indexes.some((idx) => idx.key && idx.key.qrCodeIdentifier === 1 && idx.unique === true);
    if (!hasQrIndex) {
      throw new AssertionFailedError('Mandatory unique index on projects.qrCodeIdentifier is missing.');
    }
    console.log('  ✓ projects unique indexes verified (slug, qrCodeIdentifier)');

    // Conditional schema validation if documents exist
    if (count > 0) {
      const sample = await col.findOne({});
      if (!sample.title || typeof sample.title !== 'string' || sample.title.length > 200) {
        throw new AssertionFailedError('Project sample failed title schema validation.');
      }
      if (!sample.slug || typeof sample.slug !== 'string') {
        throw new AssertionFailedError('Project sample failed slug schema validation.');
      }
      if (!sample.academicYear || !ACADEMIC_YEAR_REGEX.test(sample.academicYear)) {
        throw new AssertionFailedError(`Project sample invalid academicYear: "${sample.academicYear}"`);
      }
      if (typeof sample.semester !== 'number' || sample.semester < 1 || sample.semester > 8) {
        throw new AssertionFailedError(`Project sample invalid semester: ${sample.semester}`);
      }
      if (!sample.category || !VALID_PROJECT_CATEGORIES.has(sample.category)) {
        throw new AssertionFailedError(`Project sample invalid category: "${sample.category}"`);
      }
      if (!sample.status || !VALID_PROJECT_STATUSES.has(sample.status)) {
        throw new AssertionFailedError(`Project sample invalid status: "${sample.status}"`);
      }
      if (!sample.submittedBy) {
        throw new AssertionFailedError('Project sample missing submittedBy reference.');
      }
      console.log('  ✓ projects document schema validation passed');
    }
  }

  // C. SESSIONS COLLECTION (Contextual)
  if (collectionNames.has('sessions')) {
    const col = db.collection('sessions');
    const count = await col.countDocuments();
    if (!Number.isFinite(count) || count < 0) {
      throw new AssertionFailedError(`Invalid sessions document count: ${count}`);
    }
    console.log(`  ✓ sessions count: ${count}`);

    const indexes = await col.indexes();
    const hasExpiresIndex = indexes.some(
      (idx) => idx.key && idx.key.expires === 1 && idx.expireAfterSeconds === 0
    );
    if (hasExpiresIndex) {
      console.log('  ✓ sessions TTL index verified (expires: 1, expireAfterSeconds: 0)');
    }

    if (count > 0) {
      const sample = await col.findOne({});
      if (!sample._id || typeof sample._id !== 'string') {
        throw new AssertionFailedError('Session sample _id must be string.');
      }
      if (!sample.session || typeof sample.session !== 'string') {
        throw new AssertionFailedError('Session sample session data must be JSON string.');
      }
      try {
        JSON.parse(sample.session);
      } catch (_jsonErr) {
        throw new AssertionFailedError('Session sample session data is not valid JSON.');
      }
      console.log('  ✓ sessions document schema validation passed');
    }
  }

  // D. PROJECTACCESSES COLLECTION (Contextual)
  if (collectionNames.has('projectaccesses')) {
    const col = db.collection('projectaccesses');
    const count = await col.countDocuments();
    if (!Number.isFinite(count) || count < 0) {
      throw new AssertionFailedError(`Invalid projectaccesses document count: ${count}`);
    }
    console.log(`  ✓ projectaccesses count: ${count}`);

    if (count > 0) {
      const sample = await col.findOne({});
      if (!sample.project || !sample.user) {
        throw new AssertionFailedError('ProjectAccess sample missing project or user reference.');
      }
      if (!sample.purpose || typeof sample.purpose !== 'string') {
        throw new AssertionFailedError('ProjectAccess sample missing purpose string.');
      }
      console.log('  ✓ projectaccesses document schema validation passed');
    }
  }

  // E. HARDWARETAGS COLLECTION (Contextual)
  if (collectionNames.has('hardwaretags')) {
    const col = db.collection('hardwaretags');
    const count = await col.countDocuments();
    if (!Number.isFinite(count) || count < 0) {
      throw new AssertionFailedError(`Invalid hardwaretags document count: ${count}`);
    }
    console.log(`  ✓ hardwaretags count: ${count}`);

    if (count > 0) {
      const sample = await col.findOne({});
      if (!sample.tagIdentifier || !TAG_IDENTIFIER_REGEX.test(sample.tagIdentifier)) {
        throw new AssertionFailedError(`HardwareTag sample invalid tagIdentifier: "${sample.tagIdentifier}"`);
      }
      if (!sample.tagUid || !TAG_UID_REGEX.test(sample.tagUid)) {
        throw new AssertionFailedError(`HardwareTag sample invalid tagUid: "${sample.tagUid}"`);
      }
      if (typeof sample.isActive !== 'boolean') {
        throw new AssertionFailedError('HardwareTag sample isActive must be boolean.');
      }
      console.log('  ✓ hardwaretags document schema validation passed');
    }
  }
}

// =============================================================================
// 11. Main Orchestration & Signal Traps
// =============================================================================

export async function main() {
  console.log('================================================================');
  console.log('EC LAB — Automated Database Restoration Verification (Phase 7C.1)');
  console.log('================================================================');

  let exitCode = EXIT_CODES.SUCCESS;

  // Signal handlers for orderly teardown
  const handleSignal = async (signal) => {
    console.warn(`\n[SIGNAL] Received ${signal}. Initiating orderly teardown...`);
    const cleanupResult = await performSingleFlightCleanup(`signal_${signal}`);
    let code = signal === 'SIGINT' ? EXIT_CODES.SIGINT : EXIT_CODES.SIGTERM;
    if (!cleanupResult.childTerminated) {
      code = EXIT_CODES.CHILD_TERMINATION_FAILED;
    } else if (!cleanupResult.success) {
      code = EXIT_CODES.CLEANUP_FAILED;
    }
    process.exit(code);
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  try {
    // Step 1: Canonical Backup Directory Resolution
    console.log('\n[Stage 1] Resolving canonical backup directory...');
    const canonicalBackupDir = resolveCanonicalBackupDirectory();
    console.log(`  ✓ Canonical backup directory: ${canonicalBackupDir}`);

    // Step 2: Archive Selection & Path Containment Validation
    console.log('\n[Stage 2] Selecting and validating backup archive...');
    const rawArchiveOverride =
      process.argv.find((arg) => arg.startsWith('--archive='))?.split('=')[1] ||
      process.env.ECLAB_RESTORE_ARCHIVE;

    const canonicalArchivePath = validateAndResolveArchivePath(rawArchiveOverride, canonicalBackupDir);
    console.log(`  ✓ Selected archive: ${canonicalArchivePath}`);

    // Step 3: TOCTOU Identity Capture & SHA-256 Computation via Descriptor
    console.log('\n[Stage 3] Capturing archive descriptor identity & computing SHA-256...');
    const { identity: archiveIdentity, sha256: calculatedSha256 } =
      await openArchiveDescriptorAndCaptureIdentity(canonicalArchivePath);
    console.log(`  ✓ Archive size: ${archiveIdentity.size} bytes (ino: ${archiveIdentity.ino})`);
    console.log(`  ✓ Calculated SHA-256: ${calculatedSha256}`);

    // Step 4: Checksum Integrity & Advisory Provenance Check
    console.log('\n[Stage 4] Checking advisory checksum provenance...');
    const checksumResult = checkAdvisoryChecksum(canonicalArchivePath, calculatedSha256, canonicalBackupDir);
    if (checksumResult.status === 'CHECKSUM_MATCH_ADVISORY') {
      console.log(`  ✓ Checksum verified against advisory reference: ${checksumResult.referenceSource}`);
    } else {
      console.log(`  ℹ Status: AUDIT_DIGEST_UNVERIFIED (No trusted advisory companion digest; hash logged for audit)`);
    }

    // Step 5: Gzip Compression Integrity Validation
    console.log('\n[Stage 5] Validating gzip stream integrity (/usr/bin/gzip -t)...');
    await verifyGzipIntegrity(canonicalArchivePath, archiveIdentity);
    console.log('  ✓ Archive passed gzip compression stream validation');

    // Step 6: Target Database Isolation & Generation
    console.log('\n[Stage 6] Generating unique ephemeral target database name...');
    activeTargetDbName = generateTargetDbName();
    console.log(`  ✓ Ephemeral target database: ${activeTargetDbName}`);

    // Step 7: Concurrency Lock Acquisition
    console.log('\n[Stage 7] Acquiring concurrency serialization lock...');
    acquireConcurrencyLock(canonicalBackupDir, activeTargetDbName);
    console.log(`  ✓ Concurrency lock acquired (PID: ${process.pid})`);

    // Step 8: MongoDB Local Connection & Preconditions
    console.log('\n[Stage 8] Connecting to local MongoDB and checking preconditions...');
    activeMongoClient = new MongoClient(LOCAL_MONGO_URI, {
      directConnection: true,
      serverSelectionTimeoutMS: 5000,
    });
    await activeMongoClient.connect();
    console.log(`  ✓ Connected to local loopback (${LOCAL_MONGO_URI})`);

    await assertMongoPreconditions(activeMongoClient, activeTargetDbName);
    console.log('  ✓ Preconditions verified (target DB absent, blocklist verified)');

    // Step 9: Restore Execution
    console.log('\n[Stage 9] Executing mongorestore into ephemeral namespace...');
    console.log(`  Executing: ${MONGORESTORE_BIN} --host=127.0.0.1 --port=27017 --gzip --archive=<file> --nsInclude=eclab.* --nsFrom=eclab.* --nsTo=${activeTargetDbName}.*`);
    await spawnRestoreChild(canonicalArchivePath, activeTargetDbName, archiveIdentity);
    console.log('  ✓ mongorestore completed successfully');

    // Step 10: Post-Restore Schema, Count & Index Assertions
    console.log('\n[Stage 10] Executing post-restore data & index verification...');
    await verifyRestoredData(activeMongoClient, activeTargetDbName);
    console.log('  ✓ All post-restore assertions passed successfully');

  } catch (err) {
    console.error(`\n[FATAL ERROR] ${err.name}: ${err.message}`);
    if (err.stderr) {
      console.error(`mongorestore stderr output:\n${err.stderr}`);
    }

    if (err instanceof ArchiveNotFoundError) exitCode = EXIT_CODES.ARCHIVE_NOT_FOUND;
    else if (err instanceof GzipIntegrityError) exitCode = EXIT_CODES.GZIP_INTEGRITY_FAILED;
    else if (err instanceof ChecksumMismatchError) exitCode = EXIT_CODES.CHECKSUM_MISMATCH;
    else if (err instanceof TargetDbCollisionError) exitCode = EXIT_CODES.TARGET_DB_COLLISION;
    else if (err instanceof PreconditionError) exitCode = EXIT_CODES.PRECONDITION_FAILED;
    else if (err instanceof RestoreProcessError) exitCode = EXIT_CODES.RESTORE_PROCESS_FAILED;
    else if (err instanceof AssertionFailedError) exitCode = EXIT_CODES.ASSERTION_FAILED;
    else if (err instanceof LockCollisionError) exitCode = EXIT_CODES.LOCKFILE_COLLISION;
    else if (err instanceof ChildTerminationError) exitCode = EXIT_CODES.CHILD_TERMINATION_FAILED;
    else exitCode = 1;

  } finally {
    console.log('\n[Stage 11] Running single-flight cleanup sequence...');
    const cleanupResult = await performSingleFlightCleanup('main_completion');

    // Precedence rule: Child termination unconfirmed takes priority (25)
    if (!cleanupResult.childTerminated) {
      exitCode = EXIT_CODES.CHILD_TERMINATION_FAILED;
      console.error(`\n[FINAL EXIT] Exit code overridden to ${exitCode} (CHILD_TERMINATION_FAILED).`);
    } else if (!cleanupResult.success) {
      // Cleanup failure overrides success (26)
      if (exitCode === EXIT_CODES.SUCCESS) {
        exitCode = EXIT_CODES.CLEANUP_FAILED;
        console.error(`\n[FINAL EXIT] Exit code overridden to ${exitCode} (CLEANUP_FAILED).`);
      }
    }
  }

  console.log(`\n=== Verification Finished with Exit Code: ${exitCode} ===\n`);
  process.exit(exitCode);
}

// Self-execution guard
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}

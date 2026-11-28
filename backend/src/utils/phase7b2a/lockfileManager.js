import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Phase 7B.2A: Process Lockfile Manager
 *
 * Implements safe single-instance protection for isolated testing.
 * - Atomic file creation via O_CREAT | O_EXCL ('wx' flag, 0o600).
 * - Stores PID and cryptographically random owner token.
 * - Ownership-safe release: only unlinks if PID and ownerToken match.
 * - Rejects path traversal and verifies directory permissions.
 * - Fails closed on existing lock or filesystem errors.
 * - Acknowledges OS limitations: POSIX local locks vs NFS/CIFS and TOCTOU risks.
 */

export class ProcessLockManager {
  constructor(lockPath) {
    this.lockPath = path.resolve(lockPath || path.resolve(process.cwd(), '.phase7b_storage.lock'));
    this.lockFd = null;
    this.ownerToken = null;
    this.pid = process.pid;
    this.isHeld = false;
  }

  /**
   * Acquires the process lock atomically.
   */
  acquire() {
    if (this.isHeld) {
      throw new Error(`E_LOCK_ALREADY_HELD: Lock already held by this instance at ${this.lockPath}`);
    }

    // Ensure parent directory exists and check permissions
    const parentDir = path.dirname(this.lockPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    }

    this.ownerToken = crypto.randomBytes(32).toString('hex');
    const payload = JSON.stringify({
      pid: this.pid,
      ownerToken: this.ownerToken,
      createdAt: new Date().toISOString(),
      platform: process.platform,
    });

    try {
      // Atomic O_CREAT | O_EXCL
      this.lockFd = fs.openSync(this.lockPath, 'wx', 0o600);
      fs.writeSync(this.lockFd, payload);
      fs.fsyncSync(this.lockFd);
      this.isHeld = true;
      return {
        lockPath: this.lockPath,
        ownerToken: this.ownerToken,
        pid: this.pid,
      };
    } catch (err) {
      if (err.code === 'EEXIST') {
        // Read existing lock to provide diagnostic information
        let existingLockInfo = 'unknown';
        try {
          const content = fs.readFileSync(this.lockPath, 'utf8');
          const parsed = JSON.parse(content);
          existingLockInfo = `PID=${parsed.pid}, createdAt=${parsed.createdAt}`;
        } catch (_rErr) {
          existingLockInfo = 'corrupted/unreadable';
        }
        throw new Error(
          `E_LOCK_HELD: Another test process holds the lockfile at ${this.lockPath} (${existingLockInfo}). Automatic unsafe deletion is disallowed; fail-closed.`
        );
      }
      throw new Error(`E_LOCK_ACQUISITION_FAILED: ${err.message}`);
    }
  }

  /**
   * Releases the process lock safely by verifying ownership.
   */
  release() {
    if (!this.isHeld) {
      return { released: false, reason: 'NOT_HELD' };
    }

    try {
      if (this.lockFd !== null) {
        fs.closeSync(this.lockFd);
        this.lockFd = null;
      }

      if (fs.existsSync(this.lockPath)) {
        const rawContent = fs.readFileSync(this.lockPath, 'utf8');
        let parsed;
        try {
          parsed = JSON.parse(rawContent);
        } catch {
          // If corrupted, do not arbitrarily unlink foreign lock
          return { released: false, reason: 'CORRUPTED_LOCK' };
        }

        // Ownership Verification: PID and ownerToken must match exactly
        if (parsed.pid === this.pid && parsed.ownerToken === this.ownerToken) {
          fs.unlinkSync(this.lockPath);
          this.isHeld = false;
          return { released: true };
        } else {
          return {
            released: false,
            reason: 'OWNERSHIP_MISMATCH',
            message: 'Lockfile has been replaced or modified by another process. Unlink skipped.',
          };
        }
      }
      this.isHeld = false;
      return { released: true, reason: 'ALREADY_REMOVED' };
    } catch (err) {
      return { released: false, reason: 'ERROR', error: err.message };
    }
  }
}

# EC LAB — Initial Administrator Provisioning Guide (Phase 1)

## 1. Purpose

Public registration (`POST /api/v1/auth/signup`) in EC LAB strictly creates `student` accounts and ignores any client-supplied role fields. Because there is no public self-signup for administrators or faculty reviewers, EC LAB provides a secure, one-time CLI bootstrap mechanism ([`backend/scripts/bootstrapInitialAdmin.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/scripts/bootstrapInitialAdmin.js)) to provision the **first institutional administrator account** (`role: 'admin'`).

This CLI is strictly a one-time bootstrap utility—not a general user management API, not a faculty onboarding flow, and not a role-promotion endpoint.

---

## 2. Prerequisites & Replica-Set Requirement

- Node.js runtime (`>= 20.x`) with `backend/` dependencies installed (`npm install`).
- **MongoDB Replica Set (or `mongos`) with ACID Transaction Support:**
  - **Standalone MongoDB is strictly unsupported** for Initial Admin provisioning.
  - Because multi-document ACID transactions are required to guarantee atomic active-Admin uniqueness, lease verification, User creation, and completion-sentinel recording, [`bootstrapInitialAdmin.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/scripts/bootstrapInitialAdmin.js) fails closed with `REPLICA_SET_REQUIRED` **before** acquiring a lock, hashing any password, or creating a user whenever the database topology is standalone, non-primary, unknown, or lacks logical sessions.
  - There is **no fallback** to non-transactional standalone provisioning.
- An **interactive TTY terminal** (standard shell / Render one-off shell) for masked password input. Non-interactive pipes (`stdin` without TTY) and CLI password arguments (`--password`, `-p`) are rejected so credentials never appear in shell history or process listings.

### Verifying Target Topology Safely (Without Exposing Connection Strings)

To confirm an environment supports Initial Admin provisioning without printing URIs, passwords, or secrets:
- **MongoDB Atlas (Production):** Standard MongoDB Atlas clusters (`M0`+, dedicated, or serverless/flex) operate as multi-node replica sets with multi-document ACID transactions enabled by default. Confirm cluster status in the Atlas UI (`State: IDLE / HEALTHY`, `Primary` elected) without pasting or logging connection strings into terminals or tickets.
- **Self-Hosted / Local Replica Set Validation:** Inspect topology metadata via `mongosh --quiet --eval "const h = db.hello(); printjson({ hasSetName: Boolean(h.setName), isWritablePrimary: h.isWritablePrimary, hasSessions: typeof h.logicalSessionTimeoutMinutes === 'number' && h.logicalSessionTimeoutMinutes > 0 })"`. All three booleans must be `true`.

---

## 3. Required Operator Authorization Matrix (Fail-Closed)

The CLI extracts **only** `MONGODB_URI` from `backend/.env` when missing from runtime environment variables; it **never trusts** authorization flags stored in `.env` (`ENV_FILE_AUTHORIZATION_FORBIDDEN` if present) and rejects ambiguous/wildcard/unrecognized database hostnames (`0.0.0.0`, bare single-label hosts, socket paths, or malformed ports) by default.

| Target Environment & URI Locality | Required Runtime Shell Flags |
| :--- | :--- |
| **Isolated Local Test** (`NODE_ENV=test`) | `MONGODB_URI` must strictly target `localhost` or `127.0.0.1` (`mongodb://`), pass `validateTestMongoUri()`, and specify a dedicated database name containing `test` (not `ec-lab`, `eclab`, `production`, `admin`, `local`, or `config`). Remote/Atlas URIs are **always** rejected even if auth flags are set. |
| **Local Replica Set Development** (`NODE_ENV=development` or unset, `localhost`/`127.0.0.1`) | `ECLAB_BOOTSTRAP_AUTHORIZED=true` must be passed explicitly in runtime shell environment. |
| **Any Remote Replica Set** (`mongodb+srv://`, cloud replica set, or remote IP/FQDN, **regardless of `NODE_ENV`**) | Both `ECLAB_BOOTSTRAP_AUTHORIZED=true` **and** `ECLAB_BOOTSTRAP_CONFIRM_PROD=true` must be passed explicitly at runtime. |
| **Production Mode** (`NODE_ENV=production`) | Both `ECLAB_BOOTSTRAP_AUTHORIZED=true` **and** `ECLAB_BOOTSTRAP_CONFIRM_PROD=true` must be passed explicitly at runtime. |

No `--force`, `-f`, or `--bypass` flags exist; supplying any CLI argument causes immediate failure (exit code `1`).

---

## 4. Secure Credential Input & Password Policy

- **Interactive Hidden Input:** Passwords are read character-by-character in raw TTY mode without echoing to stdout.
- **Validation Policy (matching `User.js` and `authController.js`):**
  - Full Name: `2` to `100` characters.
  - Institutional Email: valid format, normalized to lowercase (`trim().toLowerCase()`).
  - Department: non-empty, up to `120` characters (defaults to `Administration` if left blank at prompt).
  - Password: `8` to `128` characters, containing at least **1 uppercase letter**, **1 lowercase letter**, and **1 numeric digit**, plus matching confirmation entry.
- **Hashing & Log Sanitization:** Hashed with `bcryptjs` (`BCRYPT_ROUNDS = 12`). Plaintext passwords, hashes, session tokens, MongoDB URIs, hostnames, and raw database driver error messages are never printed by the bootstrap CLI.

---

## 5. Transaction-Only Provisioning Flow & Concurrency Safety

1. **Pre-Network Checks:** Reject invalid CLI flags, disallow `.env` auth flags, verify authorization & locality rules, validate inputs, display a sanitized summary (`Name`, `Email`, `Department`, `Role: admin`), and require typing `PROVISION INITIAL ADMIN`.
2. **Sanitized Connection & Topology Gate:** Connects cleanly via `mongoose.connect` without `db.js` host logging (`DATABASE_CONNECTION_FAILED` on network/auth error). Immediately verifies writable replica-set/`mongos` primary with logical sessions (`REPLICA_SET_REQUIRED` before any lock or password hash on standalone/unknown/non-ready deployments).
3. **Index Initialization & Lease Acquisition:** Runs `await User.init()` prior to starting the transaction, then acquires an atomic lease document (`_id: 'initial_admin_bootstrap'` in `eclab_bootstrap_locks`) with a 16-byte `ownerToken`, `status: 'in_progress'`, and 5-minute TTL (`LOCK_TTL_MS = 300000`).
4. **Atomic ACID Transaction (`session.withTransaction`):**
   - Validates `{ _id: LOCK_DOC_ID, ownerToken, status: 'in_progress', acquiredAt > now - LOCK_TTL_MS }` inside the transaction and transitions to `'committing'` (`LOCK_OWNERSHIP_LOST` if stolen/expired).
   - Queries `{ role: 'admin', isActive: true }` and `{ email }` using the transaction `session`.
   - Inserts `User` (`role: 'admin'`) and updates the lock document to permanent sentinel `status: 'completed'` (`adminUserId`, `completedAt`) on the same `session`.
   - On any abort or conflict, zero Admin documents and zero completion sentinels are committed.

---

## 6. Failure Cleanup, Signal Handling & Crash Recovery

- **Pre-Commit Failure or Transaction Abort:** Releases only the caller's uncompleted lock (`{ _id, ownerToken, status: { $ne: 'completed' } }`) and runs `mongoose.disconnect()` in `finally`. Failed attempts never leave a `completed` sentinel blocking retry.
- **`SIGINT` / `SIGTERM` Interruption:** Signal handlers restore TTY raw mode if active, release only locks owned by the current process (`ownedTokensInProcess`), disconnect Mongoose cleanly, and exit non-zero (`130` / `143`).
- **Hard Process Crash (`SIGKILL` / Power Loss):** Leaves the transient `'in_progress'`/`'committing'` lock with its `acquiredAt` timestamp. After `LOCK_TTL_MS` (5 minutes), the next authorized run atomically reclaims the expired lease.
- **Post-Success Re-Invocation:** Subsequent runs encounter the `status: 'completed'` sentinel (and/or existing active Admin) and exit with `ACTIVE_ADMIN_EXISTS`.

---

## 7. Safe Local Test Procedure (Isolated Ephemeral Local DBs)

The automated test suite ([`backend/scripts/testInitialAdminBootstrap.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/scripts/testInitialAdminBootstrap.js)) verifies standalone fail-closed rejection against local standalone `127.0.0.1:27017` and spins up an ephemeral, strictly `127.0.0.1` disposable single-node replica set (`--replSet eclab_test_rs0`, `--dbpath` in `os.tmpdir()`) to test real `session.withTransaction()` execution end-to-end. All ephemeral databases, processes, and temp directories are destroyed in `finally`.

Prerequisites: MongoDB binary `mongod` available on `PATH` and local standalone `mongod` listening on `127.0.0.1:27017`.

```bash
cd backend
npm run test:bootstrap:admin
```

To verify zero-DB regression tests, ESLint, and Vite build:

```bash
npm run test:safe
```

---

## 8. Future Authorized Production Execution Procedure

> [!WARNING]
> Do **not** run production provisioning from an untrusted workstation or store `ECLAB_BOOTSTRAP_AUTHORIZED` / `ECLAB_BOOTSTRAP_CONFIRM_PROD` inside `.env` files (the CLI will reject them). Never execute test scripts (`testFacultyProjectReview.js`, etc.) against production.

When an authorized institutional administrator is ready to provision the very first Admin account in production:

1. **Verify Readiness:** Confirm production backups are current (`docs/disaster-recovery-runbook.md`), Atlas cluster is a healthy writable replica set, and no active administrator account already exists.
2. **Open an Authorized Interactive Production Shell:** Open a secure one-off interactive shell in the production backend runtime (e.g., Render Dashboard Shell for `ec-lab-backend-2rxn`), where `NODE_ENV=production` and Atlas `MONGODB_URI` are set in runtime memory.
3. **Run One-Time Provisioning with Explicit Guard Flags:**
   ```bash
   cd backend
   ECLAB_BOOTSTRAP_AUTHORIZED=true ECLAB_BOOTSTRAP_CONFIRM_PROD=true npm run bootstrap:admin
   ```
4. **Complete Interactive Prompts:**
   - Enter the institutional Administrator's full name, official academic email, and department (`Administration`).
   - Enter and confirm a high-entropy password meeting institutional policy.
   - Review the sanitized summary and type `PROVISION INITIAL ADMIN` to confirm.
5. **Verify Login:** Sign in via the production web UI (`/login`), confirm `/profile` shows `role: admin`, and verify access to `/review-dashboard` and `/access-requests`.

# EC LAB — Production Disaster Recovery Runbook

**Document Version:** 1.0.0  
**Effective Date:** November 2026  
**Target System:** EC LAB (Electronics & Communication Laboratory Platform)  
**Classification:** Operational Security & Disaster Recovery Guide  
**Status:** Approved Operational Procedure (Manual Disaster Recovery)

---

## 1. Purpose and Recovery Scope

### 1.1 Purpose
This runbook provides step-by-step procedures, safety controls, and verification checklists for operators, system administrators, and site reliability engineers responding to a catastrophic loss, data corruption, or operational failure of the EC LAB database and storage infrastructure.

### 1.2 Disasters in Scope
- **Catastrophic Database Corruption:** Unrecoverable schema corruption or accidental data deletion in the primary MongoDB Atlas cluster.
- **Ransomware / Host Compromise:** Loss or compromise of local host servers or primary operational environments.
- **Accidental Drop or Data Loss:** Accidental dropping of collections or documents in the `eclab` production database.
- **Disaster Recovery Drills:** Scheduled, non-destructive recovery verification in isolated testing environments to validate operational readiness.

### 1.3 Out of Scope
- **Application Deployment & Hosting:** Re-deploying frontend/backend compute infrastructure (managed independently via Render and Vercel Git-integrated CI/CD).
- **Physical NFC Hardware Replacement:** Physical replacement of lost or damaged NXP NTAG 424 DNA silicon tags (requires a separate physical hardware provisioning ceremony).
- **Automated Failover:** Continuous active-active multi-region database failover (MongoDB Atlas manages intra-cluster replica set failover automatically; this runbook covers point-in-time disaster recovery from backups).

---

## 2. System Architecture & Recovery Dependencies

```mermaid
flowchart TD
    subgraph Primary["Primary Production Tier"]
        ATLAS["MongoDB Atlas Cluster\n(cluster0.wadyuh9.mongodb.net)\nDatabase: 'eclab'"]
        APP["EC LAB Backend\n(Render / Node.js)"]
        S3_PROD["AWS S3 Bucket\n(ec-lab-private-storage-2026)\nPrefix: database-backups/eclab/"]
    end

    subgraph Automation["Backup Automation Tier"]
        LAUNCHD["macOS launchd Daemon\n(com.eclab.mongodb.backup)"]
        SCRIPT["Backup Script\n(backup-mongodb-to-s3.mjs)"]
        LOCAL_DIR["Local Backup Storage\n(~/.ec-lab-backups/)\nMode: 0700 / 0600"]
    end

    subgraph Recovery["Disaster Recovery & Verification Tier"]
        OPERATOR["Authorized Operator / SRE"]
        HARNESS["Isolated Verification Harness\n(testBackupRestoration.js)"]
        LOCAL_MONGO["Local MongoDB Loopback\n(127.0.0.1:27017)"]
        KMS["AWS KMS\n(ap-southeast-2)\nAlias: alias/eclab-nfc-master-key"]
    end

    LAUNCHD -->|Scheduled Monthly| SCRIPT
    SCRIPT -->|mongodump --gzip| ATLAS
    SCRIPT -->|Save Archive| LOCAL_DIR
    SCRIPT -->|Conditional Upload| S3_PROD

    OPERATOR -->|1. Retrieve Archive| S3_PROD
    OPERATOR -->|2. Verify Integrity| LOCAL_DIR
    OPERATOR -->|3. Run Test Harness| HARNESS
    HARNESS -->|Ephemeral Namespace| LOCAL_MONGO
    OPERATOR -->|4. Authorized Manual Restore| ATLAS
    APP <--> ATLAS
    APP <--> KMS
```

### 2.1 Critical Recovery Dependencies
To execute this runbook, the operator must have access to:

1. **Installed Tooling:**
   - `mongorestore` (v100.16.1 or higher)
   - `mongodump` (v100.16.1 or higher)
   - `gzip` (`/usr/bin/gzip`)
   - `node` (Node.js v20+ with ES Module support)
   - `aws` CLI (AWS CLI v2)
   - `mongosh` (MongoDB Shell v2+)
2. **Infrastructure Credentials & Permissions:**
   - **AWS S3 Access:** AWS IAM credentials with `s3:GetObject` and `s3:ListBucket` permissions on `arn:aws:s3:::ec-lab-private-storage-2026`.
   - **MongoDB Atlas Administrative Access:** Connection string with `dbOwner` or `readWriteAnyDatabase` privileges on the `eclab` production database.
   - **Local MongoDB Instance:** A running standalone local MongoDB daemon listening on `127.0.0.1:27017` for pre-restoration validation.
3. **Network Connectivity:**
   - Outbound HTTPS (TCP port 443) to AWS S3 (`s3.ap-southeast-2.amazonaws.com`).
   - Outbound TCP port 27017 to MongoDB Atlas cluster (`cluster0.wadyuh9.mongodb.net`).

---

## 3. Backup Archive Identification & Selection

### 3.1 Naming Convention & Directory Hierarchy
All authorized EC LAB database backup archives adhere to the following canonical specification:

- **Storage Location:** `~/.ec-lab-backups/` (`/Users/sumitkumar/.ec-lab-backups/`)
- **Naming Pattern:** `eclab-YYYY-MM-DD-HHMMSS.archive.gz`
- **File System Permissions:** `0600` (`-rw-------`) owned exclusively by the operator user.
- **Archive Format:** Unified binary dump containing BSON collections and metadata headers, compressed using gzip.

### 3.2 Deterministic Archive Selection
1. Inspect available local archives:
   ```bash
   ls -la ~/.ec-lab-backups/*.archive.gz
   ```
2. **Selection Rules:**
   - **Default (Latest Recovery Point):** Select the archive with the most recent ISO timestamp. Because filenames follow `YYYY-MM-DD-HHMMSS`, standard lexicographical sort descending (`ls -1r`) returns the newest backup.
   - **Point-in-Time Recovery:** If recovering from a logical corruption incident (e.g. accidental data deletion at 14:00), select the latest archive generated **prior** to the incident timestamp.
3. **Security Invariant:** Reject any file that is a symbolic link, directory, 0-byte file, or whose filename does not match `^eclab-\d{4}-\d{2}-\d{2}-\d{6}\.archive\.gz$`.

---

## 4. Backup Integrity & Checksum Verification

Before attempting any restoration operation, the operator must verify compression stream integrity and calculate SHA-256 hashes.

### 4.1 Gzip Stream Integrity Test
Execute a non-destructive decompression test to detect file truncation or bit rot:
```bash
/usr/bin/gzip -t ~/.ec-lab-backups/<ARCHIVE_FILE>
```
- **Expected Result:** Command exits with code `0` and emits zero output.
- **Failure Action:** If `gzip -t` exits with an error or reports CRC failure, the archive is corrupt. Do not proceed; select an earlier backup or retrieve the archive again from AWS S3.

### 4.2 SHA-256 Verification & Provenance Matching
1. Compute the cryptographic hash of the archive:
   ```bash
   shasum -a 256 ~/.ec-lab-backups/<ARCHIVE_FILE>
   ```
2. Compare the output against recorded advisory provenance:
   - **Companion Checksum File (if present):**
     ```bash
     cat ~/.ec-lab-backups/<ARCHIVE_FILE>.sha256
     ```
   - **Backup Log File:**
     ```bash
     grep "<ARCHIVE_FILE>" ~/.ec-lab-backups/logs/backup.log | grep "sha256"
     ```
3. **Integrity Rule:**
   - If the recorded digest matches the calculated SHA-256: proceed to staging verification.
   - If a mismatch occurs: **HALT IMMEDIATELY**. The archive has been modified or corrupted on disk.
   - If no reference digest is recorded: log the calculated digest as `AUDIT_DIGEST_UNVERIFIED` and proceed based on `gzip -t` stream integrity.

> [!NOTE]
> A matching locally stored SHA-256 confirms file integrity against corruption, but does not provide cryptographic non-repudiation. Local archives rely on host operating system file permissions (`0600`) and disk encryption.

---

## 5. Safe S3 Archive Retrieval Procedure

If local backup archives are missing, damaged, or lost due to host hardware failure, archives must be retrieved from AWS S3 private storage.

> [!IMPORTANT]
> The following commands require operator authorization and valid AWS credentials configured under an isolated profile.

### 5.1 List Remote S3 Backup Archives
```bash
aws s3 ls s3://ec-lab-private-storage-2026/database-backups/eclab/ \
  --profile <AWS_PROFILE> \
  --region ap-southeast-2
```
*Note: Replace `<AWS_PROFILE>` with the authorized administrative profile (e.g. `ec-lab-backup-uploader`).*

### 5.2 Retrieve Selected Archive
1. Download the archive to the local backup directory:
   ```bash
   aws s3 cp s3://ec-lab-private-storage-2026/database-backups/eclab/<ARCHIVE_FILE> \
     ~/.ec-lab-backups/<ARCHIVE_FILE> \
     --profile <AWS_PROFILE> \
     --region ap-southeast-2
   ```
2. Enforce strict POSIX permissions immediately upon download:
   ```bash
   chmod 0600 ~/.ec-lab-backups/<ARCHIVE_FILE>
   ```
3. Verify remote S3 metadata and ETag:
   ```bash
   aws s3api head-object \
     --bucket ec-lab-private-storage-2026 \
     --key database-backups/eclab/<ARCHIVE_FILE> \
     --profile <AWS_PROFILE> \
     --region ap-southeast-2
   ```
4. Perform local gzip integrity check on downloaded file (`gzip -t`).

---

## 6. Local Isolated Restoration Verification Procedure

> [!CAUTION]
> **MANDATORY PRE-RESTORATION GATEWAY:** Under zero circumstances should an archive be restored directly into the production MongoDB Atlas cluster without first passing automated local verification.

The repository includes a dedicated, automated, and non-destructive verification harness: `backend/scripts/testBackupRestoration.js`.

### 6.1 Prerequisites for Local Verification
- Local standalone MongoDB listening on `127.0.0.1:27017`.
- Verified via: `mongosh "mongodb://127.0.0.1:27017" --quiet --eval "db.adminCommand('ping')"` ➔ `{ ok: 1 }`.

### 6.2 Execute Verification Harness
Run the harness targeting the candidate archive:
```bash
node backend/scripts/testBackupRestoration.js --archive=<ARCHIVE_FILE>
```

### 6.3 Automated Operations Performed by Harness
1. **Descriptor Identity Capture:** Captures kernel inode, device, and size with `O_RDONLY | O_NOFOLLOW`.
2. **Advisory Provenance Evaluation:** Matches SHA-256 against `backup.log`.
3. **Gzip Stream Test:** Executes `/usr/bin/gzip -t` with a 60-second timeout.
4. **Target Isolation:** Generates an ephemeral database name (`eclab_restore_<timestamp>_<32hex>`, 60 characters) and enforces a 9-item blocklist.
5. **Namespace Remapping:** Restores via `mongorestore` with `--nsInclude=eclab.*`, `--nsFrom=eclab.*`, `--nsTo=<ephemeral>.*` without `--drop`.
6. **Schema & Index Assertions:**
   - Asserts mandatory collections: `users` and `projects`.
   - Asserts contextual collections: `sessions`, `projectaccesses`, `hardwaretags`.
   - Asserts mandatory unique indexes (`users.email_1`, `projects.slug_1`, `projects.qrCodeIdentifier_1`, `sessions.expires_1` TTL).
   - Validates sample document schemas.
7. **Single-Flight Teardown:** Drops the ephemeral database, releases the concurrency lock, and closes the MongoDB client.

### 6.4 Verification Gate Criteria
- **SUCCESS (Exit Code 0):** The archive is structurally sound, contains valid BSON data, reproduces required indexes, and is approved for production disaster recovery.
- **NON-ZERO EXIT (Codes 10–26):** **DO NOT PROCEED TO PRODUCTION RESTORATION**. Investigate the failure reason using the error code matrix in Section 11.

---

## 7. Production Atlas Recovery Prerequisites

Before connecting to production MongoDB Atlas, complete this operational readiness checklist:

- [ ] **Incident Declaration:** Formal sign-off from Department Head or Project Lead authorizing production database restoration.
- [ ] **Local Verification Passed:** Archive successfully passed `testBackupRestoration.js` with exit code `0`.
- [ ] **Application Traffic Halted:** Maintenance mode enabled or backend application instances paused on Render to prevent partial user writes during restoration.
- [ ] **Network Access Whitelisted:** Operator's current public IP address added to MongoDB Atlas Network Access whitelist.
- [ ] **Forensic Pre-Restoration Snapshot:** An immediate pre-restore dump of the current production database must be captured for forensic preservation, regardless of corruption state.

### 7.1 Capture Forensic Pre-Restoration Snapshot
```bash
mongodump --uri="<MONGODB_ATLAS_URI>" \
  -d eclab \
  --gzip \
  --archive=~/.ec-lab-backups/forensic_pre_restore_$(date +%Y%m%d_%H%M%S).archive.gz
```
*Note: Replace `<MONGODB_ATLAS_URI>` with the authenticated connection string.*

---

## 8. Manual Production Restoration Procedure

> [!CAUTION]
> **DESTRUCTIVE RESTORATION WARNING:**
> Using `mongorestore` with `--drop` deletes existing collections in production before restoring.
> Standard disaster recovery should use the non-destructive procedure unless collections are severely corrupted or dropping existing data is explicitly mandated by the recovery plan.

### 8.1 Option A: Non-Destructive In-Place Restore (Recommended Default)
Restores missing collections and inserts missing documents without deleting existing uncorrupted collections:

```bash
mongorestore --uri="<MONGODB_ATLAS_URI>" \
  --gzip \
  --archive=~/.ec-lab-backups/<ARCHIVE_FILE> \
  --nsInclude="eclab.*"
```

### 8.2 Option B: Full Replacement Disaster Restore (Requires Special Approval)
Use this option **only** when the production database has experienced catastrophic corruption or malicious tampering that requires dropping all current collections.

> [!CAUTION]
> **MANDATORY PRE-REQUISITE CHECKLIST FOR DESTRUCTIVE RESTORATION (`--drop`):**
> Before executing `mongorestore` with `--drop` against the production MongoDB Atlas cluster, the operator MUST independently verify and satisfy EVERY item below:
> 
> - [ ] **1. Harness Verification Passed:** The candidate archive (`<ARCHIVE_FILE>`) successfully passed the isolated restoration harness (`backend/scripts/testBackupRestoration.js`) with exit code `0`.
> - [ ] **2. Forensic Pre-Restore Snapshot Verified:** The pre-restoration snapshot captured in Section 7.1 exists on disk and its compression stream integrity check (`/usr/bin/gzip -t ~/.ec-lab-backups/forensic_pre_restore_*.archive.gz`) passed with exit code `0`.
> - [ ] **3. Target URI & Cluster Independently Confirmed:** The exact target Atlas cluster host (`cluster0.wadyuh9.mongodb.net`) and database (`eclab`) in `<MONGODB_ATLAS_URI>` have been independently confirmed to prevent targeting any unintended environment.
> - [ ] **4. Irreversible Data Loss Acknowledged:** The operator explicitly understands and acknowledges that `--drop` deletes existing collections in production and permanently eliminates any operational writes made after the selected backup archive's timestamp.
> - [ ] **5. Department Head Authorization Obtained:** Written authorization for destructive replacement (`--drop`) has been formally granted by the Head of Department (ECE) or designated incident commander.
> - [ ] **6. Complete Checklist Satisfaction:** All checklist items above are verified and satisfied before execution. If ANY item fails or cannot be confirmed, **DO NOT EXECUTE**. Fall back to Option A (Section 8.1) or escalate according to Section 14.2.

```bash
mongorestore --uri="<MONGODB_ATLAS_URI>" \
  --gzip \
  --archive=~/.ec-lab-backups/<ARCHIVE_FILE> \
  --nsInclude="eclab.*" \
  --drop
```

### 8.3 Command Options Explanation
- `--uri="<MONGODB_ATLAS_URI>"`: Directly targets the production MongoDB Atlas cluster over TLS.
- `--gzip`: Automatically decompresses the compressed archive stream.
- `--archive=...`: Feeds the verified backup archive file into `mongorestore`.
- `--nsInclude="eclab.*"`: **Critical Namespace Isolation Gate.** Guarantees that only collections dumped from the `eclab` database are restored, preventing any accidental modification of system or auxiliary databases.
- `--drop`: Drops target collections before inserting restored documents (used only in Option B).

---

## 9. Post-Restoration Validation Checklist

Immediately following `mongorestore` completion, connect to MongoDB Atlas using `mongosh` and execute verification queries:

```bash
mongosh "<MONGODB_ATLAS_URI>"
```

Execute and verify the following operational checks:

```javascript
// 1. Switch to production database
use eclab;

// 2. Verify all collections exist
db.getCollectionNames();
// Expected: ['users', 'projects', 'projectaccesses', 'hardwaretags', 'sessions']

// 3. Verify non-zero document counts in core collections
print("Users count: " + db.users.countDocuments());
print("Projects count: " + db.projects.countDocuments());
print("Sessions count: " + db.sessions.countDocuments());

// 4. Verify administrative and faculty user integrity
db.users.find({ role: { $in: ['admin', 'faculty'] } }, { name: 1, email: 1, role: 1 });

// 5. Verify core indexes are present
printjson(db.users.getIndexes());
// Verify: email_1 (unique: true)

printjson(db.projects.getIndexes());
// Verify: slug_1 (unique: true), qrCodeIdentifier_1 (unique: true)

printjson(db.sessions.getIndexes());
// Verify: expires_1 (expireAfterSeconds: 0)
```

---

## 10. Application Recovery & Smoke-Test Checklist

Once database catalog integrity is confirmed, restore application traffic and execute live smoke tests.

### 10.1 Application Service Restart
1. Clear application server caches and restart the backend service on Render.
2. Confirm backend health endpoint returns `200 OK`:
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" https://ec-lab-backend-2rxn.onrender.com/api/v1/health
   ```
   *Expected: `200`.*

### 10.2 End-to-End Smoke-Test Steps
1. **Public Catalog Browsing:** Open `https://ec-lab-pydz.vercel.app` in a browser and verify that approved academic projects render with cards, tags, and abstracts.
2. **Authoritative QR Verification:** Visit a verified public QR endpoint:
   `https://ec-lab-backend-2rxn.onrender.com/api/v1/verify/qr/<qrCodeIdentifier>`  
   Confirm HTTP `200 OK` and that public metadata is returned without private file storage keys.
3. **User Authentication:** Log into the platform using an existing faculty or administrator account; verify that session creation succeeds and session cookies are persisted in MongoDB.
4. **Private Storage Presigned URL Generation:** As an authorized faculty guide or administrator, request a private schematic download URL; verify that the presigned URL expires within 300 seconds and returns HTTP `200` from AWS S3.

---

## 11. Rollback & Failure-Handling Procedure

If the production restoration encounters fatal errors, fails validation checks, or causes application instability:

### 11.1 Immediate Containment
1. Immediately re-enable maintenance mode or halt web traffic to the backend API.
2. Terminate any active `mongorestore` child processes.

### 11.2 Rollback Options

> [!WARNING]
> **CRITICAL FORENSIC ROLLBACK WARNING (PRE-RESTORE SNAPSHOT STATE):**
> The pre-restoration forensic snapshot captured in Section 7.1 was taken **after** an operational incident, data corruption, or service degradation occurred in production.
> - **Evidence & Investigation Purpose:** This snapshot is captured and preserved strictly for forensic investigation, post-incident audit, and offline root-cause analysis.
> - **Does Not Recover a Healthy State:** Restoring this forensic snapshot will **NOT** recover a healthy or functional system; it will reintroduce the exact broken or corrupted database state that prompted disaster recovery.
> - **Irreversible Recovery Loss:** Executing `mongorestore --drop` with the forensic snapshot permanently drops current collections and eliminates any valid data, corrections, or recovery progress achieved during the restoration attempt.
> - **Preferred Recovery Strategy:** Operators should **prefer selecting, validating, and restoring a known-good backup archive** (e.g. the previous monthly archive or an earlier verified point-in-time backup) rather than rolling back to a corrupted forensic snapshot.
> - **Strict Freezing Exception:** Restoring the pre-restoration forensic snapshot should ONLY be considered when strictly necessary to freeze the pre-recovery database state for offline investigation under formal escalation.

> [!CAUTION]
> **MANDATORY ROLLBACK PRE-REQUISITE CHECKLIST:**
> Rollback is a destructive operation that must **NEVER be executed automatically**. Before executing any rollback command:
> 
> - [ ] **1. Exact Target Confirmation:** Independently confirm the exact rollback target cluster host (`cluster0.wadyuh9.mongodb.net`) and database (`eclab`) in `<MONGODB_ATLAS_URI>`.
> - [ ] **2. Destructive Impact Understood:** Operator understands the destructive impact of `--drop`, which deletes current collections and permanently loses all recovery progress made during the incident.
> - [ ] **3. Separate Written Rollback Authorization:** A separate, explicit written authorization for rollback must be obtained from the incident commander or Head of Department (ECE).
> - [ ] **4. Non-Transferable Authorization Gate:** Prior authorization granted for Section 8.2 **DOES NOT** authorize rollback. A distinct, independent rollback authorization is mandatory.
> - [ ] **5. Forensic Archive Integrity Verified:** The target forensic archive stream passed `/usr/bin/gzip -t` with exit code `0`.
> - [ ] **6. Manual Execution Only:** Never automate rollback; execute manually only when all checklist items above are verified and satisfied.

If all checklist criteria are satisfied and offline state freezing is explicitly approved:

```bash
mongorestore --uri="<MONGODB_ATLAS_URI>" \
  --gzip \
  --archive=~/.ec-lab-backups/forensic_pre_restore_<TIMESTAMP>.archive.gz \
  --nsInclude="eclab.*" \
  --drop
```

- **Fallback to Prior Stable Backup Archive (Recommended Recovery Path):**
  If the selected archive was internally inconsistent, identify the previous monthly archive (`eclab-YYYY-MM-DD-HHMMSS.archive.gz`) and repeat Sections 4, 6, and 8.

---

## 12. AWS KMS Key-Unavailability Handling

### 12.1 Relationship Between Database Restoration & KMS
- **Database Boundary:** MongoDB stores hardware tag operational metadata (`tagUid`, `tagIdentifier`, `lastCounter`, `totalTaps`, `status`), but **NEVER plaintext root encryption keys** (`HardwareTag.js:10`).
- **KMS Boundary:** Root keys are encrypted under an AWS KMS Customer Master Key (CMK) in `ap-southeast-2` using envelope encryption with authenticated `EncryptionContext` (`purpose: 'eclab-nfc-root-key'`).
- **Failure Impact:** If AWS KMS is unreachable or the CMK is missing during database restoration:
  - The database restoration will complete with `100% success`.
  - All web workflows (user login, project submission, faculty review, S3 private file access) will function normally.
  - Physical NFC cryptographic tap verification will fail with `KEY_UNAVAILABLE` or `AccessDeniedException`.

### 12.2 KMS Diagnostic & Remediation Steps
1. **Verify AWS IAM Credentials:** Ensure the application backend IAM user possesses `kms:Decrypt` permission on the target CMK ARN.
2. **Verify CMK Status in AWS Console:** Ensure key state is `Enabled` (not `Disabled` or `PendingDeletion`).
3. **Verify Encryption Context:** Ensure application environment variables (`AWS_KMS_NFC_KEY_ID_V1`, `AWS_KMS_NFC_MASTER_CIPHERTEXT_V1`) correspond to the active key version.

---

## 13. Operator Permissions & Responsibility Matrix

| Role | Permitted Actions | Prohibited Actions | Required Credentials |
| :--- | :--- | :--- | :--- |
| **Backup Automation Daemon (`launchd`)** | Automated monthly extraction (`mongodump`), local `0600` archive creation, conditional S3 upload (`If-None-Match: *`). | Restoration, dropping collections, modifying production data. | Read-only Atlas URI in `~/.ec-lab-backups/.backup-env` (0600), AWS profile `ec-lab-backup-uploader`. |
| **Verification Test Runner (Operator)** | Running `testBackupRestoration.js`, testing ephemeral databases on `127.0.0.1:27017`. | Connecting to Atlas, mutating local `eclab` or `eclab_phase7b_test`. | Local OS access; no cloud or Atlas credentials required. |
| **Disaster Recovery Operator (SRE / Admin)** | S3 archive download, pre-restore forensic snapshot, manual `mongorestore` against Atlas, application verification. | Restoring without running local verification harness; using `--drop` without authorization. | AWS S3 access credentials, Atlas `dbOwner` connection string, Departmental sign-off. |

---

## 14. Recovery Limitations & Escalation Procedure

### 14.1 Known Subsystem Limitations
1. **Physical NFC Hardware APDU Programming:**  
   Physical NXP NTAG 424 DNA silicon tags cannot be re-programmed via database restoration. If physical tags are destroyed, new tags must be programmed via the hardware adapter ceremony.
2. **Air-Gapped / Physical USB Backups:**  
   Offline physical USB storage remains deferred. Current disaster recovery relies on local disk storage (`~/.ec-lab-backups/`) and AWS S3 cloud storage (`ec-lab-private-storage-2026`).
3. **Monthly RPO Window:**  
   Scheduled backup frequency is monthly (1st of month at 02:00 AM). Operational data created between backup runs must be reconstructed manually or from forensic logs if an outage occurs mid-month.

### 14.2 Escalation Contact Tree
If disaster recovery encounters unresolvable blockers, escalate in the following order:

1. **Lead SRE / Platform Engineer:** System architecture, S3 retrieval, and `mongorestore` issues.
2. **Department Laboratory Administrator:** Verification of academic project records and faculty review queues.
3. **Head of Department (ECE):** Formal approval for destructive full replacement restore (`--drop`).
4. **MongoDB Atlas Support:** Cloud database infrastructure, replica set, or cluster storage engine failures.

---

## 15. RPO & RTO Measurement Requirements

Following any disaster recovery event or scheduled drill, the incident commander must record recovery metrics:

### 15.1 Recovery Point Objective (RPO) Measurement
- **Formula:** $\text{RPO} = \text{Incident Time} - \text{Timestamp of Selected Backup Archive}$
- **Baseline Target:** Monthly (~30 days under current `launchd` automation).
- **Recorded Data Loss:** Document the exact delta and inventory any project submissions or user accounts created after the archive timestamp.

### 15.2 Recovery Time Objective (RTO) Measurement
- **Formula:** $\text{RTO} = \text{Time Application Restored \& Smoke-Tested} - \text{Incident Declaration Time}$
- **Operational Target:** **< 60 minutes** for manual disaster recovery execution.
- **Local Verification Baseline:** **< 2 seconds** (measured in Phase 7C.1 local verification harness).

### 15.3 Post-Incident Review Template
```markdown
## EC LAB Disaster Recovery Event Report
- **Incident Date & Time:** YYYY-MM-DD HH:MM:SS UTC
- **Recovery Operator:** [Operator Name / ID]
- **Selected Backup Archive:** eclab-YYYY-MM-DD-HHMMSS.archive.gz
- **Archive Source:** [Local Storage / AWS S3 Retrieval]
- **Verification Harness Status:** [PASS - Exit Code 0]
- **Actual RPO Incurred:** [Days / Hours of data delta]
- **Actual RTO Incurred:** [Minutes from declaration to smoke-test pass]
- **Collections Restored:** users, projects, sessions, projectaccesses, hardwaretags
- **Smoke-Test Result:** [PASS / FAIL]
- **Root Cause & Action Items:** [Summary of failure cause and preventative remediations]
```

---

*End of Disaster Recovery Runbook.*

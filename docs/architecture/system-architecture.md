# EC LAB — System Architecture Guide

## 1. Architectural Philosophy & Overview

**EC LAB** is structured as a decoupled, multi-tiered web platform optimized for academic intellectual property governance, secure document distribution, and physical laboratory verification.

```mermaid
flowchart TB
    subgraph ClientTier["Client Tier (Browser)"]
        SPA["React 19 SPA (Vite 8.3)"]
        ROUTER["Custom History API Router\n(routerContext, useRouter, <Link>)"]
        AUTH_CTX["Auth Context\n(useAuth, AuthProvider)"]
        PAGES["Pages: Overview, Submissions, Review, Access, Verification"]
    end

    subgraph ServerTier["Server Tier (Express 5.3 on Port 5001)"]
        MID["Security & Utility Middleware\n(CSRF, RateLimit, CORS, Session)"]
        ROUTERS["Express Route Handlers\n(/auth, /projects, /access-requests, /verify)"]
        SERVICES["Core Business Services\n(projectAccessService, s3StorageService,\nqrCodeService, ntag424CryptoService, awsKmsKeyAdapter)"]
    end

    subgraph PersistenceTier["Persistence Tier (MongoDB Atlas)"]
        COL_USERS[("users")]
        COL_PROJ[("projects")]
        COL_ACC[("projectaccesses")]
        COL_TAGS[("hardwaretags")]
        COL_SESS[("sessions (connect-mongo)")]
    end

    subgraph CloudTier["External Cloud & Hardware Infrastructure"]
        S3["AWS S3 Bucket: ec-lab-private-storage-2026\n(SSE-S3 AES256, Presigned URLs)"]
        KMS["AWS Key Management Service (ap-southeast-2)\nEnvelope Decryption (Master Key)"]
        NFC["NTAG424 DNA Cryptographic Protocol\nSUN CMAC Validation & Replay Counters"]
    end

    SPA --> ROUTER --> PAGES
    PAGES <-->|Fetch with credentials: include| MID
    MID --> ROUTERS --> SERVICES
    SERVICES <--> PersistenceTier
    SERVICES <--> CloudTier
```

---

## 2. Frontend Architecture (React 19 + Vite)

### A. Custom Client-Side Router (History API)
Instead of relying on heavy third-party packages such as `react-router-dom`, EC LAB implements a zero-dependency, lightweight client-side router powered directly by the browser's native **HTML5 History API**:
- **Context & Provider ([`frontend/src/routes/routerContext.js`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/routes/routerContext.js)):** Maintains the current URL path string in React state (`currentPath`).
- **Hook ([`frontend/src/routes/useRouter.js`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/routes/useRouter.js)):** Exposes `navigate(to, options)`, `currentPath`, and path matching helpers.
- **Link Component ([`frontend/src/routes/router.jsx`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/routes/router.jsx)):** Intercepts standard anchor clicks, invokes `event.preventDefault()`, and executes `window.history.pushState()` while syncing React state.
- **Popstate Listener:** Listens for `window.addEventListener('popstate')` to handle browser back and forward button navigation seamlessly.

### B. Route Table & Access Boundaries

| Path | Component | Allowed Roles | Description |
| :--- | :--- | :--- | :--- |
| `/` | `ProjectOverviewPage` | Public (All) | Searchable catalog of approved projects with modal details. |
| `/login` | `LoginPage` | Unauthenticated | Student, faculty, and administrator login interface. |
| `/signup` | `SignupPage` | Unauthenticated | Student registration with roll number and engineering department. |
| `/submit-project` | `SubmitProjectPage` | `student` | Multi-step capstone project drafting and submission form. |
| `/my-submissions` | `MySubmissionsPage` | `student` | Student dashboard for tracking submissions, QR quick-access, and printable badges. |
| `/review-dashboard` | `ReviewDashboardPage` | `faculty`, `admin` | Department-scoped review queue for project evaluation and approval. |
| `/access-requests` | `AccessManagementPage` | `faculty`, `admin` | Faculty and administrator review queue for evaluating private document access requests. |
| `/my-access-requests` | `MyAccessRequestsPage` | `student` (Authenticated) | Student dashboard for tracking submitted private document access requests and grant status. |
| `/profile` | `ProfilePage` | Authenticated | User account details and assigned roles. |
| `/verify/qr/:identifier` | `ProjectVerificationPage` | Public (All) | Authoritative public verification portal for laboratory badges. |

### C. Authentication Context & CSRF Lifecycle
- The frontend [`AuthProvider.jsx`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/context/AuthProvider.jsx) initializes on application load by calling `GET /api/v1/auth/me`.
- Successful login or session restoration returns the active user profile and a cryptographically generated **CSRF Token**.
- All state-changing client requests (`POST`, `PUT`, `PATCH`, `DELETE`) via [`frontend/src/services/api.js`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/services/api.js) automatically inject the `X-CSRF-Token` header alongside HTTP-only session cookies (`credentials: 'include'`).

---

## 3. Backend Architecture (Express 5.3 + ESM)

### A. HTTP Security & Hardening Stack
- **Header Masking:** Express server fingerprinting is disabled via `app.disable('x-powered-by')`.
- **Cache-Control Defense:** Verification endpoints and error responses strictly emit `Cache-Control: no-store` to prevent proxy or browser caching of verification tokens and error payloads.
- **CSRF Defense ([`csrfMiddleware.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/csrfMiddleware.js)):** Validates incoming `x-csrf-token` against `req.session.csrfToken` for all mutating HTTP verbs.
- **Rate Limiting ([`rateLimiter.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/rateLimiter.js)):**
  - General API: 300 requests / 15 min per IP.
  - Authentication: 15 login/signup attempts / 15 min per IP.
  - Public Verification: 60 QR scans / 15 min per IP.
  - *Automated test bypass:* Allows `x-test-client-id` header in non-production environments to avoid test runner collisions.
- **File Upload Protection ([`fileUploadMiddleware.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/fileUploadMiddleware.js)):** Multer memory storage capped at 50 MB (`MAX_FILE_SIZE_BYTES = 52428800`). Enforces strict magic-byte MIME type inspection via `file-type` to detect disguised executables.

---

## 4. Database Models & Persistence (MongoDB Atlas)

```mermaid
erDiagram
    USER ||--o{ PROJECT : "submits / reviews"
    USER ||--o{ PROJECT_ACCESS : "requests / evaluates"
    PROJECT ||--o{ PROJECT_ACCESS : "governs access to"
    PROJECT ||--o| HARDWARE_TAG : "bound to"

    USER {
        ObjectId _id PK
        string name
        string email
        string passwordHash
        string role "student | faculty | admin"
        string department
        string rollNumber
        date createdAt
    }

    PROJECT {
        ObjectId _id PK
        string title
        string slug UK
        string status "draft | submitted | under_review | approved | rejected"
        string academicYear
        int semester
        string department
        string laboratory
        string qrCodeIdentifier UK
        string nfcTagUrl
        array privateFiles
        ObjectId submittedBy FK
        ObjectId reviewedBy FK
        string reviewFeedback
    }

    PROJECT_ACCESS {
        ObjectId _id PK
        ObjectId project FK
        ObjectId user FK
        string requestedRole "view_metadata | download_files"
        string status "pending | approved | rejected | revoked"
        ObjectId reviewedBy FK
        date expiresAt
    }

    HARDWARE_TAG {
        ObjectId _id PK
        string tagUid UK
        ObjectId project FK
        string status "registered | programmed | active | revoked"
        int keyVersion
        int lastCounter
        int totalTaps
        boolean isActive
    }
```

### Collection Schemas & Role Responsibilities
1. **`users` ([`User.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/User.js)):** Stores identity records with salted bcrypt passwords (10 rounds). Roles are strictly gated (`student`, `faculty`, `admin`).
2. **`projects` ([`Project.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/Project.js)):** Represents academic capstone projects. Maintains status progression, faculty reviewer notes, team members, faculty guides, S3 private file references, and canonical QR identifiers.
3. **`projectaccesses` ([`ProjectAccess.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/ProjectAccess.js)):** Manages fine-grained user permissions for private project files. Tracks approval state, expiration date, and granting justifications.
4. **`hardwaretags` ([`HardwareTag.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/HardwareTag.js)):** Represents physical NXP NTAG424 DNA tags bound to approved projects. Maintains lifecycle state, key version references, and atomic CAS counter values.
5. **`sessions`:** Native MongoDB collection managed automatically by `connect-mongo` for secure session storage.

---

## 5. Academic Review & Access Governance Workflow

```mermaid
stateDiagram-v2
    [*] --> Draft : Student Creates Draft
    Draft --> Draft : Student Edits Content & Files
    Draft --> Submitted : Student Submits for Review
    Submitted --> UnderReview : Department Faculty Claims
    UnderReview --> Approved : Faculty Approves
    UnderReview --> Rejected : Faculty Rejects with Feedback
    Rejected --> Draft : Student Revises Deliverables
    Approved --> [*] : Public Directory & QR Active
```

### A. Project Review Lifecycle
- **Draft Creation:** Students upload initial abstracts, team allocations, and private schematics.
- **Submission:** Submissions lock the draft and queue the project for faculty evaluation within the student's academic department.
- **Faculty Evaluation:** Faculty members review the complete deliverable set (including private files and repositories). The reviewer can approve or reject the submission with mandatory evaluation feedback.
- **Approved State:** Triggers automatic canonical QR code generation and grants public directory indexing.

### B. ProjectAccess Request Engine
- By default, approved projects in the public catalog display summaries and team metadata, while full schematics and firmware remain private.
- Peer students and external researchers can submit access requests for a project's private files.
- **Approval Hierarchy:** Assigned faculty guides evaluate access requests for projects they supervise. Institutional administrators hold system-wide override authority. Student project owners are prohibited from approving or rejecting access requests for their own projects.
- **Granular Permissions:**
  - `view_metadata`: Allows inspection of full abstracts and deliverable file listings.
  - `download_files`: Grants authorization to generate presigned S3 download links for proprietary files.

---

## 6. Private S3 Document Storage Subsystem

Implemented in [`s3StorageService.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js):

```mermaid
sequenceDiagram
    autonumber
    actor Student as Authorized Student
    participant API as EC LAB Backend
    participant S3 as AWS S3 Private Storage

    Student->>API: GET /api/v1/projects/:id/files/:fileId/download
    Note over API: Check Session & ProjectAccess Approval
    API->>API: Validate Expiration & Permissions
    API->>S3: Generate GetObjectCommand with Presigned URL
    Note over S3: Capped strictly at 300 seconds<br/>Content-Disposition: attachment
    S3-->>API: Presigned Temporary URL
    API-->>Student: 200 OK { downloadUrl, expiresInSeconds: 300 }
    Student->>S3: Direct Download via Signed URL
    S3-->>Student: 200 OK (Encrypted Stream, Decrypted at Rest)
```

- **Encryption at Rest:** All uploads enforce Server-Side Encryption (`ServerSideEncryption: 'AES256'` / SSE-S3).
- **Storage Key & VersionId Tracking:** Keys use unpredictable server-generated paths: `projects/${projectId}/${uuid}.${extension}`. Uploads capture the returned S3 `VersionId` into internal `privateFiles.s3VersionId`. Neither `storageKey` nor `s3VersionId` is ever exposed in public or private API DTOs.
- **Immediate Permanent Version-Aware Deletion:** Deleting a private document (or rolling back a failed upload registration) issues `DeleteObjectCommand` with the exact stored `VersionId` rather than creating a delete marker.
- **Legacy Record Safeguard:** Legacy records with `s3VersionId: null` fail closed (`409`) on versioned storage rather than inserting a delete marker that would leave noncurrent object versions behind or silently claim permanent deletion. They require administrative version identification/remediation before removal.
- **Download Security:** Generates short-lived presigned URLs capped strictly at 300 seconds with RFC 5987 compliant attachment headers.
- **Seamless Local Mock Mode:** When AWS credentials are not configured, the service falls back automatically to an in-memory version-aware mock store (`mockS3Store`), enabling complete local testing without cloud account friction.
- **Production Rollout Prerequisites:** Before deploying or invoking live `VersionId` deletes in production, operators must confirm/grant `s3:DeleteObjectVersion` scoped to `arn:aws:s3:::ec-lab-private-storage-2026/projects/*` on the backend IAM policy (not `database-backups/eclab/*`). Production IAM permissions are **not** assumed pre-provisioned by this codebase.

---

## 7. Physical Hardware & Visual Verification Architecture

```mermaid
flowchart TD
    subgraph QR["Visual Identity: Authoritative Canonical QR Registry Lookup"]
        A[Approved Project] -->|Generate Unique ID| B["ECLAB-2026-B8D24C19"]
        B -->|qrCodeService| C["PNG Buffer / SVG String"]
        C --> D["Printable Laboratory Badge (A4 Modal)"]
        D -->|Mounted on Lab Bench| E[Scanner Mobile Camera]
        E -->|Scan| F["GET /api/v1/verify/qr/:qrCodeIdentifier"]
        F --> G["Public Project Verification Page\n(Filtered Public DTO\nverificationMethod: QR_REGISTRY_RECORD)"]
    end

    subgraph NFC["Hardware Identity: NTAG424 DNA Cryptography (Internal Service Layer)"]
        H[PICC Dynamic Payload\nUID, Counter, SDMMAC] --> I[Service Call: verifySdmMac]
        I --> K[awsKmsKeyAdapter: Decrypt Master Key]
        K --> L[ntag424CryptoService: AN10922 Diversification]
        L --> M[Validate Dynamic SUN CMAC\ntimingSafeEqual]
        M --> N["hardwareTagService: atomicUpdateTagCounter\n{ lastCounter: { $lt: newCounter } }"]
        N -->|Success| O[Authenticated Hardware Record Update]
        N -->|Replay / Stale| P[REJECTED: Replay Detected]
    end
```

### A. Authoritative Canonical QR Registry Lookup
- Approved projects receive an authoritative `qrCodeIdentifier` (e.g. `ECLAB-2026-B8D24C19`).
- The server generates on-demand SVG previews and high-resolution PNG downloads via [`GET /api/v1/projects/:id/qrcode?format=svg|png`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L132).
- Public verification requests execute via `GET /api/v1/verify/qr/:qrCodeIdentifier`, performing strict DTO filtering via [`toPublicProjectDTO`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/utils/projectDTO.js), permanently stripping:
  - Private S3 storage keys and file lists
  - NFC provisioning URLs and cryptographic master keys
  - Student roll numbers
  - Confidential faculty reviewer notes and internal ObjectIds
- Emits response metadata with `verificationMethod: 'QR_REGISTRY_RECORD'`.
- *(Security Boundary: QR verification validates the format and queries an approved project record in MongoDB Atlas. It confirms institutional approval status, but does not provide cryptographic anti-cloning protection or asymmetric signature verification).*

### B. NXP NTAG424 DNA Cryptographic Architecture (Separation of States)
- **1. Software Implementation (Fully Complete):**
  - **Protocol:** Implements the official NXP Secure Unique NFC (SUN) protocol for NTAG424 DNA silicon per NXP Application Note AN12196.
  - **Key Diversification:** Uses official NXP AN10922 Section 2.2 CMAC derivation ([`deriveTagDiversifiedKey`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424CryptoService.js#L402-L425)), combining the 16-byte root master key with `[0x01] || 7-byte UID || 8-byte System ID ('ECLABNFC')`.
  - **CMAC Verification:** Session vector SV2 (`3CC300010080` || UID || Counter LSB) generates `kSesMac`; dynamic CMAC is truncated to 8 odd bytes and verified using constant-time `crypto.timingSafeEqual`.
  - **Atomic Replay Prevention:** Counters are verified against MongoDB using atomic `findOneAndUpdate` with `{ lastCounter: { $lt: newCounter }, isActive: true }` in [`hardwareTagService.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/hardwareTagService.js#L64-L82), guaranteeing that copied or intercepted URLs cannot be replayed.
  - **AWS KMS Adapter:** Multi-version key management adapter ([`awsKmsKeyAdapter.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js)) decrypts base64 root key ciphertext blobs using authenticated 3-field `EncryptionContext` (`purpose`, `service`, `keyVersion`).
  - **HTTP Boundary Note:** NFC verification currently operates as an internal service-layer capability and test suite; it is **not** exposed as a mounted public Express HTTP endpoint.
- **2. Live AWS KMS Testing (Isolated):**
  - A dedicated test script ([`testPhase7D2CRealAwsKms.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/scripts/testPhase7D2CRealAwsKms.js)) exists for live AWS KMS envelope decryption and authenticated encryption context verification against real AWS credentials.
  - This script is isolated and excluded from standard regression testing to avoid billable cloud API calls.
- **3. Physical Hardware Deployment (Not Implemented / Pending):**
  - Physical NTAG 424 DNA smart-card APDU programming routines (`AuthenticateEV2First 0x71`, `ChangeKey 0xC4`, `ChangeFileSettings 0x5F`) and physical SDMMAC readback are **not implemented** in [`BuiltinPcscHardwareAdapter`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424HardwareAdapter.js#L112-L133).
  - The hardware adapter strictly fails closed with HTTP 501 (`PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED`). No physical silicon tags or readers have been activated.

---

## 8. Data Boundaries & Security Summary

| Data Element | Public Unauthenticated | Peer Student | Faculty Reviewer | Project Author | Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Project Title, Category, Summary | ✅ Read | ✅ Read | ✅ Read | ✅ Read / Edit | ✅ Read / Edit |
| Team Members & Faculty Guides | ✅ Read | ✅ Read | ✅ Read | ✅ Read / Edit | ✅ Read / Edit |
| Canonical QR Code & Badge | ✅ Read | ✅ Read | ✅ Read | ✅ Read / Download | ✅ Read / Download |
| Full Technical Abstract | ❌ Hidden | 🔑 With Approval | ✅ Read | ✅ Read / Edit | ✅ Read / Edit |
| Private Files (Schematics, PCB) | ❌ Hidden | 🔑 With Approval | ✅ Read / Download | ✅ Full Control | ✅ Full Control |
| Source Code Repository URL | ❌ Hidden | 🔑 With Approval | ✅ Read | ✅ Read / Edit | ✅ Read / Edit |
| Student Roll Numbers | ❌ Hidden | ❌ Hidden | ✅ Read | ✅ Read | ✅ Read |
| Confidential Reviewer Notes | ❌ Hidden | ❌ Hidden | ✅ Department Queue | ❌ Hidden | ✅ Audit Log |
| NFC Master Keys & KMS Blobs | ❌ Never Exposed | ❌ Never Exposed | ❌ Never Exposed | ❌ Never Exposed | ❌ Never Exposed |


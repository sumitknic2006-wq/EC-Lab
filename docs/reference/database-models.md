# EC LAB — Database Models & Schema Reference

**Database Platform:** MongoDB Atlas
**Object Data Modeling (ODM):** Mongoose v9.11.4
**Session Store:** `connect-mongo` v6.0.0
**Status:** Fully Grounded in Codebase Implementation
**Document Scope:** Complete technical schema reference for all application collections, data models, embedded documents, indexes, relationships, security boundaries, and lifecycle states.

---

## 1. Architecture & Connection Overview

The EC LAB backend utilizes **MongoDB Atlas** as its authoritative primary datastore. All application entity persistence and schema validation are orchestrated through Mongoose models, with server-side session management integrated into the same database cluster.

### 1.1 Connection Pooling & Shared Client Architecture
The database connection is initialized centrally in [`backend/src/config/db.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/config/db.js):
* **Environment Variable:** `MONGODB_URI` supplies the connection string (with authentication credentials and cluster topology managed externally via environment variables).
* **Connection Lifecycle:** The primary connection is opened via `mongoose.connect(process.env.MONGODB_URI)`.
* **Zero Redundant Pools:** To prevent connection pool exhaustion and reduce cluster overhead, the application exports a shared `clientPromise` from [`db.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/config/db.js#L28-L36). This promise resolves to Mongoose's internal `MongoClient` once the connection is established:
  ```javascript
  export const clientPromise = new Promise((resolve) => {
    if (mongoose.connection.readyState === 1 && mongoose.connection.getClient()) {
      resolve(mongoose.connection.getClient());
    } else {
      mongoose.connection.once('open', () => {
        resolve(mongoose.connection.getClient());
      });
    }
  });
  ```
* **Session Store Reuse:** The Express session middleware consumes this exact `clientPromise` ([`backend/src/app.js#L78-L84`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L78-L84)), completely avoiding duplicate connection pools for session management.

---

## 2. Collection Inventory

The database architecture consists of **four Mongoose ODM models** and **one session-store managed collection**:

| # | Collection Name | Managed By | Underlying Model File | Primary Functional Domain |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `users` | Mongoose | [`backend/src/models/User.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/User.js) | User identity, authentication, roles, and institutional IDs |
| **2** | `projects` | Mongoose | [`backend/src/models/Project.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/Project.js) | Academic projects, public metadata, S3 private files, and reviews |
| **3** | `projectaccesses` | Mongoose | [`backend/src/models/ProjectAccess.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/ProjectAccess.js) | Granular access requests, approvals, revocations, and audit history |
| **4** | `hardwaretags` | Mongoose | [`backend/src/models/HardwareTag.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/HardwareTag.js) | Physical NXP NTAG 424 DNA hardware tag registry & SDM counters |
| **5** | `sessions` | `connect-mongo` | Internal store schema ([`app.js#L79`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L79)) | Server-side user sessions with native 7-day TTL expiration |

> [!IMPORTANT]
> **Mongoose Models vs. Session Store Collection:**
> Collections 1 through 4 are first-class Mongoose schemas with strict application-level validation, middleware hooks, and type casting. Collection 5 (`sessions`) is managed exclusively by the `connect-mongo` driver engine and does not have an application-defined Mongoose model file.

---

## 3. Entity-Relationship Architecture

The following diagram illustrates the document references and foreign key relationships across the collections:

```mermaid
erDiagram
    users ||--o{ projects : "submits (submittedBy)"
    users ||--o{ projects : "reviews (reviewedBy)"
    users ||--o{ projects : "collaborates (teamMembers.user)"
    users ||--o{ projects : "supervises (facultyGuides.faculty)"
    users ||--o{ projectaccesses : "requests (user)"
    users ||--o{ projectaccesses : "decides (decidedBy)"
    projects ||--o{ projectaccesses : "targets (project)"
    projects ||--o{ hardwaretags : "binds (project)"
    users ||--o{ hardwaretags : "programs (programmedBy)"
    users ||--o{ hardwaretags : "activates (activatedBy)"
    users ||--o{ hardwaretags : "revokes (revokedBy)"
    users ||--o{ hardwaretags : "provisions (createdBy)"
    sessions }|--|| users : "stores session.userId"

    users {
        ObjectId _id PK
        string email UK
        string passwordHash "select: false"
        string role "student | faculty | admin"
        string rollNumber "partial unique"
        string facultyId "partial unique"
    }

    projects {
        ObjectId _id PK
        string slug UK
        string qrCodeIdentifier UK
        string status "draft | submitted | under_review | approved | rejected"
        ObjectId submittedBy FK
        ObjectId reviewedBy FK
        array privateFiles "embedded subdocuments"
        array teamMembers "embedded subdocuments"
        array facultyGuides "embedded subdocuments"
    }

    projectaccesses {
        ObjectId _id PK
        ObjectId project FK
        ObjectId user FK
        string accessLevel "view_private_docs | download_schematics_and_code"
        string status "pending | approved | rejected | revoked | expired"
        ObjectId decidedBy FK
    }

    hardwaretags {
        ObjectId _id PK
        string tagIdentifier UK
        string tagUid UK "14-char hex (7-byte)"
        ObjectId project FK
        string status "REGISTERED | PENDING_PROGRAMMING | ..."
        number lastCounter "atomic CAS replay protection"
        ObjectId createdBy FK
    }

    sessions {
        string _id PK "session ID"
        string session "JSON serialized"
        date expires "TTL index: 0"
    }
```

---

## 4. Collection Schema References

---

### 4.1 Collection: `users`
* **Mongoose Model:** `User` ([`backend/src/models/User.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/User.js))
* **Description:** Persists identity, credentials, role assignments, and institutional identifiers for students, faculty guides, and laboratory administrators.
* **Schema Options:** `{ timestamps: true }` (adds `createdAt` and `updatedAt` Date fields automatically).

#### Field Definitions
| Field Name | Type | Required | Default | Validation & Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `_id` | `ObjectId` | Auto | Generated | MongoDB primary key. | Unique user identifier. |
| `name` | `String` | **Yes** | — | Trimmed; max 100 characters. | Full legal/academic name. |
| `email` | `String` | **Yes** | — | Trimmed, lowercase, unique. Regex: `/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/`. | Institutional email address. |
| `passwordHash` | `String` | **Yes** | — | `select: false` (omitted from normal queries). | bcrypt hash (cost factor 12). |
| `role` | `String` | **Yes** | `'student'` | Enum: `['student', 'faculty', 'admin']`. | Institutional role and RBAC tier. |
| `department` | `String` | **Yes** | `'Electronics & Communication Engineering'` | Trimmed. | Academic department affiliation. |
| `rollNumber` | `String` | No | `undefined` | Trimmed, uppercase, partial unique index. | Student academic roll/matriculation number. |
| `facultyId` | `String` | No | `undefined` | Trimmed, uppercase, partial unique index. | Faculty institutional employee identifier. |
| `isEmailVerified` | `Boolean` | No | `false` | Boolean flag. | Email ownership verification status. |
| `isActive` | `Boolean` | No | `true` | Boolean flag; checked on every request. | Account activation status. Deactivated users cannot authenticate. |
| `createdAt` | `Date` | Auto | Generated | Mongoose timestamp. | Account creation date. |
| `updatedAt` | `Date` | Auto | Generated | Mongoose timestamp. | Account modification timestamp. |

#### Index Specifications
1. **Primary Key:** `_id_`: `{ _id: 1 }` (default).
2. **Email Unique Index:** `email_1`: `{ email: 1 }` (`unique: true`).
3. **Role Lookup Index:** `role_1`: `{ role: 1 }` (fast filtering by role).
4. **Student Roll Number Partial Unique Index:**
   * **Key:** `{ rollNumber: 1 }`
   * **Options:** `{ unique: true, partialFilterExpression: { rollNumber: { $type: 'string' } } }`
   * **Purpose:** Enforces roll number uniqueness across student accounts while allowing non-student accounts (`faculty`, `admin`) to omit `rollNumber` without index collision.
5. **Faculty ID Partial Unique Index:**
   * **Key:** `{ facultyId: 1 }`
   * **Options:** `{ unique: true, partialFilterExpression: { facultyId: { $type: 'string' } } }`
   * **Purpose:** Enforces faculty ID uniqueness across faculty accounts while allowing students to omit the field.

---

### 4.2 Collection: `projects`
* **Mongoose Model:** `Project` ([`backend/src/models/Project.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/Project.js))
* **Description:** Represents academic laboratory project proposals, public profiles, intellectual property, embedded team attribution, and review state.
* **Schema Options:** `{ timestamps: true }`.

#### Field Definitions
| Field Name | Type | Required | Default | Validation & Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `_id` | `ObjectId` | Auto | Generated | MongoDB primary key. | Unique project identifier. |
| `title` | `String` | **Yes** | — | Trimmed; max 200 characters. | Title of the academic project. |
| `slug` | `String` | **Yes** | — | Trimmed, lowercase, unique. | URL-safe slug derived from title. |
| `academicYear` | `String` | **Yes** | — | Trimmed; regex `/^\d{4}-\d{4}$/`. | Academic year (e.g., `2025-2026`). |
| `semester` | `Number` | **Yes** | — | Integer between 1 and 8 (`min: 1`, `max: 8`). | Academic semester level. |
| `department` | `String` | **Yes** | `'Electronics & Communication Engineering'` | Trimmed. | Department hosting the project. |
| `laboratory` | `String` | **Yes** | — | Trimmed. | Specific research/teaching laboratory. |
| `qrCodeIdentifier` | `String` | **Yes** | — | Trimmed, unique. 32-hex character string. | Canonical public verification QR identifier. |
| `nfcTagUrl` | `String` | No | `null` | Trimmed; private hardware payload. | Dynamic NTAG 424 DNA configuration URL. |
| `qrCodeAssetUrl` | `String` | No | `null` | Trimmed; asset URL. | Stored image URL for pre-generated QR badges. |
| `summary` | `String` | **Yes** | — | Trimmed; max 1,000 characters. | Executive summary for catalog displays. |
| `abstract` | `String` | **Yes** | — | Trimmed. | Full technical abstract. |
| `category` | `String` | **Yes** | — | Enum: `'Embedded Systems'`, `'IoT & Smart Systems'`, `'VLSI & Microelectronics'`, `'Robotics & Automation'`, `'Communication & Signal Processing'`, `'Edge AI & Computer Vision'`, `'Power Electronics & Renewable Energy'`, `'Other'`. | Academic discipline category. |
| `tags` | `[String]` | No | `[]` | Array of lowercase, trimmed strings. | Keyword search tags. |
| `publicDemoVideoUrl` | `String` | No | `null` | Trimmed HTTP/HTTPS URL. | External link to public demonstration video. |
| `flowchartImageUrl` | `String` | No | `null` | Trimmed HTTP/HTTPS URL. | Diagram or system architecture image. |
| `sourceCodeRepository` | `Object` | No | Object | Embedded subobject (see below). | Source code repository configuration. |
| `submittedBy` | `ObjectId` | **Yes** | — | References `User` collection. | Submitting student (Project Owner). |
| `teamMembers` | `[Object]` | No | `[]` | Array of embedded subdocuments (`teamMemberSchema`). | Contributing student team members. |
| `facultyGuides` | `[Object]` | No | `[]` | Array of embedded subdocuments (`facultyGuideSchema`). | Assigned academic faculty supervisors. |
| `privateFiles` | `[Object]` | No | `[]` | Array of embedded subdocuments (`privateFileSchema`). | Restricted files stored in AWS S3. |
| `status` | `String` | **Yes** | `'draft'` | Enum: `['draft', 'submitted', 'under_review', 'approved', 'rejected']`. | Review workflow lifecycle status. |
| `reviewedBy` | `ObjectId` | No | `null` | References `User` collection. | Faculty supervisor or admin who decided review. |
| `reviewedAt` | `Date` | No | `null` | Timestamp. | Date of faculty/admin review decision. |
| `reviewFeedback` | `String` | No | `null` | Trimmed. Mandatory when status is `'rejected'`. | Formal faculty critique and guidance notes. |
| `createdAt` | `Date` | Auto | Generated | Mongoose timestamp. | Initial submission timestamp. |
| `updatedAt` | `Date` | Auto | Generated | Mongoose timestamp. | Last project modification timestamp. |

#### Embedded Subdocument Schemas in `Project`

##### 1. `privateFiles` (`privateFileSchema`, `{ _id: true }`)
* **Description:** Represents metadata and storage pointers for private intellectual property stored in AWS S3.
* **Fields:**
  * `_id` (`ObjectId`): Unique subdocument identifier used in download routes (`:fileId`).
  * `title` (`String`, required): Human-readable document title.
  * `fileType` (`String`, required): Enum: `['circuit_schematic', 'pcb_layout', 'gerber_archive', 'firmware_source', 'full_technical_report', 'bill_of_materials', 'other']`.
  * `storageKey` (`String`, required): **Security Sensitive.** Server-generated S3 object key (e.g. `projects/<projectId>/<randomHex>.<ext>`). Never exposed in public or private DTOs.
  * `s3VersionId` (`String`, optional, default: `null`): **Internal Only.** S3 `VersionId` captured from `PutObjectCommand` on versioned buckets to guarantee exact-version permanent deletion. Legacy uploads prior to VersionId tracking default to `null` and fail closed on versioned deletion until remediated. Never exposed in public or private DTOs.
  * `originalFileName` (`String`, required): Sanitized original client filename.
  * `mimeType` (`String`, required): Verified MIME type.
  * `fileSizeBytes` (`Number`, required): File size in bytes. Capped at `52,428,800` bytes (50 MB).
  * `uploadedAt` (`Date`, default: `Date.now`): Timestamp of successful S3 upload.

##### 2. `teamMembers` (`teamMemberSchema`, `{ _id: true }`)
* **Description:** Student team members collaborating on the project.
* **Fields:**
  * `_id` (`ObjectId`): Unique subdocument ID.
  * `user` (`ObjectId`, optional, default: `null`): References `User` document if the team member possesses a registered EC LAB account.
  * `name` (`String`, required): Full student name.
  * `rollNumber` (`String`, required): Institutional roll number (**excluded from public DTOs**).
  * `contribution` (`String`, default: `null`): Specific technical module or research responsibility.

##### 3. `facultyGuides` (`facultyGuideSchema`, `{ _id: true }`)
* **Description:** Academic faculty supervising the project.
* **Fields:**
  * `_id` (`ObjectId`): Unique subdocument ID.
  * `faculty` (`ObjectId`, optional, default: `null`): References `User` document of the faculty member. Used to scope faculty review queues.
  * `name` (`String`, required): Faculty member's name.
  * `designation` (`String`, default: `null`): Academic post (e.g., `'Associate Professor'`).
  * `department` (`String`, default: `'Electronics & Communication Engineering'`): Department.

##### 4. `sourceCodeRepository` (Embedded Object)
* **Fields:**
  * `url` (`String`, default: `null`): Repository URL (e.g., GitHub, GitLab).
  * `isPrivate` (`Boolean`, default: `true`): If `true`, the URL is completely redacted from public catalog responses.
  * `accessNotes` (`String`, default: `null`): Instructions on how to request institutional access.

#### Index Specifications
1. **Primary Key:** `_id_`: `{ _id: 1 }`.
2. **Slug Unique Index:** `slug_1`: `{ slug: 1 }` (`unique: true`).
3. **QR Identifier Unique Index:** `qrCodeIdentifier_1`: `{ qrCodeIdentifier: 1 }` (`unique: true`).
4. **Academic Year Index:** `academicYear_1`: `{ academicYear: 1 }`.
5. **Department Index:** `department_1`: `{ department: 1 }`.
6. **Category Index:** `category_1`: `{ category: 1 }`.
7. **Owner Lookup Index:** `submittedBy_1`: `{ submittedBy: 1 }`.
8. **Review Status Index:** `status_1`: `{ status: 1 }`.
9. **Compound Status & Catalog Filter Index:**
   * **Key:** `{ status: 1, department: 1, academicYear: 1 }`
   * **Purpose:** Accelerates filtered public catalog queries where `status: 'approved'`.
10. **Compound Category & Status Index:**
    * **Key:** `{ category: 1, status: 1 }`
    * **Purpose:** Optimizes category-specific browsing on the public repository.
11. **Full-Text Search Index:**
    * **Key:** `{ title: 'text', summary: 'text', tags: 'text' }`
    * **Purpose:** Enables high-performance full-text search across titles, summaries, and keyword tags.

---

### 4.3 Collection: `projectaccesses`
* **Mongoose Model:** `ProjectAccess` ([`backend/src/models/ProjectAccess.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/ProjectAccess.js))
* **Description:** Manages requests by non-owner students and external researchers to view or download private project documentation and schematics.
* **Schema Options:** `{ timestamps: true }`.

#### Field Definitions
| Field Name | Type | Required | Default | Validation & Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `_id` | `ObjectId` | Auto | Generated | MongoDB primary key. | Unique access request identifier. |
| `project` | `ObjectId` | **Yes** | — | References `Project` collection (`index: true`). | Target project containing private resources. |
| `user` | `ObjectId` | **Yes** | — | References `User` collection (`index: true`). | Authenticated user requesting access. |
| `accessLevel` | `String` | **Yes** | `'view_private_docs'` | Enum: `['view_private_docs', 'download_schematics_and_code']`. | Level of access requested/granted. |
| `status` | `String` | **Yes** | `'pending'` | Enum: `['pending', 'approved', 'rejected', 'revoked', 'expired']`. | Lifecycle state of the request. |
| `purpose` | `String` | **Yes** | — | Trimmed; max 500 characters. | Academic justification submitted by requester. |
| `decidedBy` | `ObjectId` | No | `null` | References `User` collection. | Faculty supervisor or administrator who decided request. |
| `decidedAt` | `Date` | No | `null` | Timestamp. | Date when the request was approved or rejected. |
| `expiresAt` | `Date` | No | `null` | Optional future Date timestamp. Default is null (indefinite until manually revoked). Can be set during approval. | Expiration timestamp of the access grant. |
| `rejectionReason` | `String` | No | `null` | Trimmed; max 500 characters. | Mandatory critique provided upon request rejection. |
| `revocationReason` | `String` | No | `null` | Trimmed; max 500 characters. | Reason recorded when an active grant is revoked early. |
| `createdAt` | `Date` | Auto | Generated | Mongoose timestamp. | Request submission date. |
| `updatedAt` | `Date` | Auto | Generated | Mongoose timestamp. | Record state modification timestamp. |

#### Index Specifications
1. **Primary Key:** `_id_`: `{ _id: 1 }`.
2. **Project Index:** `project_1`: `{ project: 1 }`.
3. **User Index:** `user_1`: `{ user: 1 }`.
4. **Status Index:** `status_1`: `{ status: 1 }`.
5. **Partial Unique Active Grant Index:**
   * **Key:** `{ project: 1, user: 1 }`
   * **Options:** `{ unique: true, partialFilterExpression: { status: { $in: ['pending', 'approved'] } } }`
   * **Purpose:** Enforces that a user can have at most **one active request or approved grant** for a given project at any time. When a request transitions to `'rejected'`, `'revoked'`, or `'expired'`, the partial index ignores it, enabling the user to submit a fresh request while preserving complete historical audit records.
6. **Compound User & Status Index:**
   * **Key:** `{ user: 1, status: 1 }`
   * **Purpose:** Accelerates caller queries for `/api/v1/access-requests/my-requests`.
7. **Compound Project & Status Index:**
   * **Key:** `{ project: 1, status: 1 }`
   * **Purpose:** Accelerates reviewer queries for `/api/v1/access-requests/queue`.

---

### 4.4 Collection: `hardwaretags`
* **Mongoose Model:** `HardwareTag` ([`backend/src/models/HardwareTag.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/models/HardwareTag.js))
* **Description:** Represents an NXP NTAG 424 DNA cryptographic hardware tag bound to an approved academic project. Maintains monotonic Secure Dynamic Messaging (SDM) interaction counters for anti-replay verification.
* **Schema Options:** `{ timestamps: true }`, with custom `toJSON` and `toObject` transforms replacing `_id` with `id` and stripping `__v`.

#### Field Definitions
| Field Name | Type | Required | Default | Validation & Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `_id` | `ObjectId` | Auto | Generated | MongoDB primary key. | Unique hardware tag record ID. |
| `tagIdentifier` | `String` | **Yes** | — | Trimmed, uppercase, unique. Regex: `/^[A-Z0-9_-]{5,64}$/`. | Internal reference identifier (e.g. `ECLAB-TAG-2026-B8D24C19`). |
| `project` | `ObjectId` | **Yes** | — | References `Project` collection (`index: true`). | Academic project this physical badge authenticates. |
| `tagUid` | `String` | **Yes** | — | Trimmed, uppercase, unique. Regex: `/^[0-9A-F]{14}$/`. | Physical 7-byte (14 hex character) manufacturer UID. |
| `tagType` | `String` | **Yes** | `'NTAG_424_DNA'` | Enum: `['NTAG_424_DNA', 'NTAG_424_DNA_TAGTAMPER']`. | Hardware silicon generation. |
| `keyDiversificationVersion` | `Number` | **Yes** | `1` | Integer; `min: 1`. | Master key derivation version for rotation tracking. |
| `lastCounter` | `Number` | **Yes** | `0` | Integer; `min: 0`. | Monotonically increasing SDM tap counter (replay prevention). |
| `totalTaps` | `Number` | **Yes** | `0` | Integer; `min: 0`. | Total count of validated physical NFC taps. |
| `lastVerifiedAt` | `Date` | No | `null` | Timestamp. | Timestamp of most recent cryptographic validation. |
| `status` | `String` | **Yes** | `'REGISTERED'` | Enum: `['REGISTERED', 'PENDING_PROGRAMMING', 'PROGRAMMING_VERIFICATION_PENDING', 'ACTIVE', 'REVOKED']`. | Hardware badge lifecycle state. |
| `isActive` | `Boolean` | **Yes** | `false` | Boolean flag (`index: true`). | Administrative active state; `false` until verified. |
| `serverPreparedAt` | `Date` | No | `null` | Timestamp. | Timestamp when key diversification was initiated. |
| `programmedAt` | `Date` | No | `null` | Timestamp. | Timestamp of physical hardware programming ceremony. |
| `programmedBy` | `ObjectId` | No | `null` | References `User` collection. | Faculty supervisor or admin who operated programmer. |
| `programmingEvidence` | `Object` | No | Object | Embedded subdocument (see below). | Evidence from hardware programming ceremony. |
| `activatedAt` | `Date` | No | `null` | Timestamp. | Post-verification activation timestamp. |
| `activatedBy` | `ObjectId` | No | `null` | References `User` collection. | Administrator authorizing physical deployment. |
| `revokedAt` | `Date` | No | `null` | Timestamp. | Tag decommission / invalidation timestamp. |
| `revokedBy` | `ObjectId` | No | `null` | References `User` collection. | Administrator authorizing tag revocation. |
| `revocationReason` | `String` | No | `null` | Trimmed; max 500 characters. | Physical badge damage or loss explanation. |
| `provisionedAt` | `Date` | No | `null` | Timestamp. | Physical provisioning completion timestamp. |
| `createdBy` | `ObjectId` | **Yes** | — | References `User` collection (`index: true`). | User who registered the hardware tag record. |
| `createdAt` | `Date` | Auto | Generated | Mongoose timestamp. | Registration timestamp. |
| `updatedAt` | `Date` | Auto | Generated | Mongoose timestamp. | Last state modification timestamp. |

##### `programmingEvidence` Embedded Subdocument Fields
* `verifiedByAdapter` (`Boolean`, default: `false`): Confirmed by trusted hardware adapter.
* `adapterType` (`String`, max 64 chars): Adapter module used (e.g., `'ACR122U_NTAG424'`).
* `readerName` (`String`, max 64 chars): USB/PCSC reader device string.
* `readerId` (`String`, max 64 chars): Terminal hardware ID.
* `hardwareUid` (`String`): Readback UID from the chip during programming.
* `chipUidVerified` (`String`): Confirmed chip UID match.
* `readbackStatus` (`String`, default: `'UNVERIFIED'`): Enum: `['UNVERIFIED', 'VERIFIED_SUCCESS', 'READBACK_FAILED', 'COMMUNICATION_ERROR']`.
* `ceremonyId` (`String`, max 64 chars): Unique ID of the physical provisioning ceremony.
* `ceremonyTimestamp` (`Date`): Timestamp of ceremony execution.
* `auditDigest` (`String`, max 128 chars): SHA-256 digest of the ceremony transcript.
* `attestationHash` (`String`, max 128 chars): Hash confirming non-repudiation.
* `readbackVerified` (`Boolean`, default: `false`): Verification flag.

#### Index Specifications
1. **Primary Key:** `_id_`: `{ _id: 1 }`.
2. **Tag Identifier Unique Index:** `tagIdentifier_1`: `{ tagIdentifier: 1 }` (`unique: true`).
3. **Hardware UID Unique Index:** `tagUid_1`: `{ tagUid: 1 }` (`unique: true`).
4. **Project Index:** `project_1`: `{ project: 1 }`.
5. **Status Index:** `status_1`: `{ status: 1 }`.
6. **Active State Index:** `isActive_1`: `{ isActive: 1 }`.
7. **Creator Index:** `createdBy_1`: `{ createdBy: 1 }`.
8. **Compound Project & Active Index:** `{ project: 1, isActive: 1 }`.
9. **Compound Tag UID & Active Index:** `{ tagUid: 1, isActive: 1 }`.
10. **Compound Project & Status Index:** `{ project: 1, status: 1 }`.
11. **Compound Tag UID & Status Index:** `{ tagUid: 1, status: 1 }`.

> [!CAUTION]
> **Cryptographic Security Invariant:**
> Plaintext AES master keys, diversified card keys, and dynamic CMAC challenge-response tokens are **NEVER stored in MongoDB**. All cryptographic key operations occur in AWS KMS or isolated hardware security adapters.

---

### 4.5 Collection: `sessions`
* **Managed By:** `connect-mongo` v6.0.0 engine ([`backend/src/app.js#L78-L84`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L78-L84))
* **Description:** Persists server-side session records for authenticated and active client connections.
* **Driver Configuration:**
  ```javascript
  MongoStore.create({
    clientPromise,
    collectionName: 'sessions',
    ttl: 7 * 24 * 60 * 60, // 7 days in seconds
    autoRemove: 'native',
  })
  ```

#### Document Schema (Generated by `connect-mongo`)
| Field Name | BSON Type | Index | Description |
| :--- | :--- | :--- | :--- |
| `_id` | `String` | Primary Key | Session identifier corresponding to signed `eclab.sid` cookie value. |
| `session` | `String` | None | Stringified JSON object containing session state (`cookie`, `userId`, `csrfToken`). |
| `expires` | `Date` | **TTL Index** | Expiry date computed as `now + 7 days`. Automatically purged by MongoDB background thread. |

#### Index Specifications
1. **Primary Key:** `_id_`: `{ _id: 1 }`.
2. **Native TTL Index:** `expires_1`: `{ expires: 1 }` with `{ expireAfterSeconds: 0 }`.
   * **TTL Index Mechanism:** The index specifies `expireAfterSeconds: 0`, directing MongoDB's background TTL monitor to delete documents whose `expires` timestamp is less than or equal to the current time.
   * **7-Day Dynamic Window:** The 7-day duration is generated by `MongoStore({ ttl: 604800 })`, which sets the session document's `expires` timestamp to approximately the current time plus 7 days.
   * **Rolling Extension:** With `rolling: true`, active client requests renew the cookie's `maxAge` and touch the session document in MongoDB, extending its expiry window by 7 days.

---

## 5. Security Boundaries & Sensitive Field Protections

### 5.1 Sensitive Fields Excluded from Public APIs
| Collection | Sensitive Field | Protection Mechanism | Exposure Boundary |
| :--- | :--- | :--- | :--- |
| `users` | `passwordHash` | Mongoose `select: false` | Never transmitted over HTTP. Only selected explicitly in [`authController.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L198) during credential comparison. |
| `users` | `rollNumber` | DTO allowlist in `toPublicUserDTO` | Excluded from public catalog and user profiles. Transmitted only to authenticated caller in `GET /api/v1/auth/me`. |
| `projects` | `privateFiles[].storageKey` | Excluded in `toPrivateDocumentDTO` | Internal S3 bucket object paths are strictly confidential. Never returned to any client. |
| `projects` | `privateFiles` | Complete array omitted in `toPublicProjectDTO` | Private file metadata is accessible only via authenticated `/api/v1/projects/:id/files` for authorized users. |
| `projects` | `nfcTagUrl` | Redacted in all DTO serializers | Raw NFC tag URLs and hardware parameters are never exposed publicly. |
| `projects` | `teamMembers[].rollNumber` | Scrubbed in `toPublicProjectDTO` | Team member names and contributions are public; institutional roll numbers are scrubbed. |
| `projects` | `sourceCodeRepository` | Redacted if `isPrivate: true` | Private code repository URLs are withheld from public catalog responses. |
| `projectaccesses` | `rejectionReason` / `revocationReason` | DTO allowlist | Visible only to requester, assigned faculty guide, and administrators. |
| `hardwaretags` | Whole collection | Faculty / Admin role gates | Hardware tag metadata is strictly restricted to administrative management workflows. |

---

## 6. Document Lifecycle State Machines

### 6.1 Project Review Workflow Lifecycle
```mermaid
stateDiagram-v2
    [*] --> draft : Initial Save
    draft --> submitted : Student Submission (POST /projects)
    submitted --> under_review : Faculty/Admin Review Starts
    under_review --> approved : Review Decision (Approved)
    under_review --> rejected : Review Decision (Rejected with Feedback)
    approved --> [*] : Finalized (Immutable)
    rejected --> [*] : Finalized (Immutable)
```
* **Immutability:** Once a project reaches `approved` or `rejected`, state transitions are blocked by controller validation ([`projectController.js#L697-L702`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L697-L702)).
* **Rejection Constraint:** Transitioning to `rejected` requires mandatory, non-empty `reviewFeedback` (min 10 characters).

### 6.2 Private Resource Access Request Lifecycle
```mermaid
stateDiagram-v2
    [*] --> pending : Submit Request (POST /projects/:id/access-requests)
    pending --> approved : Faculty/Admin Decision (PATCH /approve)
    pending --> rejected : Faculty/Admin Decision (PATCH /reject)
    approved --> revoked : Early Revocation (PATCH /revoke)
    approved --> expired : Clock Reaches expiresAt
    rejected --> [*] : Audit History Retained
    revoked --> [*] : Audit History Retained
    expired --> [*] : Audit History Retained
```
* **Concurrency Protection:** State updates use atomic conditional updates (`findOneAndUpdate({ _id, status: 'pending' })`) to prevent race conditions during concurrent reviewer actions.
* **Automatic Expiration:** When an authenticated user attempts to access private files, [`checkProjectAccess`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/projectAccessService.js#L149-L157) evaluates `expiresAt`. If expired, it atomically marks the status as `'expired'`.

### 6.3 Hardware Tag Lifecycle
```mermaid
stateDiagram-v2
    [*] --> REGISTERED : Faculty Registers Tag (tagUid)
    REGISTERED --> PENDING_PROGRAMMING : Key Material Derived
    PENDING_PROGRAMMING --> PROGRAMMING_VERIFICATION_PENDING : Hardware Programmer Connected
    PROGRAMMING_VERIFICATION_PENDING --> ACTIVE : Readback & Attestation Verified
    ACTIVE --> REVOKED : Damaged, Lost, or Decommissioned
    REVOKED --> [*] : Deactivated
```
* **Anti-Replay Invariant:** During verification ceremonies, incoming tap counters must be strictly greater than `lastCounter`. An atomic compare-and-set query updates `lastCounter` to defeat cloned replay attacks.

---

## 7. Database Security & Operational Best Practices

1. **Partial Unique Indexes for Sparse Identifiers:**
   Using partial indexes for `rollNumber`, `facultyId`, and active `ProjectAccess` grants avoids MongoDB null-index collisions while allowing sparse record creation.
2. **Automated Monthly Backups & Disaster Recovery:**
   All collections are backed up on the 1st of every month at 02:00 AM Asia/Kolkata via a standalone automation script located outside the repository in the user home directory (`~/.ec-lab-backups/scripts/backup-mongodb-to-s3.mjs`). Scheduled via macOS `launchd`, the script generates gzip-compressed `mongodump` archives with round-trip SHA-256 verification and uploads them to encrypted AWS S3 private storage. Database restoration is not automated by this script; disaster recovery requires a separate manual `mongorestore` procedure executed by authorized system administrators using downloaded backup archives.
3. **NoSQL Injection Prevention:**
   All queries utilize explicit Mongoose schema casting and validated ObjectId checks (`mongoose.isValidObjectId`). Raw user input is never passed directly into dynamic query selectors without regex escaping.

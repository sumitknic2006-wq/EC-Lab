# EC LAB — Smart Laboratory Project Platform

> **Secure academic capstone archival, departmental quality review, private schematic storage, and dual QR/NFC physical laboratory verification.**

[![Safe Regression Tests](https://img.shields.io/badge/Safe%20Regression-188%2F188%20PASS-brightgreen)](#testing--regression)
[![Node.js Version](https://img.shields.io/badge/Node.js-24.18.0-blue)](https://nodejs.org)
[![Express Version](https://img.shields.io/badge/Express-5.3.0-lightgrey)](https://expressjs.com)
[![React Version](https://img.shields.io/badge/React-19.3.1-blue)](https://react.dev)
[![Vite Version](https://img.shields.io/badge/Vite-8.3.5-yellow)](https://vitejs.dev)
[![MongoDB Mongoose](https://img.shields.io/badge/Mongoose-9.11.4-green)](https://mongoosejs.com)

---

## 1. Project Introduction

**EC LAB** is an institutional engineering laboratory platform engineered for the Department of Electronics & Communication Engineering. It provides an end-to-end governance lifecycle for student capstone deliverables, proprietary hardware schematics, PCB designs, and benchtop laboratory apparatus.

By integrating secure session authentication, role-based departmental reviews, encrypted private cloud storage, server-authoritative QR codes, and cryptographic NFC hardware verification (NXP NTAG424 DNA), EC LAB prevents academic plagiarism, protects institutional intellectual property, and provides verifiable hardware attribution.

---

## 2. Key Capabilities & Features

- **Multi-Role Academic Governance:** Distinct permissions and dedicated dashboards for **Students**, **Faculty Reviewers**, and **Institutional Administrators**.
- **Structured Project Review Workflow:** Multi-stage lifecycle (`draft` $\rightarrow$ `submitted` $\rightarrow$ `under_review` $\rightarrow$ `approved` / `rejected`) with department-scoped queues and confidential faculty feedback.
- **Controlled Private Asset Storage (AWS S3):** Secure storage for proprietary circuit schematics, PCB Gerber files, and simulation code using server-side encryption (SSE-S3 `AES256`), attachment Content-Disposition, and strictly capped 300-second presigned URLs.
- **Granular Access Request Engine:** Peer students and researchers submit access requests for private project deliverables; assigned faculty guides review and approve access requests for their supervised projects, with institutional administrators holding override authority. Project owners cannot approve or reject access requests.
- **Physical Verification via Authoritative Canonical QR:** Server-authoritative QR generation (PNG/SVG) linking physical laboratory apparatus to public canonical verification endpoints (`/verify/qr/:identifier`). The public verification controller validates the QR identifier format and retrieves an approved project record from MongoDB (`verificationMethod: QR_REGISTRY_RECORD`) with strict DTO allowlisting. (Note: Database registry lookup confirms academic approval status, but does not provide cryptographic anti-cloning protection).
- **Printable Laboratory Display Badges:** In-browser A4 printable laboratory badges with embedded QR codes, project summaries, and institutional attribution for laboratory benchtop stands.
- **Cryptographic NFC Protocol (NXP NTAG424 DNA — Software Architecture):**
  - *Software Implementation:* Complete service-layer implementation of AES-128-CMAC, NXP AN10922 Section 2.2 per-tag key diversification, Secure Unique NFC (SUN) dynamic CMAC verification, timing-safe comparison (`crypto.timingSafeEqual`), and atomic MongoDB counter updates (`lastCounter: { $lt: newCounter }`) to prevent replay attacks.
  - *Live AWS KMS Testing:* Dedicated isolated test script (`testPhase7D2CRealAwsKms.js`) exists for live envelope decryption testing; it is excluded from standard safe regression testing because it makes real billable AWS calls.
  - *Physical Hardware Status:* Physical smart-card APDU programming and readback verification are **not implemented**; `BuiltinPcscHardwareAdapter` strictly fails closed with HTTP 501 (`PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED`). Physical tag activation has not been performed.
- **Automated Backup & Disaster Recovery:** Standalone, non-interactive MongoDB Atlas to AWS S3 backup automation (`~/.ec-lab-backups/scripts/backup-mongodb-to-s3.mjs`) scheduled via macOS `launchd` on the 1st of every month at 02:00 AM Asia/Kolkata with round-trip SHA-256 verification and atomic overwrite protection (`If-None-Match: *`).

---

## 3. Verified Technology Stack

| Layer | Technology | Version | Purpose / Architectural Role |
| :--- | :--- | :---: | :--- |
| **Frontend Runtime** | React | `19.3.1` | Component-driven UI and responsive laboratory dashboards |
| **Frontend Bundler** | Vite | `8.3.5` | Fast HMR development server and optimized ESM production bundling |
| **Client Routing** | Custom History Router | Native | Lightweight History API client-side routing (`window.history.pushState`) without external router dependencies |
| **Backend Runtime** | Node.js (ESM) | `24.18.0` | Native ECMAScript Modules runtime environment |
| **Web Server Framework**| Express | `5.3.0` | REST API routing, rate limiting, and security middleware |
| **Database & ODM** | MongoDB Atlas / Mongoose | `9.11.4` | Document-oriented persistence and schema validation |
| **Session Store** | `express-session` / `connect-mongo` | `1.19.0` / `6.0.0` | Server-managed session cookies backed by MongoDB `sessions` collection |
| **Password Hashing** | `bcryptjs` | `3.0.3` | Salted credential hashing (10 rounds) |
| **Cloud Object Storage**| `@aws-sdk/client-s3` | `3.1160.0` | S3 private document upload, presigned downloads, and deletion |
| **Cloud Key Management**| `@aws-sdk/client-kms` | `3.1161.0` | Envelope decryption of NFC root key material with authenticated `EncryptionContext` |
| **QR Code Generation** | `qrcode` | `1.5.4` | Server-side PNG buffer and SVG string generation |
| **Code Quality** | ESLint | `10.13.0` | Static AST analysis and React Hooks verification |

---

## 4. High-Level Architecture

```mermaid
graph TD
    subgraph Client["Client Browser (React 19 + Vite)"]
        UI["Custom History Router\n(LoginPage, MySubmissions, Verification)\nFaculty/Admin → /access-requests → AccessManagementPage\nStudent → /my-access-requests → MyAccessRequestsPage"]
    end

    subgraph Gateway["Express 5.3 Backend API (Port 5001)"]
        SEC["Security Layer\n(CSRF, Rate Limiting, Session Cookies, Cache-Control)"]
        AUTH["authRoutes\n(/api/v1/auth)"]
        PROJ["projectRoutes\n(/api/v1/projects)"]
        ACC["accessRequestRoutes\n(/api/v1/access-requests)"]
        VER["verificationRoutes\n(/api/v1/verify)"]
    end

    subgraph Services["Service Layer"]
        S3SVC["s3StorageService"]
        KMSSVC["awsKmsKeyAdapter (NFC Key Retrieval)"]
    end

    subgraph Data["Persistence & Cloud Services"]
        MDB[("MongoDB Atlas (Mongoose)\nusers, projects, projectaccesses, hardwaretags")]
        S3[("AWS S3 Private Storage\nSSE-S3 AES256\nPresigned URLs (300s)")]
        KMS["AWS Key Management Service\nEnvelope Decryption"]
    end

    UI <-->|Fetch API + Credentials| SEC
    SEC --> AUTH & PROJ & ACC & VER
    AUTH & PROJ & ACC & VER <--> MDB
    PROJ --> S3SVC <--> S3
    KMSSVC <--> KMS
```

---

## 5. Local Development Quick-Start

### Prerequisites
- **Node.js:** `v24.18.0` (or `v20+` LTS)
- **npm:** `v10+`
- **MongoDB Atlas:** Active cluster with connection string targeting database `eclab`
- **Homebrew (macOS):** For MongoDB database tools (`mongodump`, `mongorestore`) and AWS CLI

### 1. Clone & Configure Environment
```bash
# Clone the repository
git clone https://github.com/sumitknic2006-wq/EC-Lab.git
cd EC-Lab

# Configure backend environment
cp backend/.env.example backend/.env
# Edit backend/.env with your MongoDB Atlas URI and session secret

# Configure frontend environment
cp frontend/.env.example frontend/.env
```

### 2. Install Dependencies
```bash
# Install backend dependencies
cd backend && npm install

# Install frontend dependencies
cd ../frontend && npm install
cd ..
```

### 3. Launch Development Servers
Open two terminal windows:

**Terminal 1 (Backend API Server on port 5001):**
```bash
cd backend
npm run dev
```

**Terminal 2 (Frontend Client on port 5173):**
```bash
cd frontend
npm run dev
```

Open your browser at `http://localhost:5173` to access the application.

---

## 6. Testing & Regression

EC LAB includes an audited **Safe Unified Regression Test Runner** that runs 100% offline with zero cloud or database mutations, verifying **188 runtime assertions** across three test suites and two frontend static checks:

```bash
# Run safe regression tests and static checks
npm run test:safe
```

This command executes:
1. `testPhase7D2DCopyVerificationLink.js` (41 assertions passed)
2. `testPhase7D2DPrintableBadge.js` (98 assertions passed)
3. `testPhase7D2DStudentDashboardQR.js` (49 assertions passed)
4. Frontend code linting (`eslint .`)
5. Frontend production build (`vite build`)

---

## 7. Current Project Status & Known Limitations

- **Software Implementation:** Complete. User authentication, project review queues, granular access management, S3 storage (with in-memory fallback), authoritative QR database verification, NTAG424 cryptographic algorithms (AES-128-CMAC, SUN verification, atomic CAS counters), and backup automation are fully implemented in application source code.
- **Live Cloud Testing:** Scope-specific verification status:
  - *Real AWS S3 Storage (Phase 7B.2B):* Verified against an isolated AWS S3 test bucket in `ap-southeast-2` via dedicated test runner (`testPhase7B2RealAwsS3.js`), confirming: direct stream upload with byte-for-byte content matching, Server-Side Encryption (`AES256` / SSE-S3), direct public access blocking (HTTP 403), unauthorized student/view-only download rejection (HTTP 403), presigned download URL expiry clamped strictly to 300 seconds, permanent S3 deletion with MongoDB metadata cleanup, and compensating S3 rollback deletion on simulated database failure. All preflight security checks passed with the AWS SDK v3 command-based polymorphic validator, accompanied by 117/117 passed assertions in the master offline architectural harness (`testPhase7B2AHarnessOffline.js`). Verified in commit `7e1ce8a6559b1a402e755fb479c3397d1744aa0b` on branch `main` (pushed to `origin/main`). Production-bucket testing and live production deployment are not claimed.
  - *AWS KMS Envelope Decryption (Phase 7D.2C):* Live AWS KMS verification is pending confirmation (`testPhase7D2CRealAwsKms.js` exists as a standalone script, but live execution has not been verified). Production AWS KMS CMK provisioning, key alias management, and production IAM role attachment remain pending infrastructure tasks.
  - *Safe Runner Policy:* Live AWS test scripts remain excluded from safe offline regression (`npm run test:safe`) to avoid cloud mutations and billable API calls.
- **Local Network Testing:** Complete. Successfully tested across both Android Hotspot and institutional Wi-Fi LAN subnets.
- **Physical Badge Printing:** Pending physical laboratory printer availability (digital preview and A4 badge layout are fully verified).
- **Physical NFC Hardware Writing:** **NOT IMPLEMENTED.** Physical smart-card APDU programming and readback routines (`AuthenticateEV2First`, `ChangeKey`, `ChangeFileSettings`) are not implemented in `BuiltinPcscHardwareAdapter` and fail closed with HTTP 501 (`PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED`). No physical NTAG424 DNA silicon tags have been programmed or activated.
- **Public NFC HTTP API:** **NOT IMPLEMENTED.** NFC cryptographic verification operates solely as an internal service-layer capability and test suite; it is intentionally not mounted as a public Express HTTP endpoint.
- **Backup & Disaster Recovery:** Standalone monthly S3 backup automation (`~/.ec-lab-backups/scripts/backup-mongodb-to-s3.mjs`) is loaded and verified; database restoration is not automated and remains a manual administrative procedure (`mongorestore`). Offline/USB physical air-gapped backup remains deferred.

---

## 8. Documentation Directory

For in-depth operational and architectural details, refer to the project documentation:

- **[Project Overview](docs/project-overview.md):** Institutional context, governance workflows, and domain model.
- **[System Architecture Guide](docs/architecture/system-architecture.md):** Deep breakdown of all frontend, backend, security, and cryptographic subsystems.
- **[Development Setup Guide](docs/guides/development-setup.md):** Detailed prerequisite verification, installation steps, and troubleshooting.
- **[Environment Variables Reference](docs/reference/environment-variables.md):** Comprehensive reference for all configuration parameters.
- **[API Reference](docs/reference/api-reference.md):** Complete technical specification of all registered HTTP endpoints, request parameters, and response structures.
- **[Database Models Reference](docs/reference/database-models.md):** Schema specifications, indexes, relationships, and persistence boundaries for all database collections.

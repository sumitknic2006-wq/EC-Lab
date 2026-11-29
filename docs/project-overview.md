# EC LAB — Smart Laboratory Project Overview

## 1. Executive Summary

**EC LAB (Electronics & Communication Laboratory Platform)** is a secure academic project archival, governance, and physical laboratory verification platform. Designed for the Department of Electronics & Communication Engineering, EC LAB addresses the historical challenges of managing student capstone projects, proprietary laboratory schematics, intellectual property, and physical hardware validation in educational laboratories.

The platform provides a unified lifecycle:
1. **Student Submission:** Structured submission of academic project deliverables, technical abstracts, team members, faculty guides, source code repositories, and private schematics/firmware.
2. **Departmental Review & Quality Governance:** Scoped faculty evaluation workflows where designated reviewers assess submissions, record confidential feedback, and grant institutional approval or request revisions.
3. **Public Academic Directory:** Public catalog of approved projects allowing prospective students, external researchers, and institutional visitors to browse abstracts and verified hardware profiles.
4. **Controlled Private Asset Access:** Fine-grained access request management for sensitive project files (e.g., circuit schematics, PCB Gerber files, simulation models) stored in private cloud object storage.
5. **Physical Hardware & Display Attribution:** Visual laboratory display linking via canonical QR identifiers (authoritative database registry lookup) and cryptographic NFC service architecture (NXP NTAG424 DNA software protocol) to prevent unauthorized project duplication and laboratory asset tampering.

---

## 2. Institutional Problem Statement

Engineering academic laboratories frequently face operational vulnerabilities in project governance:

- **Intellectual Property Exposure:** Sensitive circuit diagrams, component specifications, and source code are often stored in unauthenticated file shares or publicly exposed repositories.
- **Project Duplication & Plagiarism:** Without verified digital records linked to physical apparatus, students can re-submit previous projects or claim unverified external hardware.
- **Fragmented Review Process:** Project review records, faculty feedback, and revision histories are scattered across disparate email chains and paper evaluation rubrics.
- **Insecure Laboratory Display:** Visitors and faculty lack an immediate, authoritative mechanism to scan a laboratory project on display and inspect its verified institutional record without exposing student personal information or private schematics.

---

## 3. Platform Capabilities

```mermaid
flowchart LR
    subgraph Submission["1. Project Intake"]
        S[Student Author] -->|Submit Project & Deliverables| P[EC LAB Platform]
    end

    subgraph Governance["2. Faculty Review"]
        P -->|Review Queue| F[Department Faculty]
        F -->|Approve / Reject / Feedback| P
    end

    subgraph Access["3. Access Control"]
        P -->|Public Catalog| PUB[Public Visitors]
        P -->|Access Request & Approval| PRV[Approved Researchers]
    end

    subgraph Physical["4. Hardware Verification"]
        P -->|Generate QR & Printable Badge| QR[Laboratory QR Display]
        P -->|NTAG424 Cryptographic DNA| NFC[NTAG424 Software Cryptography]
    end
```

### A. Role-Based Lifecycle Management
- **Students:** Draft, refine, and submit project profiles; upload project deliverables; submit requests for private project resources and track their submitted access requests; download authoritative laboratory QR badges.
- **Faculty:** Review projects assigned within their engineering department; inspect private files; evaluate student submissions; record confidential review notes; approve or reject projects.
- **Institutional Administrators:** System-wide audit visibility; override authority on access requests; configuration of hardware tags and system parameters.

### B. Tiered Data Access Boundaries
- **Public Domain:** Basic project metadata (title, slug, academic year, category, tags, public summary, approved team members, faculty guides, and verified canonical QR verification status).
- **Protected Domain:** Full technical abstract, private circuit schematics, firmware source code repositories, reviewer notes, student roll numbers, and physical NFC cryptographic configuration.

### C. Physical Hardware & Visual Verification
- **Authoritative Canonical QR Registry Lookup:** Server-generated QR codes directing scanners to a public canonical verification URL (`/verify/qr/:identifier`). The public verification controller validates the QR identifier format and performs an authoritative database lookup for approved project records in MongoDB Atlas (`verificationMethod: QR_REGISTRY_RECORD`) with strict DTO privacy filtering. *(Note: Confirms institutional approval status in the database, but does not provide cryptographic anti-cloning protection).*
- **Printable Laboratory Badges:** Standardized laboratory display cards with QR badges formatted for A4 printing and benchtop mounting.
- **NXP NTAG424 DNA Cryptography (Software Architecture):** Advanced service-layer cryptographic verification utilizing Secure Unique NFC (SUN) dynamic CMAC validation and NXP AN10922 Section 2.2 AES-128 key diversification to verify simulated or future programmed hardware tags.

---

## 4. Current Implementation Status

| Milestone | Implementation State | Verification Status |
| :--- | :--- | :--- |
| **Phase 5: Authentication & Session Engine** | Fully implemented (bcrypt, MongoDB sessions, CSRF, RBAC) | Verified (15 test suites passed) |
| **Phase 6: Project Submission & Review** | Fully implemented (drafts, department review queues, status gates) | Verified (End-to-end audit passed) |
| **Phase 7A: Access Management** | Fully implemented (granular requests, faculty guide evaluation and institutional administrator override) | Verified (Access API suites passed) |
| **Phase 7B: Private S3 Storage (7B.1 / 7B.2A / 7B.2B)** | Fully implemented (SSE-S3 AES256, presigned download URLs clamped to 300s, atomic compensating rollback, AWS SDK v3 polymorphic command & aggregated client compatibility) | Verified: Phase 7B.1 mock suite passed (16 tests); Phase 7B.2A master offline architecture harness passed (117/117 assertions); Phase 7B.2B real AWS S3 integration test passed against isolated test bucket in `ap-southeast-2` (`testPhase7B2RealAwsS3.js`), verifying direct streaming upload, byte-matching, SSE-S3 AES256 encryption, public-access blocking (403), unauthorized access rejection (403), 300s presigned URL expiry, S3 deletion with MongoDB metadata cleanup, and compensating S3 rollback deletion on simulated DB failure. Recorded in commit `7e1ce8a6559b1a402e755fb479c3397d1744aa0b` on `main` (pushed to `origin/main`). Production-bucket testing and live production deployment are not claimed. |
| **Phase 7C: Frontend Integration** | Fully implemented (custom router, access management, dynamic modals) | Verified (Frontend suites passed) |
| **Phase 7D.2A: QR Verification Subsystem** | Fully implemented (canonical URL generator, PNG/SVG download, public DTO registry lookup) | Verified (QR test suites passed) |
| **Phase 7D.2B: NTAG424 DNA Cryptography** | Fully implemented in software (AES-128-CMAC, SUN verification, atomic CAS counters); Public NFC HTTP API is not implemented (internal service layer only) | Verified (Cryptographic test suite passed) |
| **Phase 7D.2C: Key Management & KMS** | Fully implemented in software (NXP AN10922 diversification, multi-version rotation, KMS adapter) | Vector suites passed (software/mock mode); Live AWS KMS verification is pending confirmation (`testPhase7D2CRealAwsKms.js` exists but live execution is not confirmed). Production AWS KMS CMK provisioning, alias management, and production IAM integration remain pending |
| **Phase 7D.2D: Verification Workflow & Badges**| Fully implemented (clipboard copy, student QR dashboard, printable badge) | Verified (Safe unit suites passed) |
| **Automated Database Backup** | Fully implemented (standalone script, conditional S3 upload, LaunchAgent) | Verified (Manual run & LaunchAgent loaded). Database restoration remains a manual administrative procedure; offline/USB backup remains deferred |
| **Physical Hardware Deployment** | Physical APDU programming & readback not implemented; pending physical reader/silicon tags | Hardware adapter strictly fails closed (HTTP 501 `PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED`) |

---

## 5. Documentation Map

- **[System Architecture Guide](architecture/system-architecture.md):** Deep architectural breakdown of frontend, backend, security boundaries, and cryptographic models.
- **[Local Development Setup](guides/development-setup.md):** Step-by-step developer environment setup, prerequisite verification, and startup instructions.
- **[Environment Variables Reference](reference/environment-variables.md):** Detailed specification of every frontend and backend configuration variable.
- **[API Reference](reference/api-reference.md):** Complete technical specification of all registered HTTP endpoints, request parameters, and response structures.
- **[Database Models Reference](reference/database-models.md):** Comprehensive reference for MongoDB collections, Mongoose schemas, indexes, and session management.

# EC LAB — REST API Reference Documentation

**Base URL:** `/api/v1`  
**API Specification Version:** 1.0.0  
**Implementation Status:** Fully Implemented & Grounded in Source Code  
**Document Scope:** Complete technical specification of all registered HTTP endpoints in the EC LAB application.

---

## 1. Document Overview

This document provides the definitive, implementation-grounded API reference for the Electronics and Communication Engineering Laboratory (EC LAB) platform. Every endpoint, request payload, query parameter, header, authorization rule, and response structure documented herein is verified directly against the running Express application and its underlying service layer.

### Base Service Configuration
* **Development Origin:** `http://localhost:5001` (Backend API) / `http://localhost:5173` (Frontend Web Client)
* **Production Origin:** Defined by institutional DNS and reverse proxy configuration
* **Routing Prefix:** `/api/v1`
* **Transport:** HTTPS strictly enforced in production

---

## 2. Master Endpoint Inventory Summary (25 Endpoints)

Across the application, exactly **25 distinct HTTP endpoints** (unique combinations of HTTP Method and Absolute Path) are registered in Express.

| Category | Count | Route Prefix | Primary Handlers / Router File |
| :--- | :---: | :--- | :--- |
| **1. System Health** | 1 | `/api/v1/health` | Direct Express handler in [`backend/src/app.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L110) |
| **2. Authentication & Session** | 5 | `/api/v1/auth` | [`backend/src/routes/authRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js) |
| **3. Student Submissions** | 2 | `/api/v1/projects` | [`backend/src/routes/projectRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L23-L36) |
| **4. Faculty & Admin Review** | 2 | `/api/v1/projects` | [`backend/src/routes/projectRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L60-L72) |
| **5. Private Files & Storage** | 5 | `/api/v1/projects` | [`backend/src/routes/projectRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L84-L117) |
| **6. Access Request Management** | 6 | `/api/v1/projects`, `/api/v1/access-requests` | [`backend/src/routes/projectRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L120) & [`backend/src/routes/accessRequestRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js) |
| **7. Public Project Repository** | 3 | `/api/v1/projects` | [`backend/src/routes/projectRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L131-L133) |
| **8. Public Verification** | 1 | `/api/v1/verify` | [`backend/src/routes/verificationRoutes.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/verificationRoutes.js#L14) |
| **Total** | **25** | | |

---

## 3. Global Architecture & Security Behaviors

### 3.1 Authentication & Session Management
* **Engine:** Server-side sessions managed by `express-session` and persisted in MongoDB Atlas via `connect-mongo` in the `sessions` collection ([`app.js#L79-L84`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L79-L84)).
* **Session Cookie:**
  * **Name:** `eclab.sid`
  * **Lifetime:** 7 days (`604,800,000` ms)
  * **Flags:** `httpOnly: true`, `sameSite: 'lax'` (configurable via `COOKIE_SAMESITE`), `path: '/'`, `secure: true` in production (`process.env.NODE_ENV === 'production'`).
  * **Rolling Sessions:** `rolling: true` ensures active sessions are continuously extended upon legitimate user activity.
* **Authentication Middleware (`requireAuth`):**
  * Validates the presence of `req.session.userId`.
  * Fetches the live user document from MongoDB ([`authMiddleware.js#L19`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/authMiddleware.js#L19)) to ensure the account has not been deactivated (`isActive: false`) or deleted. Stale session claims are discarded immediately.
  * Injects `req.user` into the Express request context.

### 3.2 Synchronizer Token CSRF Defense
EC LAB implements a strict Synchronizer Token Pattern to protect state-changing endpoints against Cross-Site Request Forgery ([`csrfMiddleware.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/csrfMiddleware.js)):
* **Token Specifications:** 32 cryptographically strong pseudo-random bytes generated via `crypto.randomBytes(32)` represented as a 64-character hexadecimal string.
* **Comparison Safety:** Token comparisons utilize constant-time string comparison (`crypto.timingSafeEqual`) to prevent timing side-channel attacks ([`csrfMiddleware.js#L18-L32`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/csrfMiddleware.js#L18-L32)).
* **Header / Body Support:** The client passes the token via the `x-csrf-token` HTTP request header or within the JSON body under the `_csrf` property.
* **Middleware Differentiation:**
  1. `verifyCsrf`: Enforced on all authenticated mutating endpoints (`POST`, `PATCH`, `DELETE`). Requests lacking a valid session token or presenting an invalid client token are rejected with `403 Forbidden`.
  2. `verifyLoginCsrf`: Enforced on public authentication routes (`POST /signup`, `POST /login`). Defends against Login CSRF if a session token was previously issued, while permitting fresh unauthenticated clients to establish a new session ([`csrfMiddleware.js#L66-L77`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/csrfMiddleware.js#L66-L77)).

### 3.3 Roles and Permission Hierarchy
The platform establishes three primary institutional roles:
* `student`: Default role assigned upon public self-registration. Permitted to submit project proposals, view their own submissions, check access status, request private resources, and manage files on projects they own or collaborate on.
* `faculty`: Academic guide role. Permitted to review submitted student projects in their department, supervise laboratory research, and approve/reject/revoke access requests for supervised projects.
* `admin`: Laboratory system administrator. Enjoys complete institutional oversight, including global review queues, unrestricted file download, upload management, and administrative override for access requests.

#### Private Resource Access Levels (`ACCESS_LEVELS`)
1. `view_private_docs`: Permits viewing metadata and non-restricted documentation for private files.
2. `download_schematics_and_code`: Complete access level permitting viewing of metadata AND generation of presigned AWS S3 download URLs for raw circuit schematics, source code archives, and design files. Satisfies `view_private_docs`.

#### Inherent vs. Granted Permissions Matrix
| Principal / Actor | Inherent View Rights | Inherent Download Rights | File Upload Rights | File Delete Rights | Review Submissions | Decide Access Requests |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Administrator (`admin`)** | Yes | Yes | Yes | Yes | Yes (Global) | Yes (Global) |
| **Project Owner (`submittedBy`)** | Yes | Yes | Yes | Yes | No (Self-review forbidden) | No (Self-review forbidden) |
| **Linked Team Member (`teamMembers`)** | Yes | **Yes** | **Yes** | No | No | No |
| **Linked Faculty Guide (`facultyGuides`)** | Yes | **Yes** | No | No | Yes (Assigned) | Yes (Assigned) |
| **External User (with Approved Grant)** | If granted | If granted | No | No | No | No |
| **External User (Pending/Rejected/None)** | No | No | No | No | No | No |

> [!NOTE]
> **Team Member Inherent Download Permission:** As verified in [`backend/src/services/projectAccessService.js#L100-L114`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/projectAccessService.js#L100-L114), assigned team members (`project.teamMembers[].user`) have inherent `ACCESS_LEVELS.DOWNLOAD_ALL` authorization. They do not require a separate access request to download project schematics or code.
>
> **Self-Review Prohibition:** In accordance with academic governance, project owners can never review their own submissions ([`projectController.js#L628-L633`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L628-L633)) or decide third-party access requests for their own projects ([`projectAccessRequestService.js#L57-L61`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/projectAccessRequestService.js#L57-L61)). Student peer approval is not implemented.

### 3.4 Rate Limiting & DoS Protection
Rate limiters are implemented in-memory using `express-rate-limit` ([`rateLimiter.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/rateLimiter.js) & [`fileUploadMiddleware.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/fileUploadMiddleware.js)):
* **General API Limiter (`generalLimiter`):** 300 requests per 15-minute window per IP. Protects application capacity. Explicitly skips `/api/v1/health`.
* **Authentication Limiter (`authLimiter`):** 15 attempts per 15-minute window per IP. Applied to `/api/v1/auth/login` and `/api/v1/auth/signup`.
* **Public QR Verification Limiter (`qrVerificationLimiter`):** 60 requests per 15-minute window per IP. Applied to `/api/v1/verify/qr/:qrCodeIdentifier` and `/api/v1/projects/:id/qrcode`.
* **Upload Limiter (`uploadLimiter`):** 30 upload requests per 15-minute window per IP. Applied to `POST /api/v1/projects/:id/files`.
* **Upload Concurrency Limiter (`uploadConcurrencyLimiter`):** Hard limit of **2 simultaneous in-flight multipart file uploads per Node.js process** ([`fileUploadMiddleware.js#L132-L158`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/middlewares/fileUploadMiddleware.js#L132-L158)). Excess requests receive `429 Too Many Requests`.
* **Body Size Limit:** `express.json({ limit: '50kb' })` protects JSON endpoints from payload memory exhaustion.

### 3.5 Common Error Response Conventions
All API responses follow standard JSend-style formatting:
* **Client Errors (`4xx`):**
  ```json
  {
    "status": "fail",
    "message": "Human-readable explanation of validation or authorization failure",
    "reason": "machine_readable_error_code"
  }
  ```
* **Server Errors (`5xx`):**
  ```json
  {
    "status": "error",
    "message": "Internal server error"
  }
  ```
  *(In production environments, unhandled internal server error messages are masked as `"An unexpected internal server error occurred"` to prevent database or stack trace leakage).*

---

## 4. Complete Endpoint Reference (All 25 Endpoints)

---

### Group 1: System Health (1 Endpoint)

#### `GET /api/v1/health`
* **Source:** [`backend/src/app.js#L110-L116`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L110-L116)
* **Description:** Basic liveness and readiness probe for load balancers and deployment monitors.
* **Authentication:** None (Public).
* **CSRF Protection:** Exempt.
* **Rate Limiting:** Explicitly bypassed by `generalLimiter`.
* **Request Headers / Parameters:** None.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "ok",
    "message": "EC LAB API is running",
    "timestamp": "2026-11-05T22:00:00.000Z"
  }
  ```

---

### Group 2: Authentication & Session Lifecycle (5 Endpoints)

#### `GET /api/v1/auth/csrf-token`
* **Source:** [`backend/src/routes/authRoutes.js#L20`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js#L20); [`backend/src/controllers/authController.js#L23-L41`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L23-L41)
* **Description:** Retrieves or generates a 64-hexadecimal character CSRF synchronizer token bound to the current session.
* **Authentication:** None (Establishes anonymous session if not present).
* **CSRF Protection:** Exempt (Issues the CSRF token).
* **Rate Limiting:** Governed by `generalLimiter` (300 req / 15 min).
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "csrfToken": "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0"
    }
  }
  ```

#### `POST /api/v1/auth/signup`
* **Source:** [`backend/src/routes/authRoutes.js#L23`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js#L23); [`backend/src/controllers/authController.js#L47-L178`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L47-L178)
* **Description:** Registers a new academic student account. Public registration strictly assigns the `student` role; client-supplied role elevations are ignored. Passwords are encrypted using bcrypt (cost factor 12). Automatically regenerates the session ID to prevent session fixation.
* **Authentication:** None (Public).
* **CSRF Protection:** Enforced via `verifyLoginCsrf`.
* **Rate Limiting:** Enforced via `authLimiter` (15 attempts / 15 min per IP).
* **Request Body:**
  ```json
  {
    "name": "Jane Doe",
    "email": "jane.doe@institution.edu",
    "password": "Password123!",
    "department": "Electronics & Communication Engineering",
    "rollNumber": "ECE2026-042",
    "_csrf": "optional_if_header_omitted"
  }
  ```
  *Validation Rules:*
  * `name`: String, 2–100 characters.
  * `email`: String, valid academic email regex (`EMAIL_REGEX`), unique in database.
  * `password`: String, 8–128 characters, requires at least 1 uppercase letter, 1 lowercase letter, and 1 number.
  * `department`: String, optional (defaults to `'Electronics & Communication Engineering'`).
  * `rollNumber`: String, optional, converted to uppercase, unique in database.
* **Success Response (`201 Created`):**
  ```json
  {
    "status": "success",
    "message": "Account registered successfully",
    "data": {
      "user": {
        "id": "6724abcdef12345678901234",
        "name": "Jane Doe",
        "email": "jane.doe@institution.edu",
        "role": "student",
        "department": "Electronics & Communication Engineering",
        "rollNumber": "ECE2026-042",
        "isActive": true,
        "isEmailVerified": false,
        "createdAt": "2026-11-05T22:00:00.000Z"
      },
      "csrfToken": "b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3"
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Password complexity unmet or invalid email format.
  * `403 Forbidden`: Invalid or missing CSRF token for pre-existing session.
  * `409 Conflict`: Account with this email or roll number already exists.
  * `429 Too Many Requests`: Rate limit exceeded.

#### `POST /api/v1/auth/login`
* **Source:** [`backend/src/routes/authRoutes.js#L26`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js#L26); [`backend/src/controllers/authController.js#L184-L246`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L184-L246)
* **Description:** Authenticates user credentials, verifies active status, regenerates the session ID to mitigate session fixation attacks, binds `userId` to the session, and sets the `eclab.sid` cookie.
* **Authentication:** None (Public).
* **CSRF Protection:** Enforced via `verifyLoginCsrf`.
* **Rate Limiting:** Enforced via `authLimiter` (15 attempts / 15 min per IP).
* **Request Body:**
  ```json
  {
    "email": "jane.doe@institution.edu",
    "password": "Password123!"
  }
  ```
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Authenticated successfully",
    "data": {
      "user": {
        "id": "6724abcdef12345678901234",
        "name": "Jane Doe",
        "email": "jane.doe@institution.edu",
        "role": "student",
        "department": "Electronics & Communication Engineering",
        "rollNumber": "ECE2026-042",
        "isActive": true,
        "isEmailVerified": false,
        "createdAt": "2026-11-05T22:00:00.000Z"
      },
      "csrfToken": "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4"
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Email and password required.
  * `401 Unauthorized`: Invalid email or password, or account is deactivated (`isActive: false`).
  * `403 Forbidden`: Missing or invalid CSRF token on an established session.
  * `429 Too Many Requests`: Rate limit exceeded.

#### `GET /api/v1/auth/me`
* **Source:** [`backend/src/routes/authRoutes.js#L29`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js#L29); [`backend/src/controllers/authController.js#L252-L291`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L252-L291)
* **Description:** Retrieves the authenticated caller's profile verified against live MongoDB records.
* **Authentication:** Required (`requireAuth`).
* **CSRF Protection:** Exempt (Safe `GET`).
* **Rate Limiting:** Governed by `generalLimiter`.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "user": {
        "id": "6724abcdef12345678901234",
        "name": "Jane Doe",
        "email": "jane.doe@institution.edu",
        "role": "student",
        "department": "Electronics & Communication Engineering",
        "rollNumber": "ECE2026-042",
        "isActive": true,
        "isEmailVerified": false,
        "createdAt": "2026-11-05T22:00:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `401 Unauthorized`: No active session cookie or user account no longer active.

#### `POST /api/v1/auth/logout`
* **Source:** [`backend/src/routes/authRoutes.js#L32`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/authRoutes.js#L32); [`backend/src/controllers/authController.js#L297-L318`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L297-L318)
* **Description:** Destroys server-side session document in MongoDB Atlas and clears the `eclab.sid` cookie.
* **Authentication:** Required.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Rate Limiting:** Governed by `generalLimiter`.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Logged out successfully"
  }
  ```

---

### Group 3: Student Submissions (2 Endpoints)

#### `POST /api/v1/projects`
* **Source:** [`backend/src/routes/projectRoutes.js#L23-L29`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L23-L29); [`backend/src/controllers/projectController.js#L209-L435`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L209-L435)
* **Description:** Submits a new student project proposal into the faculty review queue (`status: 'submitted'`). Automatically generates a 32-hexadecimal character unique QR identifier (`qrCodeIdentifier`).
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `student` or `admin` (`requireRole('student', 'admin')`).
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Rate Limiting:** Governed by `generalLimiter`.
* **Request Body:**
  ```json
  {
    "title": "Edge AI Embedded Vision for Autonomous Rover",
    "summary": "Compact embedded system utilizing neural acceleration on Edge TPU for obstacle navigation.",
    "abstract": "This project presents an energy-efficient autonomous robotic rover platform equipped with custom embedded vision sensors...",
    "academicYear": "2025-2026",
    "semester": 8,
    "laboratory": "Embedded Systems and Robotics Laboratory",
    "category": "Edge AI & Computer Vision",
    "department": "Electronics & Communication Engineering",
    "tags": ["edge-ai", "robotics", "embedded-systems", "tpu"],
    "publicDemoVideoUrl": "https://youtu.be/exampleDemo",
    "flowchartImageUrl": "https://eclab.institution.edu/assets/flowchart.png",
    "sourceCodeRepository": {
      "url": "https://github.com/institution/rover-firmware",
      "isPrivate": true,
      "accessNotes": "Access available upon approved faculty request."
    },
    "teamMembers": [
      {
        "name": "Jane Doe",
        "rollNumber": "ECE2026-042",
        "contribution": "Embedded neural inference firmware"
      }
    ],
    "facultyGuides": [
      {
        "name": "Dr. Alan Turing",
        "designation": "Professor",
        "department": "Electronics & Communication Engineering"
      }
    ]
  }
  ```
  *Allowed Categories:* `'Embedded Systems'`, `'IoT & Smart Systems'`, `'VLSI & Microelectronics'`, `'Robotics & Automation'`, `'Communication & Signal Processing'`, `'Edge AI & Computer Vision'`, `'Power Electronics & Renewable Energy'`.
* **Success Response (`201 Created`):**
  ```json
  {
    "status": "success",
    "message": "Project submitted successfully for faculty review",
    "data": {
      "project": {
        "id": "672500000000000000000001",
        "title": "Edge AI Embedded Vision for Autonomous Rover",
        "slug": "edge-ai-embedded-vision-for-autonomous-rover",
        "academicYear": "2025-2026",
        "semester": 8,
        "department": "Electronics & Communication Engineering",
        "laboratory": "Embedded Systems and Robotics Laboratory",
        "summary": "Compact embedded system utilizing neural acceleration...",
        "abstract": "This project presents an energy-efficient...",
        "category": "Edge AI & Computer Vision",
        "tags": ["edge-ai", "robotics", "embedded-systems", "tpu"],
        "status": "submitted",
        "qrCodeIdentifier": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "canonicalUrl": null,
        "submittedBy": "6724abcdef12345678901234",
        "createdAt": "2026-11-05T22:15:00.000Z",
        "updatedAt": "2026-11-05T22:15:00.000Z"
      }
    }
  }
  ```

#### `GET /api/v1/projects/my-submissions`
* **Source:** [`backend/src/routes/projectRoutes.js#L31-L36`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L31-L36); [`backend/src/controllers/projectController.js#L442-L490`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L442-L490)
* **Description:** Retrieves all project submissions authored by the authenticated student or admin, across all statuses (`submitted`, `under_review`, `approved`, `rejected`).
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `student` or `admin`.
* **CSRF Protection:** Exempt (Safe `GET`).
* **Rate Limiting:** Governed by `generalLimiter`.
* **Query Parameters:** `page` (default 1), `limit` (default 10, max 50).
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "projects": [
        {
          "id": "672500000000000000000001",
          "title": "Edge AI Embedded Vision for Autonomous Rover",
          "slug": "edge-ai-embedded-vision-for-autonomous-rover",
          "status": "submitted",
          "qrCodeIdentifier": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "reviewFeedback": null,
          "createdAt": "2026-11-05T22:15:00.000Z"
        }
      ],
      "pagination": {
        "total": 1,
        "page": 1,
        "limit": 10,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      }
    }
  }
  ```

---

### Group 4: Faculty & Admin Review Workflow (2 Endpoints)

#### `GET /api/v1/projects/review-queue`
* **Source:** [`backend/src/routes/projectRoutes.js#L60-L64`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L60-L64); [`backend/src/controllers/projectController.js#L496-L602`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L496-L602)
* **Description:** Retrieves pending project submissions awaiting faculty or administrative evaluation. Scoped strictly by role: faculty guides only see submissions for which they are the assigned supervisor; administrators possess global queue oversight. Self-submissions are excluded.
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` or `admin`.
* **CSRF Protection:** Exempt.
* **Query Parameters:**
  * `page`: Integer (default 1)
  * `limit`: Integer (default 10, max 50)
  * `status`: `'submitted'`, `'under_review'`, `'approved'`, `'rejected'`, or `'all'` (defaults to `['submitted', 'under_review']`)
  * `department`: Filter by academic department
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "projects": [
        {
          "id": "672500000000000000000001",
          "title": "Edge AI Embedded Vision for Autonomous Rover",
          "slug": "edge-ai-embedded-vision-for-autonomous-rover",
          "category": "Edge AI & Computer Vision",
          "status": "submitted",
          "submittedBy": {
            "id": "6724abcdef12345678901234",
            "name": "Jane Doe",
            "email": "jane.doe@institution.edu",
            "rollNumber": "ECE2026-042",
            "department": "Electronics & Communication Engineering"
          },
          "createdAt": "2026-11-05T22:15:00.000Z"
        }
      ],
      "pagination": {
        "total": 1,
        "page": 1,
        "limit": 10,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      }
    }
  }
  ```

#### `PATCH /api/v1/projects/:id/review`
* **Source:** [`backend/src/routes/projectRoutes.js#L67-L72`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L67-L72); [`backend/src/controllers/projectController.js#L608-L780`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L608-L780)
* **Description:** Executes state transition on a project proposal. Enforces strict review pipeline: `submitted` $\rightarrow$ `under_review` $\rightarrow$ `approved` | `rejected`. Rejection requires mandatory review feedback (min 10 characters). Once finalized (`approved` or `rejected`), decisions are immutable. Self-review by project owners is strictly prohibited.
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` (assigned guide only) or `admin`.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Route Parameter:** `:id` — MongoDB ObjectId of the Project.
* **Request Body:**
  ```json
  {
    "status": "approved",
    "reviewFeedback": "Excellent schematic design and comprehensive hardware test methodology."
  }
  ```
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Project review updated successfully to 'approved'",
    "data": {
      "project": {
        "id": "672500000000000000000001",
        "title": "Edge AI Embedded Vision for Autonomous Rover",
        "status": "approved",
        "reviewedBy": {
          "id": "6724faculty1234567890123",
          "name": "Dr. Alan Turing",
          "role": "faculty"
        },
        "reviewedAt": "2026-11-05T22:30:00.000Z",
        "reviewFeedback": "Excellent schematic design...",
        "canonicalUrl": "https://eclab.institution.edu/verify/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Invalid transition, duplicate decision, or missing feedback on rejection.
  * `403 Forbidden`: Unassigned faculty, student, or attempt to review own project.
  * `404 Not Found`: Project not found.

---

### Group 5: Private Files, Uploads & Downloads (5 Endpoints)

#### `GET /api/v1/projects/:id/access-status`
* **Source:** [`backend/src/routes/projectRoutes.js#L84`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L84); [`backend/src/controllers/projectAccessController.js#L45-L95`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L45-L95)
* **Description:** Checks the authenticated caller's effective access level (`owner`, `team_member`, `faculty_guide`, `admin`, `approved_grant`, or `none`) and returns any active access request records.
* **Authentication:** Required (`requireAuth`).
* **CSRF Protection:** Exempt (Safe `GET`).
* **Route Parameter:** `:id` — MongoDB ObjectId or unique slug.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "access": {
        "isAuthorized": true,
        "canViewPrivateDocs": true,
        "canDownloadSchematicsAndCode": true,
        "accessLevel": "download_schematics_and_code",
        "reason": "team_member",
        "expiresAt": null,
        "activeRequest": null
      }
    }
  }
  ```

#### `GET /api/v1/projects/:id/files`
* **Source:** [`backend/src/routes/projectRoutes.js#L90`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L90); [`backend/src/controllers/projectAccessController.js#L102-L130`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L102-L130)
* **Description:** Lists metadata for private files associated with the project. Internal S3 storage keys and raw bucket URLs are strictly scrubbed and excluded via `toPrivateDocumentListDTO`.
* **Authentication:** Required (`requireAuth`).
* **Authorization:** Requires `view_private_docs` permission or higher (inherent for owners, team members, faculty guides, admins; or approved access grant).
* **CSRF Protection:** Exempt.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "files": [
        {
          "id": "6725000000000000000000f1",
          "title": "Rover Motor Controller Schematics",
          "fileType": "schematic",
          "originalFileName": "motor_controller_v2.pdf",
          "mimeType": "application/pdf",
          "fileSizeBytes": 2457600,
          "uploadedAt": "2026-11-05T22:20:00.000Z"
        }
      ]
    }
  }
  ```
* **Common Error Responses:**
  * `403 Forbidden`: Missing approved access grant or unapproved project.

#### `POST /api/v1/projects/:id/files`
* **Source:** [`backend/src/routes/projectRoutes.js#L96-L104`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L96-L104); [`backend/src/controllers/projectAccessController.js#L563-L677`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L563-L677)
* **Description:** Securely uploads a private project document to AWS S3 and registers its subdocument in MongoDB.
* **Upload Pipeline & Invariants:**
  1. **Pre-Multer Authorization:** Checked via `requireProjectUploadAccess` before buffering multipart data to prevent DoS.
  2. **Authorized Principals:** Project owner, linked team members, and admins. Assigned faculty guides are excluded from uploading.
  3. **File Size Limit:** Hard cap of **50 MB** (`52,428,800` bytes).
  4. **Concurrency:** Maximum 2 concurrent uploads per Node.js process (`uploadConcurrencyLimiter`).
  5. **Direct Streaming:** Bytes are streamed through the backend memory buffer to S3 using `PutObjectCommand`. Uploads are **NOT** presigned direct uploads.
  6. **Server-Side Storage Key:** Generated server-side with random bytes (`projects/<id>/<random-hex>.<ext>`).
  7. **Atomic Rollback:** If MongoDB document update fails after S3 upload, the service automatically deletes the orphaned S3 object to preserve consistency.
* **Authentication:** Required (`requireAuth`).
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Rate Limiting:** `uploadLimiter` (30 req / 15 min per IP) + `uploadConcurrencyLimiter` (max 2 active).
* **Content-Type:** `multipart/form-data`.
* **Request Fields:**
  * `file`: Binary file stream (max 50 MB).
  * `title`: String, 3–100 characters.
  * `fileType`: String (`'schematic'`, `'source_code'`, `'cad_model'`, `'pcb_layout'`, `'test_report'`, `'documentation'`).
* **Success Response (`201 Created`):**
  ```json
  {
    "status": "success",
    "message": "Private document uploaded and secured successfully",
    "data": {
      "file": {
        "id": "6725000000000000000000f1",
        "title": "Rover Motor Controller Schematics",
        "fileType": "schematic",
        "originalFileName": "motor_controller_v2.pdf",
        "mimeType": "application/pdf",
        "fileSizeBytes": 2457600,
        "uploadedAt": "2026-11-05T22:20:00.000Z"
      }
    }
  }
  ```

#### `GET /api/v1/projects/:id/files/:fileId/download`
* **Source:** [`backend/src/routes/projectRoutes.js#L107-L110`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L107-L110); [`backend/src/controllers/projectAccessController.js#L685-L741`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L685-L741)
* **Description:** Generates a short-lived AWS S3 presigned `GetObject` download URL for authorized users.
* **Authentication:** Required (`requireAuth`).
* **Authorization:** Requires `download_schematics_and_code` permission. Inherent for project owner, linked team members, linked faculty guides, and admins; requires an approved `download_schematics_and_code` access grant for external users.
* **Presigned URL Expiry Invariant:**
  * **Effective Expiry:** Exactly **300 seconds (5 minutes)**.
  * **Enforcement:** Enforced in code by [`backend/src/controllers/projectAccessController.js#L727`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L727) passing `expiresIn: 300`, and hard-clamped in [`backend/src/services/s3StorageService.js#L213-L216`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L213-L216) via $\min(\max(1, \text{expiresIn}), 300)$. Expiration values greater than 300 seconds are strictly impossible.
* **Audit Trail:** URL generation is performed in-memory without persistent download logging.
* **CSRF Protection:** Exempt (Safe `GET`).
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "downloadUrl": "<presigned-s3-download-url>",
      "expiresInSeconds": 300,
      "file": {
        "id": "6725000000000000000000f1",
        "title": "Rover Motor Controller Schematics",
        "fileType": "schematic",
        "originalFileName": "motor_controller_v2.pdf",
        "mimeType": "application/pdf",
        "fileSizeBytes": 2457600,
        "uploadedAt": "2026-11-05T22:20:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `403 Forbidden` (`reason: 'insufficient_access_level'`): User holds `view_private_docs` only, which is insufficient for downloading raw files.
  * `403 Forbidden` (`reason: 'permission_expired'`): Grant expiration date has passed.
  * `404 Not Found`: Project or file subdocument not found.

#### `DELETE /api/v1/projects/:id/files/:fileId`
* **Source:** [`backend/src/routes/projectRoutes.js#L113-L117`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L113-L117); [`backend/src/controllers/projectAccessController.js#L748-L801`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L748-L801)
* **Description:** Permanently deletes a private file object from AWS S3 and pulls the subdocument from MongoDB. Restricted strictly to the project owner and administrators.
* **Authentication:** Required (`requireAuth`).
* **Authorization:** Project owner (`submittedBy`) or administrator only. Team members cannot delete files.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Private document removed successfully"
  }
  ```
* **Common Error Responses:**
  * `403 Forbidden`: Caller is not the project owner or administrator.
  * `404 Not Found`: File not found in project.

---

### Group 6: Access Request & Permission Management (6 Endpoints)

#### `POST /api/v1/projects/:id/access-requests`
* **Source:** [`backend/src/routes/projectRoutes.js#L120-L124`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L120-L124); [`backend/src/controllers/projectAccessController.js#L136-L202`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L136-L202)
* **Description:** Submits a formal request for access to an approved project's private resources. Creates a `ProjectAccess` record in `pending` status.
* **Authentication:** Required (`requireAuth`).
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Route Parameter:** `:id` — MongoDB ObjectId or unique slug.
* **Request Body:**
  ```json
  {
    "accessLevel": "download_schematics_and_code",
    "purpose": "Academic review for senior capstone research on motor driver optimization."
  }
  ```
  *Validation Rules:*
  * `accessLevel`: `'view_private_docs'` or `'download_schematics_and_code'` (default: `'view_private_docs'`).
  * `purpose`: String, required, 1–500 characters.
* **Success Response (`201 Created`):**
  ```json
  {
    "status": "success",
    "message": "Access request submitted successfully",
    "data": {
      "request": {
        "id": "6725000000000000000000a1",
        "project": {
          "id": "672500000000000000000001",
          "title": "Edge AI Embedded Vision for Autonomous Rover",
          "slug": "edge-ai-embedded-vision-for-autonomous-rover",
          "department": "Electronics & Communication Engineering",
          "academicYear": "2025-2026",
          "category": "Edge AI & Computer Vision"
        },
        "user": {
          "id": "6724user9876543210987654",
          "name": "Bob Smith",
          "email": "bob.smith@institution.edu",
          "rollNumber": "ECE2026-088",
          "department": "Electronics & Communication Engineering"
        },
        "accessLevel": "download_schematics_and_code",
        "status": "pending",
        "purpose": "Academic review for senior capstone research...",
        "decidedBy": null,
        "decidedAt": null,
        "expiresAt": null,
        "rejectionReason": null,
        "revocationReason": null,
        "createdAt": "2026-11-05T22:25:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Invalid access level or missing purpose.
  * `409 Conflict`: User already possesses an active pending request or valid approved grant for this project.

#### `GET /api/v1/access-requests/my-requests`
* **Source:** [`backend/src/routes/accessRequestRoutes.js#L18-L22`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js#L18-L22); [`backend/src/controllers/projectAccessController.js#L204-L253`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L204-L253)
* **Description:** Retrieves all access requests submitted by the currently logged-in user across all laboratory projects.
* **Authentication:** Required (`requireAuth`).
* **CSRF Protection:** Exempt (Safe `GET`).
* **Query Parameters:** `page` (default 1), `limit` (default 10, max 50), `status` (`'pending'`, `'approved'`, `'rejected'`, `'revoked'`, `'expired'`).
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "requests": [
        {
          "id": "6725000000000000000000a1",
          "project": {
            "id": "672500000000000000000001",
            "title": "Edge AI Embedded Vision for Autonomous Rover",
            "slug": "edge-ai-embedded-vision-for-autonomous-rover"
          },
          "accessLevel": "download_schematics_and_code",
          "status": "approved",
          "expiresAt": "2026-12-05T22:25:00.000Z",
          "createdAt": "2026-11-05T22:25:00.000Z"
        }
      ],
      "pagination": {
        "total": 1,
        "page": 1,
        "limit": 10,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      }
    }
  }
  ```

#### `GET /api/v1/access-requests/queue`
* **Source:** [`backend/src/routes/accessRequestRoutes.js#L28-L33`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js#L28-L33); [`backend/src/controllers/projectAccessController.js#L263-L360`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L263-L360)
* **Description:** Retrieves the access request management queue for faculty guides and administrators. Scoped by role: faculty guides only see requests for supervised projects; administrators see the entire institutional queue. Excludes requests submitted by the reviewer.
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` or `admin`.
* **CSRF Protection:** Exempt.
* **Query Parameters:** `page` (default 1), `limit` (default 10, max 50), `status` (default `'pending'`; accepts `'all'` or specific statuses), `projectId`.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "requests": [
        {
          "id": "6725000000000000000000a1",
          "project": {
            "id": "672500000000000000000001",
            "title": "Edge AI Embedded Vision for Autonomous Rover"
          },
          "user": {
            "id": "6724user9876543210987654",
            "name": "Bob Smith",
            "email": "bob.smith@institution.edu"
          },
          "accessLevel": "download_schematics_and_code",
          "status": "pending",
          "purpose": "Academic review for senior capstone research..."
        }
      ],
      "pagination": {
        "total": 1,
        "page": 1,
        "limit": 10,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      }
    }
  }
  ```

#### `PATCH /api/v1/access-requests/:id/approve`
* **Source:** [`backend/src/routes/accessRequestRoutes.js#L41-L46`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js#L41-L46); [`backend/src/controllers/projectAccessController.js#L366-L420`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L366-L420)
* **Description:** Approves a pending access request, establishing an active grant with optional expiration timestamp (default: 30 days). Records reviewer ID and approval timestamp.
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` (assigned guide only) or `admin`. Project owners are prohibited from deciding requests.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Request Body:**
  ```json
  {
    "expiresAt": "2026-12-05T22:00:00.000Z"
  }
  ```
  *(Must be a valid ISO 8601 future date if provided).*
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Access request approved successfully",
    "data": {
      "grant": {
        "id": "6725000000000000000000a1",
        "status": "approved",
        "accessLevel": "download_schematics_and_code",
        "decidedBy": {
          "id": "6724faculty1234567890123",
          "name": "Dr. Alan Turing",
          "role": "faculty"
        },
        "decidedAt": "2026-11-05T22:30:00.000Z",
        "expiresAt": "2026-12-05T22:00:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Expiry timestamp in the past or invalid state transition.
  * `403 Forbidden`: Caller is not assigned faculty/admin, or project owner attempted self-approval.
  * `404 Not Found`: Request not found.
  * `409 Conflict`: Concurrent modification by another reviewer.

#### `PATCH /api/v1/access-requests/:id/reject`
* **Source:** [`backend/src/routes/accessRequestRoutes.js#L49-L54`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js#L49-L54); [`backend/src/controllers/projectAccessController.js#L426-L487`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L426-L487)
* **Description:** Rejects a pending access request. Requires mandatory, non-empty rejection reason (max 500 characters).
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` (assigned guide only) or `admin`.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Request Body:**
  ```json
  {
    "reason": "Request scope too broad. Please specify exact schematic modules required."
  }
  ```
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Access request rejected successfully",
    "data": {
      "record": {
        "id": "6725000000000000000000a1",
        "status": "rejected",
        "rejectionReason": "Request scope too broad...",
        "decidedBy": {
          "id": "6724faculty1234567890123",
          "name": "Dr. Alan Turing",
          "role": "faculty"
        },
        "decidedAt": "2026-11-05T22:30:00.000Z"
      }
    }
  }
  ```

#### `PATCH /api/v1/access-requests/:id/revoke`
* **Source:** [`backend/src/routes/accessRequestRoutes.js#L57-L62`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/accessRequestRoutes.js#L57-L62); [`backend/src/controllers/projectAccessController.js#L493-L555`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectAccessController.js#L493-L555)
* **Description:** Manually revokes an active approved grant prior to its expiration. Requires a mandatory revocation reason (max 500 characters). Immediately invalidates file access.
* **Authentication:** Required (`requireAuth`).
* **Role Requirement:** `faculty` (assigned guide only) or `admin`.
* **CSRF Protection:** Enforced via `verifyCsrf`.
* **Request Body:**
  ```json
  {
    "reason": "Laboratory research period concluded early."
  }
  ```
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "message": "Access grant revoked successfully",
    "data": {
      "record": {
        "id": "6725000000000000000000a1",
        "status": "revoked",
        "revocationReason": "Laboratory research period concluded early.",
        "decidedBy": {
          "id": "6724faculty1234567890123",
          "name": "Dr. Alan Turing",
          "role": "faculty"
        },
        "decidedAt": "2026-11-05T22:35:00.000Z"
      }
    }
  }
  ```

---

### Group 7: Public Project Repository & QR Badges (3 Endpoints)

#### `GET /api/v1/projects`
* **Source:** [`backend/src/routes/projectRoutes.js#L131`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L131); [`backend/src/controllers/projectController.js#L24-L97`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L24-L97)
* **Description:** Public catalog of approved academic projects. Sanitized using `toPublicProjectListDTO` to omit abstracts and private file references for bandwidth optimization.
* **Authentication:** None (Public).
* **CSRF Protection:** Exempt.
* **Query Parameters:**
  * `page`: Integer (default 1)
  * `limit`: Integer (default 10, max 50)
  * `category`: Filter by allowed category
  * `department`: Filter by department
  * `academicYear`: Filter by academic year (e.g., `2025-2026`)
  * `search`: Case-insensitive text search across `title`, `summary`, and `tags` (max 100 characters)
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "projects": [
        {
          "id": "672500000000000000000001",
          "title": "Edge AI Embedded Vision for Autonomous Rover",
          "slug": "edge-ai-embedded-vision-for-autonomous-rover",
          "academicYear": "2025-2026",
          "semester": 8,
          "department": "Electronics & Communication Engineering",
          "laboratory": "Embedded Systems and Robotics Laboratory",
          "summary": "Compact embedded system utilizing neural acceleration...",
          "category": "Edge AI & Computer Vision",
          "tags": ["edge-ai", "robotics", "embedded-systems", "tpu"],
          "publicDemoVideoUrl": "https://youtu.be/exampleDemo",
          "flowchartImageUrl": "https://eclab.institution.edu/assets/flowchart.png",
          "teamMembers": [
            {
              "name": "Jane Doe",
              "contribution": "Embedded neural inference firmware"
            }
          ],
          "facultyGuides": [
            {
              "name": "Dr. Alan Turing",
              "designation": "Professor",
              "department": "Electronics & Communication Engineering"
            }
          ],
          "qrCodeIdentifier": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "canonicalUrl": "https://eclab.institution.edu/verify/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "isApproved": true,
          "createdAt": "2026-11-05T22:15:00.000Z"
        }
      ],
      "pagination": {
        "total": 1,
        "page": 1,
        "limit": 10,
        "totalPages": 1,
        "hasNextPage": false,
        "hasPrevPage": false
      }
    }
  }
  ```

#### `GET /api/v1/projects/:id/qrcode`
* **Source:** [`backend/src/routes/projectRoutes.js#L132`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L132); [`backend/src/controllers/verificationController.js#L106-L168`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/verificationController.js#L106-L168)
* **Description:** Dynamically generates and streams a 2D QR barcode encoding the canonical verification URL (`${QR_CANONICAL_HOST}/verify/qr/:qrCodeIdentifier`). Must be registered before `/:slug` in Express routing to avoid route shadowing.
* **Authentication:** None (Public).
* **CSRF Protection:** Exempt.
* **Rate Limiting:** Enforced via `qrVerificationLimiter` (60 req / 15 min per IP).
* **Route Parameter:** `:id` — MongoDB ObjectId of an approved Project.
* **Query Parameters:**
  * `format`: `'svg'` (default, crisp vector) or `'png'` (raster buffer).
  * `download`: `'true'` or `'1'` sets `Content-Disposition: attachment; filename="eclab-qr-...";` defaults to `inline`.
* **Success Response (`200 OK`):**
  * **Headers (SVG):** `Content-Type: image/svg+xml; charset=utf-8`, `Cache-Control: public, max-age=3600, s-maxage=3600`.
  * **Headers (PNG):** `Content-Type: image/png`, `Cache-Control: public, max-age=3600, s-maxage=3600`.
  * **Body:** Raw binary PNG buffer or UTF-8 SVG XML string.
* **Common Error Responses:**
  * `400 Bad Request`: Invalid ObjectId or unsupported format (not `'svg'` or `'png'`).
  * `404 Not Found`: Project not found or project has not been approved.

#### `GET /api/v1/projects/:slug`
* **Source:** [`backend/src/routes/projectRoutes.js#L133`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/projectRoutes.js#L133); [`backend/src/controllers/projectController.js#L104-L148`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/projectController.js#L104-L148)
* **Description:** Retrieves the public project profile by URL slug. Includes the full abstract. Sanitized through `toPublicProjectDTO` to prevent leakage of internal review state, roll numbers, or private files.
* **Authentication:** None (Public).
* **CSRF Protection:** Exempt.
* **Route Parameter:** `:slug` — Canonical lowercase alphanumeric slug with hyphens.
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "project": {
        "id": "672500000000000000000001",
        "title": "Edge AI Embedded Vision for Autonomous Rover",
        "slug": "edge-ai-embedded-vision-for-autonomous-rover",
        "academicYear": "2025-2026",
        "semester": 8,
        "department": "Electronics & Communication Engineering",
        "laboratory": "Embedded Systems and Robotics Laboratory",
        "summary": "Compact embedded system utilizing neural acceleration...",
        "abstract": "This project presents an energy-efficient autonomous robotic rover platform equipped with custom embedded vision sensors...",
        "category": "Edge AI & Computer Vision",
        "tags": ["edge-ai", "robotics", "embedded-systems", "tpu"],
        "publicDemoVideoUrl": "https://youtu.be/exampleDemo",
        "flowchartImageUrl": "https://eclab.institution.edu/assets/flowchart.png",
        "teamMembers": [
          {
            "name": "Jane Doe",
            "contribution": "Embedded neural inference firmware"
          }
        ],
        "facultyGuides": [
          {
            "name": "Dr. Alan Turing",
            "designation": "Professor",
            "department": "Electronics & Communication Engineering"
          }
        ],
        "qrCodeIdentifier": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "canonicalUrl": "https://eclab.institution.edu/verify/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "isApproved": true,
        "createdAt": "2026-11-05T22:15:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `404 Not Found`: Project slug does not exist or corresponds to an unapproved submission.

---

### Group 8: Public Academic Project Verification (1 Endpoint)

#### `GET /api/v1/verify/qr/:qrCodeIdentifier`
* **Source:** [`backend/src/routes/verificationRoutes.js#L14-L18`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/routes/verificationRoutes.js#L14-L18); [`backend/src/controllers/verificationController.js#L27-L99`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/verificationController.js#L27-L99)
* **Description:** Public academic verification gateway. Performs an Authoritative Canonical QR Registry Lookup against MongoDB. Validates the 32-character hexadecimal identifier and returns public metadata for approved academic projects.
* **Authentication:** None (Public).
* **CSRF Protection:** Exempt.
* **Rate Limiting:** Enforced via `qrVerificationLimiter` (60 verification scans / 15 min per IP).
* **Anti-Caching Headers:** Emits `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`, `Pragma: no-cache`, `Expires: 0` to ensure real-time status reflection.
* **Route Parameter:** `:qrCodeIdentifier` — 32-character hexadecimal string (`/^[a-f0-9]{32}$/i`).
* **Success Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "verification": {
        "verificationMethod": "QR_REGISTRY_RECORD",
        "verified": true,
        "verifiedAt": "2026-11-05T22:35:00.000Z",
        "canonicalUrl": "https://eclab.institution.edu/verify/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90"
      },
      "project": {
        "id": "672500000000000000000001",
        "title": "Edge AI Embedded Vision for Autonomous Rover",
        "slug": "edge-ai-embedded-vision-for-autonomous-rover",
        "academicYear": "2025-2026",
        "semester": 8,
        "department": "Electronics & Communication Engineering",
        "laboratory": "Embedded Systems and Robotics Laboratory",
        "summary": "Compact embedded system utilizing neural acceleration...",
        "abstract": "This project presents an energy-efficient...",
        "category": "Edge AI & Computer Vision",
        "tags": ["edge-ai", "robotics", "embedded-systems", "tpu"],
        "teamMembers": [
          {
            "name": "Jane Doe",
            "contribution": "Embedded neural inference firmware"
          }
        ],
        "facultyGuides": [
          {
            "name": "Dr. Alan Turing",
            "designation": "Professor",
            "department": "Electronics & Communication Engineering"
          }
        ],
        "qrCodeIdentifier": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "canonicalUrl": "https://eclab.institution.edu/verify/qr/a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "isApproved": true,
        "createdAt": "2026-11-05T22:15:00.000Z"
      }
    }
  }
  ```
* **Common Error Responses:**
  * `400 Bad Request`: Identifier format is invalid (not a 32-hex string).
  * `404 Not Found`: No approved academic project record matches the identifier.
  * `429 Too Many Requests`: Scanning rate limit exceeded.

---

## 5. Security Invariants & Hardware Limitations

### 5.1 QR Code Verification Architecture
* **Lookup Model:** QR verification is strictly an **Authoritative Canonical QR Registry Lookup** (`verificationMethod: 'QR_REGISTRY_RECORD'`).
* **Cryptographic Signing:** The application does **NOT** implement Ed25519 asymmetric signatures, cryptographic QR timestamps, or digital certificate validation on QR payloads.
* **Anti-Cloning Limitations:** QR codes encode public HTTPS URLs and possess zero anti-cloning defense. Anyone with physical or photographic access to a QR tag can duplicate or re-print it. Public QR verification confirms that an identifier corresponds to an institutional project approved in MongoDB; it does **not** authenticate physical badge genuineness.

### 5.2 NFC Hardware Authentication Status
* **Endpoint Status:** There is **NO public NFC verification HTTP endpoint currently mounted** in Express. The verification route table contains solely the QR registry endpoint (`/api/v1/verify/qr/:qrCodeIdentifier`).
* **Hardware Readiness:** The cryptographic NFC subsystem (SUN / CMAC authentication via NXP NTAG 424 DNA tags) is designed in service adapters ([`ntag424HardwareAdapter.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424HardwareAdapter.js) and [`awsKmsKeyAdapter.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js)), but physical hardware provisioning, tag key diversification ceremonies, and reader terminal deployments are incomplete.

### 5.3 Private File Upload & S3 Invariants
* **Direct Streaming:** All uploads are transmitted via `multipart/form-data` to Express and buffered in server memory via Multer before uploading to AWS S3. The platform does **NOT** use S3 presigned upload URLs.
* **Pre-Multer Gate:** The `requireProjectUploadAccess` middleware executes before Multer buffers file bytes, preventing unauthorized callers from consuming server memory.
* **Max Payload:** Strictly 50 MB (`52,428,800` bytes).
* **Sanitization:** MIME types and magic-byte signatures are validated against an explicit whitelist via `file-type`. Text files undergo UTF-8 validity checks. Storage keys are generated as random UUID/hex strings to prevent object enumeration.

### 5.4 Presigned Download Expiry
* **Hard Upper Bound:** S3 presigned download URLs are capped at **300 seconds (5 minutes)** by an immutable code invariant (`Math.min(..., 300)`).
* **Environment Configuration:** Setting `AWS_S3_PRESIGNED_EXPIRATION_SECONDS` to values greater than 300 has no effect; the server strictly clamps expiration to 300 seconds.

---

## 6. Document Validation & Compliance

| Invariant Checklist Item | Implementation Grounding | Verification Status |
| :--- | :--- | :---: |
| **Exact Endpoint Count** | Exactly 25 distinct HTTP method + path combinations documented. | Verified |
| **Download URL Expiration** | Documented strictly as 300 seconds (5 minutes) with immutable upper bound. | Verified |
| **Team Member Authorization** | Inherent `download_schematics_and_code` permission explicitly confirmed. | Verified |
| **Self-Review Prohibition** | Owners forbidden from reviewing submissions or deciding access requests. | Verified |
| **No Student Peer Review** | Only assigned faculty and admins decide access requests. | Verified |
| **No Upload Presigned URLs** | Uploads documented as streaming multipart form data through backend. | Verified |
| **No QR Cryptographic Claims** | Documented as registry lookup; Ed25519 claims omitted. | Verified |
| **No Public NFC Route** | Explicitly documented that no public NFC HTTP endpoint is mounted. | Verified |
| **No Download Audit Logging** | Explicitly clarified that presigned URL generation does not write persistent audit records. | Verified |


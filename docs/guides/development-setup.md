# EC LAB — Local Development Setup Guide

This guide provides step-by-step instructions for configuring, running, and testing the EC LAB platform in a local development environment.

---

## 1. Prerequisites and Toolchain

Ensure the following tools and runtimes are installed on your workstation (macOS, Linux, or Windows via WSL2):

| Tool / Runtime | Required Version | Verified Version | Verification Command | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Node.js** | `>= 20.x` | `24.18.0` | `node -v` | Core runtime for backend and frontend tooling. |
| **npm** | `>= 10.x` | `11.6.0` | `npm -v` | Package manager for root and workspaces. |
| **MongoDB** | `>= 6.0` | Atlas M0 / Local 7.x | `mongosh --version` | Database engine for records and sessions. |
| **MongoDB Tools** | `>= 100.9` | `100.16.1` | `mongodump --version` | Required for database backup and restore operations. |
| **AWS CLI** | `>= 2.x` | `2.22.x` | `aws --version` | Optional for basic local dev; required for real S3/KMS testing. |
| **Git** | `>= 2.x` | `2.39+` | `git --version` | Version control. |

> [!NOTE]
> EC LAB is designed to run locally **without requiring an active AWS account**. The backend includes an automated in-memory storage fallback (`mockS3Store`) and local deterministic key diversification for NFC verification when AWS credentials are not configured.

---

## 2. Repository Architecture & Layout

EC LAB is organized as a multi-tier monorepo with separated backend and frontend projects:

```text
ec-lab/
├── package.json              # Root project configuration & safe regression runner
├── README.md                 # Project introduction and architectural overview
├── docs/                     # Institutional architecture and operational guides
│   ├── project-overview.md   # Domain model & governance overview
│   ├── architecture/         # System architecture and technical specifications
│   ├── guides/               # Setup, runbooks, and administration guides
│   └── reference/            # Environment variable matrices and API specifications
├── backend/                  # Node.js + Express 5 REST API service
│   ├── package.json          # Backend dependencies & scripts
│   ├── src/                  # Controllers, middlewares, models, services
│   └── scripts/              # Safe test suites and verification scripts
└── frontend/                 # React 19 + Vite 8 SPA
    ├── package.json          # Frontend dependencies & scripts
    └── src/                  # Views, components, custom router, API client
```

---

## 3. Step-by-Step Installation

### Step 3.1: Clone the Repository

Clone the project repository to your local workspace:

```bash
git clone <repository-url> ec-lab
cd ec-lab
```

### Step 3.2: Install Dependencies

Install dependencies across all layers. EC LAB uses standard `npm` packages:

```bash
# 1. Install root dependencies (used for root regression tasks)
npm install

# 2. Install backend dependencies (Express, Mongoose, AWS SDK, Multer, etc.)
cd backend && npm install && cd ..

# 3. Install frontend dependencies (React 19, Vite 8, ESLint)
cd frontend && npm install && cd ..
```

---

## 4. Environment Configuration

### Step 4.1: Backend Environment (`backend/.env`)

Create a `.env` file in the `backend/` directory. For local development, only `MONGODB_URI` is strictly required; all other variables have safe built-in defaults.

Create `backend/.env` with the following template:

```env
# ==============================================================================
# EC LAB BACKEND ENVIRONMENT CONFIGURATION (LOCAL DEVELOPMENT)
# ==============================================================================

# Core Server Configuration
PORT=5001
NODE_ENV=development
CLIENT_URL=http://localhost:5173

# Database & Persistent Session Store (REQUIRED)
# Replace with your local MongoDB URI or a development MongoDB Atlas connection string:
MONGODB_URI=mongodb://localhost:27017/eclab

# Session Security (Minimum 32 characters in production; default provided in dev)
SESSION_SECRET=eclab_development_session_secret_key_minimum_32_characters_long!
COOKIE_SAMESITE=lax
TRUST_PROXY=0

# Object Storage (AWS S3) Configuration
# Leave AWS keys blank or set AWS_S3_MOCK=true to use the in-memory mock storage
AWS_S3_MOCK=true
AWS_REGION=ap-southeast-2
AWS_S3_BUCKET_NAME=ec-lab-private-storage-2026
AWS_S3_PRESIGNED_EXPIRATION_SECONDS=300

# Public QR Verification Host
QR_CANONICAL_HOST=http://localhost:5173

# Hardware NFC Verification (Optional / Mock Mode)
# 32-character hex key (16-byte AES-128) for local development testing without AWS KMS:
NFC_ACTIVE_KEY_VERSION=1
NFC_DEV_MASTER_KEY=00112233445566778899AABBCCDDEEFF
```

> [!TIP]
> **Zero AWS Required for Local Dev**: By setting `AWS_S3_MOCK=true` (or leaving `AWS_ACCESS_KEY_ID` empty), all file uploads and attachments are handled by the in-memory `mockS3Store`. Files are stored in memory and can be uploaded, downloaded, and previewed during your session without touching AWS S3.

### Step 4.2: Frontend Environment (`frontend/.env`)

Create a `.env` file in the `frontend/` directory to configure the Vite build and runtime API client:

```env
# ==============================================================================
# EC LAB FRONTEND ENVIRONMENT CONFIGURATION (LOCAL DEVELOPMENT)
# ==============================================================================

# Backend API Endpoint
VITE_API_BASE_URL=http://localhost:5001

# Public Application URL (used for canonical link generation)
VITE_APP_URL=http://localhost:5173
```

---

## 5. Starting the Application

To run the full stack locally, open two terminal windows (or run background processes):

### Terminal 1: Backend API Service

```bash
cd backend
npm run dev
```

- Backend server starts on **`http://localhost:5001`**.
- Nodemon watches for source changes and reloads automatically.
- Check backend health by visiting `http://localhost:5001/api/v1/health` in your browser or running:
  ```bash
  curl -s http://localhost:5001/api/v1/health
  # Response: {"status":"ok","timestamp":"..."}
  ```

### Terminal 2: Frontend Single-Page Application

```bash
cd frontend
npm run dev
```

- Vite dev server starts on **`http://localhost:5173`**.
- Hot Module Replacement (HMR) is active.
- Navigate to **`http://localhost:5173`** in your browser.

---

## 6. Running Safe Regression Tests

Before committing code or submitting changes, always run the safe regression test suite from the repository root:

```bash
npm run test:safe
```

This script executes [`backend/scripts/runSafeRegression.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/scripts/runSafeRegression.js), which sequentially executes the three audited SAFE tests and frontend static checks:

1. `testPhase7D2DCopyVerificationLink.js` — Verifies clipboard copy feedback, canonical URL construction, and verification link formatting.
2. `testPhase7D2DPrintableBadge.js` — Verifies A4 printable badge HTML rendering, student badge layout, print-media CSS styles, and QR code embedding.
3. `testPhase7D2DStudentDashboardQR.js` — Verifies student dashboard project cards, QR status badges, access-control button rendering, and action handlers.
4. Frontend ESLint checks (`npm run lint --prefix frontend`).
5. Frontend production bundle build (`npm run build --prefix frontend`).

> [!IMPORTANT]
> **Safety Guarantee**: The safe regression runner guarantees **zero side effects**. It makes **no network calls**, **no database queries**, and **no AWS API calls**. All conditional and live-mutation test scripts are strictly blocked by an immutable allowlist.

To verify frontend code quality and lint rules:

```bash
npm run lint --prefix frontend
```

---

## 7. Understanding Development Modes

### In-Memory Storage Mode (`mockS3Store`)
When running locally without AWS credentials:
- Private project documents uploaded via `POST /api/v1/projects/:id/files` are stored in an in-memory `Map` inside [`s3StorageService.js`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js).
- When an authorized user downloads an attachment, the service simulates a signed URL response from memory without contacting AWS S3.
- If you restart the Node.js process, in-memory attachments are cleared.

### NFC Simulation Mode
- `NFC_DEV_MASTER_KEY` (a 32-character hex key) supports local service-layer cryptographic simulation and unit testing without requiring an active AWS KMS key.
- Successful software CMAC validation proves only the mathematical correctness of AES-128-CMAC and AN10922 key derivation algorithms; it does **not** prove physical NTAG 424 DNA chip programming.
- Physical smart-card APDU programming and readback routines in [`BuiltinPcscHardwareAdapter`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424HardwareAdapter.js) are **not implemented** and strictly fail closed with HTTP 501 (`PHYSICAL_PROGRAMMING_NOT_IMPLEMENTED`).
- A physical NFC tag **cannot** be fully programmed or activated using simulation mode. Physical hardware deployment remains pending dedicated PC/SC reader hardware and physical silicon tags.

---

## 8. Troubleshooting & Common Issues

### Issue 1: CORS Policy Errors in the Browser Console
* **Symptom**: Browser console displays `Access to XMLHttpRequest at 'http://localhost:5001/api/...' has been blocked by CORS policy`.
* **Cause**: The origin of the frontend (`http://localhost:5173`) does not match the configured `CLIENT_URL` in `backend/.env`.
* **Solution**: Ensure `CLIENT_URL=http://localhost:5173` in `backend/.env`. If running Vite on an alternative port (e.g., 5174), update `CLIENT_URL=http://localhost:5174` and restart the backend.

### Issue 2: 403 Forbidden / CSRF Token Mismatch
* **Symptom**: Mutating HTTP requests (`POST`, `PUT`, `DELETE`, `PATCH`) fail with HTTP 403 and message `Invalid or missing CSRF token`.
* **Cause**: EC LAB uses strict per-session CSRF protection. Mutating requests must include the `X-CSRF-Token` header.
* **Solution**: When making API calls from external tools (e.g. Postman or `curl`), first fetch a token via `GET /api/csrf-token`, then include it in the `X-CSRF-Token` header alongside your session cookie (`eclab.sid`). The React frontend handles this automatically in `frontend/src/services/api.js`.

### Issue 3: Session Cookie Not Persisting Across Requests
* **Symptom**: Logging in succeeds, but subsequent requests return `401 Unauthorized`.
* **Cause**: Cookie `SameSite` or `Secure` mismatch. If `NODE_ENV=production` is accidentally set on HTTP localhost, Express sets `Secure: true`, causing the browser to reject the cookie.
* **Solution**: Set `NODE_ENV=development` and `COOKIE_SAMESITE=lax` in `backend/.env`.

### Issue 4: MongoDB Connection Timeout
* **Symptom**: Backend startup logs `MongooseServerSelectionError: connect ECONNREFUSED` or hangs on connection.
* **Cause**: Local MongoDB service is not running, or your development IP address is not whitelisted in MongoDB Atlas Network Access.
* **Solution**:
  - For local MongoDB: Start the service (`brew services start mongodb-community` on macOS).
  - For Atlas: Log into Atlas console > **Network Access** > Click **Add IP Address** > Select **Add Current IP Address**.

### Issue 5: Port 5001 or 5173 Already in Use
* **Symptom**: `Error: listen EADDRINUSE: address already in use :::5001`.
* **Cause**: Another service or a zombie Node.js process is occupying the port.
* **Solution**: Identify and terminate the occupying process:
  ```bash
  # Check process on port 5001
  lsof -i :5001
  # Terminate process by PID
  kill -9 <PID>
  ```

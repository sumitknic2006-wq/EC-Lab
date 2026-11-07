# EC LAB — Environment Variables Reference

This document provides a comprehensive technical reference for all configuration variables used across the EC LAB platform, covering the backend REST service and frontend Single-Page Application.

---

## 1. Master Environment Variables Matrix

| Variable Name | Layer | Type | Default Value | Required in Prod? | Domain / Purpose |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `PORT` | Backend | Integer | `5001` | No | HTTP port Express server listens on. |
| `NODE_ENV` | Backend | String | `development` | Yes | Runtime environment (`development`, `production`, `test`). |
| `CLIENT_URL` | Backend | String (CSV) | 4 localhost origins | Yes | Whitelisted frontend origins for CORS and credentials. |
| `TRUST_PROXY` | Backend | String / Int | `0` | Conditional | Trust reverse proxy headers (`X-Forwarded-*`). Set to `1` behind ALB/Nginx. |
| `MONGODB_URI` | Backend | URI String | *(None)* | **YES** | MongoDB connection string (Atlas or local replica set). |
| `SESSION_SECRET` | Backend | String (32+ ch) | *(Dev default)* | **YES** | HMAC secret used to sign session cookies (`eclab.sid`). |
| `COOKIE_SAMESITE` | Backend | String | `lax` | No | SameSite policy for session cookies (`lax`, `strict`, `none`). |
| `AWS_REGION` | Backend | String | `ap-southeast-2` | No | AWS Region for AWS S3 and AWS KMS clients. |
| `AWS_ACCESS_KEY_ID` | Backend | String | *(None)* | Conditional | AWS IAM access key ID for S3 and KMS clients. |
| `AWS_SECRET_ACCESS_KEY` | Backend | String | *(None)* | Conditional | AWS IAM secret access key for S3 and KMS clients. |
| `AWS_S3_BUCKET_NAME` | Backend | String | *(Empty string)* | **YES** | Private S3 bucket name for private project documents and attachments. |
| `AWS_S3_MOCK` | Backend | Boolean String | `false` | No | Forces in-memory S3 storage simulation when set to `'true'`. |
| `AWS_S3_PRESIGNED_EXPIRATION_SECONDS` | Backend | Integer | `300` | No | Expiry lifetime for presigned S3 URLs (clamped 1–300s). |
| `QR_CANONICAL_HOST` | Backend | HTTPS URL | `CLIENT_URL` | **YES** | Canonical HTTPS origin embedded in printed QR verification URLs. |
| `AWS_KMS_NFC_KEY_ID` | Backend | Key ID / ARN | *(None)* | Conditional | Primary AWS KMS CMK Key ID / ARN for NFC root key decryption. |
| `AWS_KMS_NFC_KEY_ID_V1` | Backend | Key ID / ARN | *(None)* | No | Version 1 AWS KMS CMK Key ID / ARN (key rotation). |
| `AWS_KMS_NFC_MASTER_CIPHERTEXT` | Backend | Base64 String | *(None)* | **YES** | Base64-encoded KMS ciphertext of the 16-byte master root key. |
| `AWS_KMS_NFC_MASTER_CIPHERTEXT_V1` | Backend | Base64 String | *(None)* | No | Version 1 base64-encoded KMS ciphertext blob. |
| `NFC_ACTIVE_KEY_VERSION` | Backend | Integer | `1` | No | Active key version identifier used for tag verification. |
| `NFC_DEV_MASTER_KEY` | Backend | 32-char Hex | *(None)* | No | Development 16-byte master key override (service simulation). |
| `NFC_DEV_MASTER_KEY_V1` | Backend | 32-char Hex | *(None)* | No | Version 1 development master key override. |
| `NFC_REVOKED_KEY_VERSIONS` | Backend | CSV Integers | *(Empty)* | No | Comma-delimited list of revoked key versions (e.g. `2,3`). |
| `AWS_KMS_NFC_SYSTEM_ID` | Backend | String | `ECLABNFC` | No | *Ineffective in code*: defaults internally to `'ECLABNFC'` in crypto service. |
| `VITE_API_BASE_URL` | Frontend | URL String | `http://localhost:5001` | **YES** | Target backend REST API endpoint for browser HTTP requests. |
| `VITE_APP_URL` | Frontend | URL String | `http://localhost:5173` | No | Fallback frontend origin for client-side QR link construction. |

---

## 2. Core Server & Runtime Configuration

### `PORT`
* **Definition**: The TCP port on which the Express HTTP server binds and listens.
* **Code Reference**: [`backend/src/server.js#L9`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/server.js#L9)
* **Format**: Positive integer between `1024` and `65535`.
* **Default**: `5001`
* **Behavior**: If unassigned or invalid, defaults to `5001`.

### `NODE_ENV`
* **Definition**: Controls the operational mode of Node.js and Express.
* **Code Reference**: [`backend/src/app.js#L20`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L20), [`backend/src/server.js#L46`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/server.js#L46)
* **Allowed Values**: `development`, `production`, `test`
* **Default**: `development`
* **Runtime Impact**:
  - `production`: Enforces HTTPS-only cookies (`Secure: true`), requires `SESSION_SECRET` $\ge 32$ chars, mandates `QR_CANONICAL_HOST` with HTTPS protocol, and redacts internal error stack traces from HTTP 500 responses.
  - `development`: Enables mock storage fallbacks when AWS credentials are absent, allows HTTP cookies, provides detailed JSON error traces, and allows test-bypass headers for rate limiting.

### `CLIENT_URL`
* **Definition**: Comma-separated list of fully-qualified browser origins permitted to access the API via Cross-Origin Resource Sharing (CORS).
* **Code Reference**: [`backend/src/app.js#L25-L35`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L25-L35)
* **Format**: Comma-separated URLs without trailing slashes (e.g., `https://eclab.institution.edu,https://admin.eclab.institution.edu`).
* **Default in Development**: When unset, falls back to four localhost origins:
  - `http://localhost:5173`
  - `http://localhost:5174`
  - `http://127.0.0.1:5173`
  - `http://127.0.0.1:5174`
* **Runtime Impact**: Configures Express CORS middleware with `credentials: true`. In non-production, any `localhost` or `127.0.0.1` port is accepted to accommodate Vite dynamic port assignment. In production, only explicitly listed origins are permitted.

### `TRUST_PROXY`
* **Definition**: Instructs Express whether to trust `X-Forwarded-*` headers injected by upstream reverse proxies (e.g. AWS Application Load Balancer, Nginx, Cloudflare).
* **Code Reference**: [`backend/src/app.js#L20`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L20)
* **Format**: String (`'1'`, `'true'`, `'false'`) or integer (`1`, `0`).
* **Default**: `0` (or `false` in development; enabled if `NODE_ENV === 'production'`).
* **Runtime Impact**: When enabled (`1` or `true`), Express resolves `req.ip` and client protocols (`https://`) from `X-Forwarded-For` and `X-Forwarded-Proto`, which is required for accurate rate limiting and secure session cookie issuance over TLS-terminating load balancers.

---

## 3. Database & Session Management

### `MONGODB_URI`
* **Definition**: MongoDB connection URI used by Mongoose and Connect-Mongo.
* **Code Reference**: [`backend/src/config/db.js#L5-L15`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/config/db.js#L5-L15)
* **Format**: `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<database>?retryWrites=true&w=majority` or standard `mongodb://<host>:<port>/<database>`.
* **Required in Production**: **YES**.
* **Behavior**: If missing, `connectDB()` logs a fatal error and terminates the Node.js process immediately (`process.exit(1)`).
* **Security**: Must never be logged or exposed. In Atlas, ensure database user credentials have `readWrite` access restricted solely to the target database (e.g. `eclab`).

### `SESSION_SECRET`
* **Definition**: Cryptographic secret key used to compute HMAC signatures for express-session cookie identifiers (`eclab.sid`).
* **Code Reference**: [`backend/src/app.js#L65-L76`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L65-L76)
* **Format**: High-entropy string containing at least 32 characters (e.g. generated via `openssl rand -hex 32`).
* **Default in Development**: `'eclab_development_session_secret_key_minimum_32_characters_long!'`
* **Production Failure Mode**: In `NODE_ENV === 'production'`, if `SESSION_SECRET` is missing or shorter than 32 characters, the application throws a fatal uncaught exception at boot time and refuses to start:
  ```text
  FATAL: In production, SESSION_SECRET must be set and contain at least 32 characters.
  ```

### `COOKIE_SAMESITE`
* **Definition**: Configures the `SameSite` attribute for the session cookie (`eclab.sid`).
* **Code Reference**: [`backend/src/app.js#L93,L102`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/app.js#L93), [`backend/src/controllers/authController.js#L16`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/controllers/authController.js#L16)
* **Allowed Values**: `lax`, `strict`, `none`
* **Default**: `lax`
* **Security Note**: `lax` provides defense against Cross-Site Request Forgery (CSRF) while allowing top-level navigation. Note that the cookie name configured in `app.js` is explicitly `eclab.sid`.

---

## 4. Object Storage (AWS S3) Configuration

### `AWS_REGION`
* **Definition**: Target AWS region for S3 buckets and KMS operations.
* **Code Reference**: [`backend/src/services/s3StorageService.js#L22`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L22), [`backend/src/services/awsKmsKeyAdapter.js#L26`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L26)
* **Default**: `ap-southeast-2` (Asia Pacific - Sydney)

### `AWS_ACCESS_KEY_ID` & `AWS_SECRET_ACCESS_KEY`
* **Definition**: AWS IAM credentials for authenticating SDK calls to Amazon S3 and AWS KMS.
* **Code Reference**: [`backend/src/services/s3StorageService.js#L40-L41`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L40-L41), [`backend/src/services/awsKmsKeyAdapter.js#L63-L67`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L63-L67)
* **Requirement**: Optional when running on AWS infrastructure with IAM Roles attached (e.g. EC2 instance profiles or ECS task execution roles). Mandatory for local or off-cloud deployments interacting with real AWS services.
* **Behavior**: If either key is missing in development, the system falls back to `mockS3Store`.

### `AWS_S3_BUCKET_NAME`
* **Definition**: Target S3 bucket name where project raw schematics, PCB archives, and attachments are stored.
* **Code Reference**: [`backend/src/services/s3StorageService.js#L18`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L18)
* **Default**: `ec-lab-private-storage-2026`
* **Requirement**: Required in production for live S3 mode. Bucket must be private, with S3 Block Public Access enabled and SSE-S3 or SSE-KMS encryption enforced.

### `AWS_S3_MOCK`
* **Definition**: Explicit flag to select the in-memory mock storage mode (`mockS3Store`).
* **Code Reference**: [`backend/src/services/s3StorageService.js#L43,L71`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L43)
* **Allowed Values**: `'true'`, `'false'`
* **Default**: `'false'`
* **Exact Implementation Behavior**:
  - When `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_S3_BUCKET_NAME` are all present and `AWS_S3_MOCK !== 'true'`, `validateStorageConfig()` returns `{ valid: true, mode: 's3' }`.
  - If partial credentials are provided, it returns `{ valid: false, mode: 'misconfigured' }`.
  - If AWS credentials are missing and `AWS_S3_MOCK !== 'true'`:
    - In `NODE_ENV === 'production'`, it returns `{ valid: false, mode: 'unconfigured_production', error: 'AWS S3 storage is not configured for production environment.' }`.
    - In non-production, it returns `{ valid: true, mode: 'mock' }`.
  - In `NODE_ENV === 'production'`, `AWS_S3_MOCK === 'true'` is strictly prohibited and returns `{ valid: false, mode: 'mock_prohibited_in_production', error: 'AWS_S3_MOCK is prohibited in production environment. Real AWS S3 storage must be configured.' }`.
  - In non-production environments (`NODE_ENV !== 'production'`), `AWS_S3_MOCK === 'true'` activates the in-memory mock storage mode, returning `{ valid: true, mode: 'mock' }`.

### `AWS_S3_PRESIGNED_EXPIRATION_SECONDS`
* **Definition**: Validity lifetime (in seconds) of generated S3 presigned `GetObject` URLs for viewing or downloading attachments.
* **Code Reference**: [`backend/src/services/s3StorageService.js#L26-L28`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/s3StorageService.js#L26-L28)
* **Default**: `300` (5 minutes)
* **Clamping Rule**: Parsed integer clamped between `1` and `300` seconds:
  $$\text{effectiveLifetime} = \min(\max(1, \text{parsed}), 300)$$

---

## 5. Public Verification & QR Code Generation

### `QR_CANONICAL_HOST`
* **Definition**: Base URL embedded into the QR code payloads and human-readable links on printed sample tags and experiment reports.
* **Code Reference**: [`backend/src/services/qrCodeService.js#L38-L62`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/qrCodeService.js#L38-L62)
* **Format**: Full HTTPS URL without trailing slashes (e.g., `https://eclab.institution.edu`).
* **Default (Dev)**: Falls back to the primary origin in `CLIENT_URL` or `http://localhost:5173`.
* **Production Enforcement**: In `NODE_ENV === 'production'`, `QR_CANONICAL_HOST` **must be explicitly set** and **must use the `https:` protocol**. If unset or using `http:`, the service throws a fatal initialization error:
  ```text
  FATAL: QR_CANONICAL_HOST environment variable must be set in production.
  FATAL: QR_CANONICAL_HOST must use HTTPS protocol in production.
  ```
* **Verification Architecture Note**: Scanning an EC LAB QR code directs the browser to `${QR_CANONICAL_HOST}/verify/qr/:qrCodeIdentifier`. Public verification queries the database for an approved project record (`verificationMethod: QR_REGISTRY_RECORD`). It does **not** perform Ed25519 or asymmetric signature validation; anti-cloning guarantees require physical NFC validation.

---

## 6. Hardware NFC Verification & AWS KMS Configuration

### `AWS_KMS_NFC_KEY_ID` & `AWS_KMS_NFC_KEY_ID_V1`
* **Definition**: AWS KMS Customer Master Key (CMK) Key ID or ARN used to decrypt encrypted master NFC root keys.
* **Code Reference**: [`backend/src/services/awsKmsKeyAdapter.js#L183,L195,L198`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L183)
* **Format**: KMS Key ARN (e.g., `arn:aws:kms:ap-southeast-2:123456789012:key/abc-123...`) or Key ID UUID.
* **Rotation**: `AWS_KMS_NFC_KEY_ID` serves as the default CMK, while versioned keys (`AWS_KMS_NFC_KEY_ID_V1`, `_V2`, etc.) allow multi-generation hardware rotation.

### `AWS_KMS_NFC_MASTER_CIPHERTEXT` & `AWS_KMS_NFC_MASTER_CIPHERTEXT_V1`
* **Definition**: Base64-encoded ciphertext blob containing the 16-byte AES-128 master key, produced by encrypting the root key under the corresponding AWS KMS CMK.
* **Code Reference**: [`backend/src/services/awsKmsKeyAdapter.js#L194-L198`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L194)
* **Format**: Standard Base64 string.
* **Security Benefit**: The master root key is never stored in plaintext on disk, in `.env` files, or in source code. It is decrypted transiently in memory inside Node.js using KMS Decrypt API calls with authenticated `EncryptionContext`.

### `NFC_ACTIVE_KEY_VERSION`
* **Definition**: Active key version integer used when generating synthetic test tags or validating current hardware tags.
* **Code Reference**: [`backend/src/services/awsKmsKeyAdapter.js#L36,L224`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L36)
* **Format**: Positive integer (`1`, `2`, `3`).
* **Default**: `1`

### `NFC_DEV_MASTER_KEY` & `NFC_DEV_MASTER_KEY_V1`
* **Definition**: Plaintext 32-character hexadecimal string representing a 16-byte AES-128 master key for service-layer cryptographic simulation without AWS KMS.
* **Code Reference**: [`backend/src/services/ntag424KeyProvider.js#L188-L198`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424KeyProvider.js#L188)
* **Format**: Exactly 32 hexadecimal characters (case-insensitive).
* **Scope & Limitation**: Supports local unit testing of AES-128-CMAC and AN10922 key derivation. Does **not** prove physical NTAG 424 DNA programming or activate physical tags. In `NODE_ENV === 'production'`, dev master keys are strictly ignored.

### `NFC_REVOKED_KEY_VERSIONS`
* **Definition**: Comma-separated list of integer key versions that have been compromised or retired.
* **Code Reference**: [`backend/src/services/awsKmsKeyAdapter.js#L146-L150`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/awsKmsKeyAdapter.js#L146)
* **Format**: Comma-delimited integers (e.g., `1,2`).
* **Behavior**: Any incoming NFC verification request utilizing a revoked key version is immediately rejected with HTTP 400 (`KEY_VERSION_REVOKED`).

### `AWS_KMS_NFC_SYSTEM_ID` *(Ineffective in Application Code)*
* **Definition**: Listed in `backend/.env.example` as an optional 8-byte system identifier.
* **Code Status**: **Unused by `process.env` in application source code**. The cryptographic service internally defaults to `'ECLABNFC'` ([`backend/src/services/ntag424CryptoService.js#L385`](file:///Users/sumitkumar/Desktop/ec-lab/backend/src/services/ntag424CryptoService.js#L385)). Setting this environment variable has no effect unless passed programmatically to key derivation functions.

---

## 7. Frontend Client Configuration (Vite)

### `VITE_API_BASE_URL`
* **Definition**: The base URL of the backend Express API service used by `frontend/src/services/api.js`.
* **Code Reference**: [`frontend/src/services/api.js#L6`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/services/api.js#L6)
* **Format**: URL string without trailing slash (e.g., `https://api.eclab.institution.edu` or `http://localhost:5001`).
* **Default**: `http://localhost:5001`
* **Build Note**: Because Vite embeds `import.meta.env.*` variables at build time, `VITE_API_BASE_URL` must be provided in the build environment when executing `npm run build`.

### `VITE_APP_URL`
* **Definition**: Public origin of the frontend application used for generating client-side shareable verification links.
* **Code Reference**: [`frontend/src/services/api.js#L562`](file:///Users/sumitkumar/Desktop/ec-lab/frontend/src/services/api.js#L562)
* **Format**: URL string (e.g., `https://eclab.institution.edu` or `http://localhost:5173`).
* **Default**: `http://localhost:5173` (or `window.location.origin` in browser runtime).

---

## 8. Configuration Profiles (Sanitized Templates)

### Profile A: Local Offline Development (Default)

Requires no AWS account, no KMS keys, and works with a local or remote MongoDB instance:

```env
# backend/.env (Local Offline Development)
PORT=5001
NODE_ENV=development
CLIENT_URL=http://localhost:5173
MONGODB_URI=mongodb://localhost:27017/eclab

SESSION_SECRET=eclab_development_session_secret_key_minimum_32_characters_long!
COOKIE_SAMESITE=lax
TRUST_PROXY=0

# Object Storage (In-Memory Mock)
AWS_S3_MOCK=true
AWS_REGION=ap-southeast-2
AWS_S3_BUCKET_NAME=ec-lab-private-storage-2026
AWS_S3_PRESIGNED_EXPIRATION_SECONDS=300

# QR & NFC Verification (Local Dev Mode)
QR_CANONICAL_HOST=http://localhost:5173
NFC_ACTIVE_KEY_VERSION=1
NFC_DEV_MASTER_KEY=00112233445566778899AABBCCDDEEFF
```

```env
# frontend/.env (Local Offline Development)
VITE_API_BASE_URL=http://localhost:5001
VITE_APP_URL=http://localhost:5173
```

---

### Profile B: Production Environment (Hardened)

Requires verified MongoDB Atlas, AWS S3 bucket with encryption and private access, AWS KMS CMK, and valid HTTPS certificates:

```env
# backend/.env (Production Hardened)
PORT=5001
NODE_ENV=production
CLIENT_URL=https://eclab.institution.edu
TRUST_PROXY=1

# MongoDB Atlas Dedicated/Serverless Connection (TLS Enforced)
MONGODB_URI=mongodb+srv://eclab_app_user:<SECURE_PASSWORD>@cluster0.abcde.mongodb.net/eclab?retryWrites=true&w=majority&appName=ec-lab

# Session Security (Cryptographically random, >= 32 chars)
SESSION_SECRET=<64_HEX_CHARACTERS_GENERATED_VIA_OPENSSL>
COOKIE_SAMESITE=lax

# Object Storage (AWS S3 Private Storage)
AWS_S3_MOCK=false
AWS_REGION=ap-southeast-2
AWS_S3_BUCKET_NAME=ec-lab-private-storage-2026
AWS_S3_PRESIGNED_EXPIRATION_SECONDS=300

# Optional IAM credentials if not using IAM Roles for Service Accounts / Task Roles
AWS_ACCESS_KEY_ID=<IAM_ACCESS_KEY_ID_WITH_S3_AND_KMS_LEAST_PRIVILEGE>
AWS_SECRET_ACCESS_KEY=<IAM_SECRET_ACCESS_KEY>

# Public Verification (Must be HTTPS)
QR_CANONICAL_HOST=https://eclab.institution.edu

# Hardware NFC Verification (AWS KMS Encrypted Ciphertext)
AWS_KMS_NFC_KEY_ID=arn:aws:kms:ap-southeast-2:123456789012:key/abc-1234-def-5678
AWS_KMS_NFC_MASTER_CIPHERTEXT=<BASE64_ENCRYPTED_CIPHERTEXT_BLOB_FROM_KMS>
NFC_ACTIVE_KEY_VERSION=1
NFC_REVOKED_KEY_VERSIONS=
```

```env
# frontend/.env (Production Build)
VITE_API_BASE_URL=https://api.eclab.institution.edu
VITE_APP_URL=https://eclab.institution.edu
```

---

## 9. Security & Compliance Checklist

> [!CAUTION]
> **Strict Operational Rule**: Never commit `.env`, `.env.production`, or any file containing plaintext credentials into Git. Ensure that all `.env*` variations remain excluded by `.gitignore`.

1. **Version Control Exclusion**:
   - Verify `.gitignore` contains `.env`, `.env.*`, and `!.env.example`.
   - Never use `git add -f` on configuration files.
2. **Secrets Storage in Production**:
   - Store production secrets in a dedicated secrets manager:
     - AWS Systems Manager Parameter Store (SecureString)
     - AWS Secrets Manager
     - Kubernetes Secrets or HashiCorp Vault
   - Inject secrets as environment variables during container launch.
3. **Least Privilege IAM Permissions**:
   - The IAM role or user credentials used by EC LAB should strictly restrict permissions:
     - S3: `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:HeadObject` on `arn:aws:s3:::ec-lab-private-storage-2026/*`.
     - KMS: `kms:Decrypt` restricted to the specific NFC Master Key CMK ARN.
4. **Session Secret Rotation**:
   - When rotating `SESSION_SECRET`, existing active sessions will be invalidated, prompting users to re-authenticate. Schedule secret rotation during planned maintenance windows.

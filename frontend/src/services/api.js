/**
 * EC LAB - API Service Utility
 * Centralizes API calls with configurable base URL via Vite environment variables.
 */

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5001';
export const DEFAULT_API_TIMEOUT_MS = 15000;

/**
 * In-memory storage for the session-bound CSRF token.
 * Tokens are NEVER persisted in localStorage, sessionStorage, or client cookies.
 */
let inMemoryCsrfToken = null;

/**
 * Returns the active in-memory CSRF token.
 * @returns {string|null}
 */
export function getCsrfToken() {
  return inMemoryCsrfToken;
}

/**
 * Updates the in-memory CSRF token.
 * @param {string|null} token
 */
export function setCsrfToken(token) {
  inMemoryCsrfToken = typeof token === 'string' && token.trim() ? token.trim() : null;
}

/**
 * Fetches and stores a fresh CSRF token from the server.
 * @param {Object} [options] - Optional { signal, timeoutMs }
 * @returns {Promise<string|null>}
 */
export async function fetchCsrfToken(options = {}) {
  try {
    const data = await apiRequest('/api/v1/auth/csrf-token', {
      method: 'GET',
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
    if (data?.data?.csrfToken) {
      setCsrfToken(data.data.csrfToken);
      return data.data.csrfToken;
    }
    return null;
  } catch (error) {
    if (error?.name !== 'AbortError') {
      console.error('Failed to retrieve CSRF token:', error.message);
    }
    throw error;
  }
}

/**
 * Generic helper for executing API requests.
 * Uses credentials: 'include' by default for seamless server-side session cookies.
 * Automatically attaches x-csrf-token for mutating state-changing requests.
 * Handles network failures and non-JSON responses safely without crashing.
 *
 * @param {string} endpoint - API path (e.g. '/api/v1/health')
 * @param {RequestInit} [options] - Standard fetch options
 * @returns {Promise<any>}
 */
export async function apiRequest(endpoint, options = {}) {
  const url = `${API_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  const {
    timeoutMs = DEFAULT_API_TIMEOUT_MS,
    signal: externalSignal,
    headers: customHeaders,
    ...fetchOptions
  } = options;

  const method = (fetchOptions.method || 'GET').toUpperCase();
  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

  const defaultHeaders = {
    'Content-Type': 'application/json',
  };

  // If this is a state-changing operation and we have a CSRF token in memory, attach it
  if (isMutating && inMemoryCsrfToken) {
    defaultHeaders['x-csrf-token'] = inMemoryCsrfToken;
  }

  const controller = new AbortController();
  let timedOut = false;
  let abortedExternally = false;
  let timeoutId = null;
  let onExternalAbort = null;

  if (externalSignal) {
    if (externalSignal.aborted) {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    onExternalAbort = () => {
      abortedExternally = true;
      controller.abort(externalSignal.reason);
    };
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let response;
  let data = {};
  try {
    response = await fetch(url, {
      credentials: 'include',
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        ...defaultHeaders,
        ...customHeaders,
      },
    });

    if (response && typeof response.json === 'function') {
      data = await new Promise((resolve, reject) => {
        if (controller.signal.aborted) {
          const abortErr = new Error('The operation was aborted.');
          abortErr.name = 'AbortError';
          reject(abortErr);
          return;
        }

        let settled = false;
        const onBodyAbort = () => {
          if (settled) return;
          settled = true;
          const abortErr = new Error('The operation was aborted.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        controller.signal.addEventListener('abort', onBodyAbort, { once: true });

        Promise.resolve(response.json()).then(
          (parsed) => {
            controller.signal.removeEventListener('abort', onBodyAbort);
            if (!settled) {
              settled = true;
              resolve(parsed ?? {});
            }
          },
          (parseErr) => {
            controller.signal.removeEventListener('abort', onBodyAbort);
            if (!settled) {
              settled = true;
              if (controller.signal.aborted || parseErr?.name === 'AbortError') {
                reject(parseErr);
              } else {
                // Preserve existing behavior when response body is empty or non-JSON
                resolve({});
              }
            }
          }
        );
      });
    }
  } catch (fetchErr) {
    if (timedOut) {
      const timeoutError = new Error(
        'The server took too long to respond. Please check your connection and try again.'
      );
      timeoutError.isTimeoutError = true;
      timeoutError.isNetworkError = true;
      timeoutError.status = 408;
      throw timeoutError;
    }
    if (abortedExternally || fetchErr?.name === 'AbortError' || externalSignal?.aborted) {
      const abortError = new Error('The operation was aborted.');
      abortError.name = 'AbortError';
      throw abortError;
    }
    const networkError = new Error('Unable to connect to SMART LAB server. Please check your network connection.');
    networkError.isNetworkError = true;
    networkError.originalError = fetchErr;
    throw networkError;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  // Automatically update in-memory CSRF token if the server returns a refreshed token
  if (data?.data?.csrfToken) {
    setCsrfToken(data.data.csrfToken);
  }

  if (!response.ok) {
    const error = new Error(data.message || `Request failed with status ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

/**
 * Checks backend health status.
 * @returns {Promise<{ status: string, message: string, timestamp?: string }>}
 */
export function checkHealth() {
  return apiRequest('/api/v1/health');
}

/**
 * Registers a new student account (public student-only registration).
 * @param {Object} userData - { name, email, password, department, rollNumber }
 * @returns {Promise<{ status: string, data: { user: Object, csrfToken: string } }>}
 */
export function signup(userData) {
  return apiRequest('/api/v1/auth/signup', {
    method: 'POST',
    body: JSON.stringify(userData),
  });
}

/**
 * Authenticates user credentials and establishes a fresh server session.
 * @param {Object} credentials - { email, password }
 * @returns {Promise<{ status: string, data: { user: Object, csrfToken: string } }>}
 */
export function login(credentials) {
  return apiRequest('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
}

/**
 * Fetches the currently authenticated user profile from MongoDB via server session.
 * @param {Object} [options] - Optional { signal, timeoutMs }
 * @returns {Promise<{ status: string, data: { user: Object } }>}
 */
export function getMe(options = {}) {
  return apiRequest('/api/v1/auth/me', {
    method: 'GET',
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
}

/**
 * Destroys the current server session and clears session cookies.
 * @returns {Promise<{ status: string, message: string }>}
 */
export function logout() {
  return apiRequest('/api/v1/auth/logout', {
    method: 'POST',
  });
}

/**
 * Retrieves a paginated list of approved public projects with optional filters.
 * @param {Object} [params] - Filter and pagination options
 * @param {number} [params.page] - Page number (1-based)
 * @param {number} [params.limit] - Page size limit (up to 50)
 * @param {string} [params.category] - Academic project category
 * @param {string} [params.search] - Search keyword across title, summary, tags (max 100 chars)
 * @param {string} [params.department] - Department filter
 * @param {string} [params.academicYear] - Academic year filter (e.g. '2025-2026')
 * @param {AbortSignal} [params.signal] - Optional AbortSignal for cancellation
 * @returns {Promise<{ status: string, data: { projects: Array, pagination: Object } }>}
 */
export function getProjects(params = {}) {
  const { page, limit, category, search, department, academicYear, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (category && category !== 'All Projects') searchParams.append('category', category);
  if (search && search.trim()) searchParams.append('search', search.trim().slice(0, 100));
  if (department) searchParams.append('department', department);
  if (academicYear) searchParams.append('academicYear', academicYear);

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/projects${queryString ? `?${queryString}` : ''}`;

  return apiRequest(endpoint, { signal });
}

/**
 * Retrieves a single approved public project by its unique slug.
 * @param {string} slug - Unique project slug
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal] - Optional fetch abort signal
 * @returns {Promise<{ status: string, data: { project: Object } }>}
 */
export function getProjectBySlug(slug, options = {}) {
  if (!slug || typeof slug !== 'string') {
    const error = new Error('Project slug is required');
    error.status = 400;
    return Promise.reject(error);
  }

  const encodedSlug = encodeURIComponent(slug.trim());
  const endpoint = `/api/v1/projects/${encodedSlug}`;

  return apiRequest(endpoint, options);
}

/**
 * Submits a new academic project for faculty review (student or admin role required).
 * Automatically attaches the in-memory CSRF token via apiRequest.
 *
 * @param {Object} payload - Project submission details
 * @returns {Promise<{ status: string, message: string, data: { project: Object } }>}
 */
export function submitProject(payload) {
  if (!payload || typeof payload !== 'object') {
    const error = new Error('Project submission payload is required');
    error.status = 400;
    return Promise.reject(error);
  }

  return apiRequest('/api/v1/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Retrieves the authenticated student's own project submissions (pending & reviewed).
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number (1-based)
 * @param {number} [params.limit] - Page size limit (up to 50)
 * @param {AbortSignal} [params.signal] - Optional fetch abort signal
 * @returns {Promise<{ status: string, data: { submissions: Array, pagination: Object } }>}
 */
export function getMySubmissions(params = {}) {
  const { page, limit, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/projects/my-submissions${queryString ? `?${queryString}` : ''}`;

  return apiRequest(endpoint, { signal });
}

/**
 * Retrieves verified active Faculty accounts for student project guide selection.
 * Returns minimal directory fields (_id, name, facultyId, department, designation).
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number (1-based)
 * @param {number} [params.limit] - Page size limit (up to 50)
 * @param {string} [params.department] - Optional department filter
 * @param {string} [params.search] - Optional search keyword (max 100 chars)
 * @param {AbortSignal} [params.signal] - Optional fetch abort signal
 * @returns {Promise<{ status: string, data: { faculty: Array, pagination: Object } }>}
 */
export function getFacultyDirectory(params = {}) {
  const { page, limit, department, search, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (department && typeof department === 'string' && department.trim()) {
    searchParams.append('department', department.trim());
  }
  if (search && typeof search === 'string' && search.trim()) {
    searchParams.append('search', search.trim().slice(0, 100));
  }

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/faculty/directory${queryString ? `?${queryString}` : ''}`;

  return apiRequest(endpoint, { signal });
}

/**
 * Admin-only: Retrieves paginated active and inactive Faculty accounts with filtering.
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number (1-based)
 * @param {number} [params.limit] - Page size limit (up to 50)
 * @param {string} [params.status] - Filter status ('active' | 'inactive' | 'all')
 * @param {string} [params.department] - Optional department filter
 * @param {string} [params.search] - Optional search keyword (max 100 chars)
 * @param {AbortSignal} [params.signal] - Optional fetch abort signal
 * @returns {Promise<{ status: string, data: { faculty: Array, pagination: Object } }>}
 */
export function getAdminFacultyList(params = {}) {
  const { page, limit, status, department, search, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (status && typeof status === 'string' && status.trim()) {
    searchParams.append('status', status.trim().toLowerCase());
  }
  if (department && typeof department === 'string' && department.trim()) {
    searchParams.append('department', department.trim().slice(0, 120));
  }
  if (search && typeof search === 'string' && search.trim()) {
    searchParams.append('search', search.trim().slice(0, 100));
  }

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/admin/faculty${queryString ? `?${queryString}` : ''}`;

  return apiRequest(endpoint, { signal });
}

/**
 * Admin-only: Provisions a new institutional Faculty account.
 * Automatically attaches in-memory CSRF token via apiRequest.
 *
 * @param {Object} payload - { name, email, facultyId, department, designation, password }
 * @returns {Promise<{ status: string, message: string, data: { faculty: Object } }>}
 */
export function createAdminFaculty(payload) {
  if (!payload || typeof payload !== 'object') {
    const error = new Error('Faculty account details are required');
    error.status = 400;
    return Promise.reject(error);
  }

  return apiRequest('/api/v1/admin/faculty', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Admin-only: Updates Faculty profile details or activation status (isActive).
 * Automatically attaches in-memory CSRF token via apiRequest.
 *
 * @param {string} facultyId - Target Faculty MongoDB ObjectId
 * @param {Object} payload - Allowed subset: { name, facultyId, department, designation, isActive }
 * @returns {Promise<{ status: string, message: string, data: { faculty: Object } }>}
 */
export function updateAdminFaculty(facultyId, payload) {
  if (!facultyId || typeof facultyId !== 'string' || !facultyId.trim()) {
    const error = new Error('Valid Faculty ID is required');
    error.status = 400;
    return Promise.reject(error);
  }
  if (!payload || typeof payload !== 'object') {
    const error = new Error('Update payload is required');
    error.status = 400;
    return Promise.reject(error);
  }

  const encodedId = encodeURIComponent(facultyId.trim());
  return apiRequest(`/api/v1/admin/faculty/${encodedId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

/**
 * Retrieves the faculty/admin project review queue with optional status & department filters.
 * Scoped by server session (faculty sees assigned guides; admin has global queue).
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number (1-based)
 * @param {number} [params.limit] - Page size limit (up to 50)
 * @param {string} [params.status] - Status filter ('submitted', 'under_review', 'approved', 'rejected', or 'all')
 * @param {string} [params.department] - Academic department filter
 * @param {AbortSignal} [params.signal] - Optional fetch abort signal
 * @returns {Promise<{ status: string, data: { projects: Array, pagination: Object } }>}
 */
export function getReviewQueue(params = {}) {
  const { page, limit, status, department, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (status && typeof status === 'string' && status.trim()) {
    searchParams.append('status', status.trim().toLowerCase());
  }
  if (department && typeof department === 'string' && department.trim()) {
    searchParams.append('department', department.trim());
  }

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/projects/review-queue${queryString ? `?${queryString}` : ''}`;

  return apiRequest(endpoint, { signal });
}

/**
 * Advances or finalizes project review lifecycle (faculty or admin role required).
 * Supports valid transitions: submitted -> under_review -> approved | rejected.
 * Automatically attaches the in-memory CSRF token via apiRequest.
 *
 * @param {string} projectId - Mongoose ObjectId of the project
 * @param {Object|string} decision - Review decision payload ({ status, reviewFeedback } or status string)
 * @returns {Promise<{ status: string, message: string, data: { project: Object } }>}
 */
export function reviewProject(projectId, decision) {
  if (!projectId || typeof projectId !== 'string' || !projectId.trim()) {
    const error = new Error('Project ID is required');
    error.status = 400;
    return Promise.reject(error);
  }
  if (!decision || (typeof decision !== 'object' && typeof decision !== 'string')) {
    const error = new Error('Review decision is required');
    error.status = 400;
    return Promise.reject(error);
  }

  const payload = typeof decision === 'string' ? { status: decision } : decision;
  const encodedId = encodeURIComponent(projectId.trim());
  const endpoint = `/api/v1/projects/${encodedId}/review`;

  return apiRequest(endpoint, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

/**
 * Checks the authenticated user's access permissions and active request state for a project.
 *
 * @param {string} projectId - Project identifier or slug
 * @param {Object} [options] - Optional fetch options (e.g. signal)
 * @returns {Promise<{ status: string, data: { access: Object } }>}
 */
export function getProjectAccessStatus(projectId, options = {}) {
  if (!projectId || typeof projectId !== 'string') {
    return Promise.reject(new Error('Project ID is required'));
  }
  const encodedId = encodeURIComponent(projectId.trim());
  return apiRequest(`/api/v1/projects/${encodedId}/access-status`, options);
}

/**
 * Lists private document metadata for an authorized user.
 * Server strictly verifies 'view_private_docs' access before returning metadata.
 *
 * @param {string} projectId - Project identifier or slug
 * @param {Object} [options] - Optional fetch options (e.g. signal)
 * @returns {Promise<{ status: string, data: { files: Array } }>}
 */
export function getProjectPrivateFiles(projectId, options = {}) {
  if (!projectId || typeof projectId !== 'string') {
    return Promise.reject(new Error('Project ID is required'));
  }
  const encodedId = encodeURIComponent(projectId.trim());
  return apiRequest(`/api/v1/projects/${encodedId}/files`, options);
}

/**
 * Submits an access request for a project's private assets.
 * Requires authentication and valid CSRF token.
 *
 * @param {string} projectId - Project identifier or slug
 * @param {Object} data - Request payload
 * @param {string} data.purpose - Explanation for requested access (10-500 chars)
 * @param {string} [data.accessLevel='view_private_docs'] - 'view_private_docs' or 'download_schematics_and_code'
 * @returns {Promise<{ status: string, message: string, data: { request: Object } }>}
 */
export function submitAccessRequest(projectId, data = {}) {
  if (!projectId || typeof projectId !== 'string') {
    return Promise.reject(new Error('Project ID is required'));
  }
  const encodedId = encodeURIComponent(projectId.trim());
  return apiRequest(`/api/v1/projects/${encodedId}/access-requests`, {
    method: 'POST',
    body: JSON.stringify({
      purpose: data.purpose,
      accessLevel: data.accessLevel || 'view_private_docs',
    }),
  });
}

/**
 * Generates an authorized, short-lived presigned download URL for a private file.
 * Strictly verifies 'download_schematics_and_code' access permission.
 *
 * @param {string} projectId - Project identifier or slug
 * @param {string} fileId - Private document subdocument ID
 * @returns {Promise<{ status: string, data: { downloadUrl: string, expiresInSeconds: number, file: Object } }>}
 */
export function downloadProjectPrivateFile(projectId, fileId) {
  if (!projectId || typeof projectId !== 'string') {
    return Promise.reject(new Error('Project ID is required'));
  }
  if (!fileId || typeof fileId !== 'string') {
    return Promise.reject(new Error('File ID is required'));
  }
  const encodedProjId = encodeURIComponent(projectId.trim());
  const encodedFileId = encodeURIComponent(fileId.trim());
  return apiRequest(`/api/v1/projects/${encodedProjId}/files/${encodedFileId}/download`);
}

/**
 * Retrieves the current authenticated user's access requests across all projects.
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number
 * @param {number} [params.limit] - Page limit
 * @param {string} [params.status] - Filter by status ('pending', 'approved', 'rejected', 'revoked', 'expired')
 * @param {AbortSignal} [params.signal] - Optional fetch signal
 * @returns {Promise<{ status: string, data: { requests: Array, pagination: Object } }>}
 */
export function getMyAccessRequests(params = {}) {
  const { page, limit, status, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (status && typeof status === 'string' && status.trim() && status !== 'all') {
    searchParams.append('status', status.trim().toLowerCase());
  }

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/access-requests/my-requests${queryString ? `?${queryString}` : ''}`;
  return apiRequest(endpoint, { signal });
}

/**
 * Retrieves the faculty/admin access request review queue.
 * Scoped by server session: faculty sees requests for supervised projects only;
 * admin has global institutional queue access.
 *
 * @param {Object} [params]
 * @param {number} [params.page] - Page number
 * @param {number} [params.limit] - Page limit
 * @param {string} [params.status] - Filter by status ('pending', 'approved', 'rejected', 'revoked', 'expired', or 'all')
 * @param {string} [params.projectId] - Optional project ID filter
 * @param {AbortSignal} [params.signal] - Optional fetch signal
 * @returns {Promise<{ status: string, data: { requests: Array, pagination: Object } }>}
 */
export function getAccessRequestQueue(params = {}) {
  const { page, limit, status, projectId, signal } = params;
  const searchParams = new URLSearchParams();

  if (page) searchParams.append('page', String(page));
  if (limit) searchParams.append('limit', String(limit));
  if (status && typeof status === 'string' && status.trim()) {
    searchParams.append('status', status.trim().toLowerCase());
  }
  if (projectId && typeof projectId === 'string' && projectId.trim()) {
    searchParams.append('projectId', projectId.trim());
  }

  const queryString = searchParams.toString();
  const endpoint = `/api/v1/access-requests/queue${queryString ? `?${queryString}` : ''}`;
  return apiRequest(endpoint, { signal });
}

/**
 * Approves a pending access request with an optional future expiry timestamp.
 *
 * @param {string} requestId - Access request ObjectId
 * @param {Object} [data] - Approval options
 * @param {string|Date} [data.expiresAt] - Optional ISO expiration timestamp
 * @returns {Promise<{ status: string, message: string, data: { grant: Object } }>}
 */
export function approveAccessRequest(requestId, data = {}) {
  if (!requestId || typeof requestId !== 'string') {
    return Promise.reject(new Error('Request ID is required'));
  }
  const encodedId = encodeURIComponent(requestId.trim());
  return apiRequest(`/api/v1/access-requests/${encodedId}/approve`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

/**
 * Rejects a pending access request with mandatory constructive feedback reason.
 *
 * @param {string} requestId - Access request ObjectId
 * @param {Object} data - Rejection payload
 * @param {string} data.reason - Required rejection explanation
 * @returns {Promise<{ status: string, message: string, data: { record: Object } }>}
 */
export function rejectAccessRequest(requestId, data = {}) {
  if (!requestId || typeof requestId !== 'string') {
    return Promise.reject(new Error('Request ID is required'));
  }
  if (!data?.reason || typeof data.reason !== 'string' || !data.reason.trim()) {
    return Promise.reject(new Error('A rejection reason is required'));
  }
  const encodedId = encodeURIComponent(requestId.trim());
  return apiRequest(`/api/v1/access-requests/${encodedId}/reject`, {
    method: 'PATCH',
    body: JSON.stringify({ reason: data.reason.trim() }),
  });
}

/**
 * Revokes an existing approved access grant with mandatory reason.
 *
 * @param {string} grantId - Access grant ObjectId
 * @param {Object} data - Revocation payload
 * @param {string} data.reason - Required revocation reason
 * @returns {Promise<{ status: string, message: string, data: { record: Object } }>}
 */
export function revokeAccessGrant(grantId, data = {}) {
  if (!grantId || typeof grantId !== 'string') {
    return Promise.reject(new Error('Grant ID is required'));
  }
  if (!data?.reason || typeof data.reason !== 'string' || !data.reason.trim()) {
    return Promise.reject(new Error('A revocation reason is required'));
  }
  const encodedId = encodeURIComponent(grantId.trim());
  return apiRequest(`/api/v1/access-requests/${encodedId}/revoke`, {
    method: 'PATCH',
    body: JSON.stringify({ reason: data.reason.trim() }),
  });
}

/**
 * Public Academic Project Verification API (Phase 7D.2A)
 * Queries the public verification endpoint by unique QR identifier.
 *
 * @param {string} identifier - Unique QR code identifier
 * @param {Object} [options] - Optional fetch options
 * @returns {Promise<{ status: string, data: { verification: Object, project: Object } }>}
 */
export function verifyProjectByQr(identifier, options = {}) {
  if (!identifier || typeof identifier !== 'string' || !identifier.trim()) {
    return Promise.reject(new Error('QR code identifier is required'));
  }
  const cleanId = encodeURIComponent(identifier.trim());
  return apiRequest(`/api/v1/verify/qr/${cleanId}`, options);
}

/**
 * Builds the dynamic QR code image URL for an approved project.
 *
 * @param {string} projectId - Mongoose ObjectId of the project
 * @param {string} [format='svg'] - 'svg' or 'png'
 * @param {boolean} [download=false] - When true, triggers browser download attachment
 * @returns {string} Fully qualified URL to fetch the QR image
 */
export function getProjectQrCodeUrl(projectId, format = 'svg', download = false) {
  if (!projectId || typeof projectId !== 'string') {
    return '';
  }
  const cleanId = encodeURIComponent(projectId.trim());
  const params = new URLSearchParams();
  if (format) {
    params.set('format', format.trim().toLowerCase());
  }
  if (download) {
    params.set('download', 'true');
  }
  const queryString = params.toString() ? `?${params.toString()}` : '';
  return `${API_BASE_URL}/api/v1/projects/${cleanId}/qrcode${queryString}`;
}

/**
 * Resolves the canonical public verification URL for a given QR code identifier.
 * Uses window.location.origin in browser environments to match the host.
 *
 * @param {string} qrCodeIdentifier - Unique QR code identifier
 * @returns {string} Fully qualified canonical verification URL, or empty string if invalid
 */
export function getCanonicalVerificationUrl(qrCodeIdentifier) {
  if (!qrCodeIdentifier || typeof qrCodeIdentifier !== 'string' || !qrCodeIdentifier.trim()) {
    return '';
  }
  const cleanId = encodeURIComponent(qrCodeIdentifier.trim());
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : (import.meta.env?.VITE_APP_URL || 'http://localhost:5173');
  return `${origin.replace(/\/+$/, '')}/verify/qr/${cleanId}`;
}

/**
 * Validates the format of a QR code identifier on the client.
 * Safe format: 5 to 64 alphanumeric characters, underscores, and hyphens.
 *
 * @param {string} identifier - Candidate QR identifier
 * @returns {boolean} True if format matches valid specification
 */
export function isValidQrIdentifier(identifier) {
  if (!identifier || typeof identifier !== 'string') {
    return false;
  }
  return /^[A-Za-z0-9_-]{5,64}$/.test(identifier.trim());
}

export default {
  API_BASE_URL,
  DEFAULT_API_TIMEOUT_MS,
  apiRequest,
  checkHealth,
  getCsrfToken,
  setCsrfToken,
  fetchCsrfToken,
  signup,
  login,
  getMe,
  logout,
  getProjects,
  getProjectBySlug,
  submitProject,
  getMySubmissions,
  getFacultyDirectory,
  getAdminFacultyList,
  createAdminFaculty,
  updateAdminFaculty,
  getReviewQueue,
  reviewProject,
  getProjectAccessStatus,
  getProjectPrivateFiles,
  submitAccessRequest,
  downloadProjectPrivateFile,
  getMyAccessRequests,
  getAccessRequestQueue,
  approveAccessRequest,
  rejectAccessRequest,
  revokeAccessGrant,
  verifyProjectByQr,
  getProjectQrCodeUrl,
  getCanonicalVerificationUrl,
  isValidQrIdentifier,
};




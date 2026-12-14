import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/useAuth';
import { Link } from '../../routes/router';
import {
  getProjectAccessStatus,
  getProjectPrivateFiles,
  submitAccessRequest,
  downloadProjectPrivateFile,
} from '../../services/api';

/**
 * Format bytes into human-readable string (KB, MB).
 */
function formatFileSize(bytes) {
  if (!bytes || isNaN(bytes)) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Friendly label for fileType codes
 */
const FILE_TYPE_LABELS = {
  circuit_schematic: 'Circuit Schematic',
  pcb_layout: 'PCB Layout',
  gerber_archive: 'Gerber Archive',
  firmware_source: 'Firmware Source',
  full_technical_report: 'Technical Report',
  bill_of_materials: 'Bill of Materials',
  other: 'Project Document',
};

const ACCESS_REASON_LABELS = {
  owner: 'Project Owner Inherent Access',
  team_member: 'Team Contributor Inherent Access',
  faculty_guide: 'Assigned Faculty Guide Access',
  admin: 'Institutional Administrator Access',
  approved_grant: 'Approved Access Grant',
};

export default function PrivateDocumentsSection({ projectId, allowAccessRequest = true }) {
  const { isAuthenticated, loading: authLoading } = useAuth();

  const isMountedRef = useRef(true);
  const activeProjectIdRef = useRef(projectId);
  const accessControllerRef = useRef(null);
  const filesControllerRef = useRef(null);

  // Access state from server
  const [access, setAccess] = useState(null);
  const [accessLoading, setAccessLoading] = useState(() => Boolean(projectId && isAuthenticated));
  const [accessError, setAccessError] = useState(null);

  // Private files list
  const [files, setFiles] = useState([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState(null);

  // Access request form modal/state
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [requestLevel, setRequestLevel] = useState('view_private_docs');
  const [requestPurpose, setRequestPurpose] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [formError, setFormError] = useState(null);
  const [formSuccess, setFormSuccess] = useState(null);

  // Download in-flight state by fileId
  const [downloadingFileId, setDownloadingFileId] = useState(null);
  const [downloadError, setDownloadError] = useState(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      accessControllerRef.current?.abort();
      filesControllerRef.current?.abort();
    };
  }, []);

  // Refresh access status helper (used by retry and post-request refresh)
  const refreshAccess = useCallback(async () => {
    const targetProjectId = projectId;
    accessControllerRef.current?.abort();

    if (!targetProjectId || !isAuthenticated) {
      setAccess(null);
      setAccessError(null);
      setFiles([]);
      setFilesError(null);
      setAccessLoading(false);
      return;
    }

    const controller = new AbortController();
    accessControllerRef.current = controller;
    setAccessLoading(true);
    setAccessError(null);
    try {
      const res = await getProjectAccessStatus(targetProjectId, { signal: controller.signal });
      if (
        !isMountedRef.current ||
        activeProjectIdRef.current !== targetProjectId ||
        accessControllerRef.current !== controller
      ) {
        return;
      }
      const nextAccess = res?.data?.access || null;
      setAccess(nextAccess);
      if (!nextAccess?.canViewPrivateDocs) {
        setFiles([]);
        setFilesError(null);
      }
    } catch (err) {
      if (
        err?.name === 'AbortError' ||
        !isMountedRef.current ||
        activeProjectIdRef.current !== targetProjectId ||
        accessControllerRef.current !== controller
      ) {
        return;
      }
      if (err.status !== 401) {
        setAccessError(err.message || 'Failed to verify project access permissions');
      }
      setAccess(null);
      setFiles([]);
      setFilesError(null);
    } finally {
      if (
        isMountedRef.current &&
        activeProjectIdRef.current === targetProjectId &&
        accessControllerRef.current === controller
      ) {
        accessControllerRef.current = null;
        setAccessLoading(false);
      }
    }
  }, [projectId, isAuthenticated]);

  // Refresh files helper (used by retry button)
  const refreshFiles = useCallback(async () => {
    const targetProjectId = projectId;
    filesControllerRef.current?.abort();

    if (!targetProjectId || !isAuthenticated || !access?.canViewPrivateDocs) {
      setFiles([]);
      setFilesError(null);
      setFilesLoading(false);
      return;
    }

    const controller = new AbortController();
    filesControllerRef.current = controller;
    setFilesLoading(true);
    setFilesError(null);
    try {
      const res = await getProjectPrivateFiles(targetProjectId, { signal: controller.signal });
      if (
        !isMountedRef.current ||
        activeProjectIdRef.current !== targetProjectId ||
        filesControllerRef.current !== controller
      ) {
        return;
      }
      setFiles(Array.isArray(res?.data?.files) ? res.data.files : []);
    } catch (err) {
      if (
        err?.name === 'AbortError' ||
        !isMountedRef.current ||
        activeProjectIdRef.current !== targetProjectId ||
        filesControllerRef.current !== controller
      ) {
        return;
      }
      setFilesError(err.message || 'Failed to retrieve private documents');
      setFiles([]);
    } finally {
      if (
        isMountedRef.current &&
        activeProjectIdRef.current === targetProjectId &&
        filesControllerRef.current === controller
      ) {
        filesControllerRef.current = null;
        setFilesLoading(false);
      }
    }
  }, [projectId, isAuthenticated, access?.canViewPrivateDocs]);

  // Synchronize access status and reset all project-specific state on projectId/auth change
  useEffect(() => {
    let cancelled = false;
    activeProjectIdRef.current = projectId;
    accessControllerRef.current?.abort();
    filesControllerRef.current?.abort();

    const controller = new AbortController();
    accessControllerRef.current = controller;

    async function syncAccess() {
      setAccess(null);
      setAccessError(null);
      setFiles([]);
      setFilesError(null);
      setFilesLoading(false);
      setShowRequestForm(false);
      setRequestLevel('view_private_docs');
      setRequestPurpose('');
      setSubmittingRequest(false);
      setFormError(null);
      setFormSuccess(null);
      setDownloadingFileId(null);
      setDownloadError(null);

      if (!projectId || !isAuthenticated) {
        setAccessLoading(false);
        return;
      }

      setAccessLoading(true);
      try {
        const res = await getProjectAccessStatus(projectId, { signal: controller.signal });
        if (cancelled || !isMountedRef.current || activeProjectIdRef.current !== projectId) {
          return;
        }
        setAccess(res?.data?.access || null);
        setAccessError(null);
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          cancelled ||
          !isMountedRef.current ||
          activeProjectIdRef.current !== projectId
        ) {
          return;
        }
        if (err.status !== 401) {
          setAccessError(err.message || 'Failed to verify project access permissions');
        }
        setAccess(null);
        setFiles([]);
        setFilesError(null);
      } finally {
        if (accessControllerRef.current === controller) {
          accessControllerRef.current = null;
        }
        if (!cancelled && isMountedRef.current && activeProjectIdRef.current === projectId) {
          setAccessLoading(false);
        }
      }
    }

    syncAccess();

    return () => {
      cancelled = true;
      controller.abort();
      if (accessControllerRef.current === controller) {
        accessControllerRef.current = null;
      }
    };
  }, [projectId, isAuthenticated]);

  // Synchronize private files list and clear stale files if authorization is lost
  useEffect(() => {
    let cancelled = false;
    filesControllerRef.current?.abort();

    const controller = new AbortController();
    filesControllerRef.current = controller;

    async function syncFiles() {
      if (!projectId || !isAuthenticated || !access?.canViewPrivateDocs) {
        setFiles([]);
        setFilesError(null);
        setFilesLoading(false);
        return;
      }

      setFiles([]);
      setFilesError(null);
      setFilesLoading(true);
      try {
        const res = await getProjectPrivateFiles(projectId, { signal: controller.signal });
        if (cancelled || !isMountedRef.current || activeProjectIdRef.current !== projectId) {
          return;
        }
        setFiles(Array.isArray(res?.data?.files) ? res.data.files : []);
        setFilesError(null);
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          cancelled ||
          !isMountedRef.current ||
          activeProjectIdRef.current !== projectId
        ) {
          return;
        }
        setFilesError(err.message || 'Failed to retrieve private documents');
        setFiles([]);
      } finally {
        if (filesControllerRef.current === controller) {
          filesControllerRef.current = null;
        }
        if (!cancelled && isMountedRef.current && activeProjectIdRef.current === projectId) {
          setFilesLoading(false);
        }
      }
    }

    syncFiles();

    return () => {
      cancelled = true;
      controller.abort();
      if (filesControllerRef.current === controller) {
        filesControllerRef.current = null;
      }
    };
  }, [projectId, isAuthenticated, access?.canViewPrivateDocs]);

  // Handle access request submission
  const handleSubmitRequest = async (e) => {
    e.preventDefault();
    if (!allowAccessRequest) return;

    const targetProjectId = projectId;
    setFormError(null);
    setFormSuccess(null);

    const trimmedPurpose = requestPurpose.trim();
    if (!trimmedPurpose || trimmedPurpose.length < 10) {
      setFormError('Please describe your evaluation purpose in at least 10 characters.');
      return;
    }
    if (trimmedPurpose.length > 500) {
      setFormError('Purpose cannot exceed 500 characters.');
      return;
    }

    setSubmittingRequest(true);
    try {
      const res = await submitAccessRequest(targetProjectId, {
        accessLevel: requestLevel,
        purpose: trimmedPurpose,
      });

      if (!isMountedRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }

      setFormSuccess(res.message || 'Access request submitted successfully for faculty review.');
      setRequestPurpose('');
      setShowRequestForm(false);
      await refreshAccess();
    } catch (err) {
      if (!isMountedRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }
      setFormError(err.message || 'Failed to submit access request. Please try again.');
    } finally {
      if (isMountedRef.current && activeProjectIdRef.current === targetProjectId) {
        setSubmittingRequest(false);
      }
    }
  };

  // Handle secure presigned download
  const handleDownload = async (file) => {
    if (!access?.canDownloadSchematicsAndCode) {
      setDownloadError('You do not have permission to download private files for this project.');
      return;
    }

    const targetProjectId = projectId;
    setDownloadingFileId(file.id);
    setDownloadError(null);

    try {
      const res = await downloadProjectPrivateFile(targetProjectId, file.id);
      if (!isMountedRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }

      const downloadUrl = res?.data?.downloadUrl;

      if (!downloadUrl) {
        throw new Error('Server did not return a valid download link.');
      }

      // Transient download trigger without storing URL in localStorage or sessionStorage
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = file.originalFileName || 'document.bin';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      if (!isMountedRef.current || activeProjectIdRef.current !== targetProjectId) {
        return;
      }
      setDownloadError(err.message || 'Failed to generate secure download. The link may have expired.');
    } finally {
      if (isMountedRef.current && activeProjectIdRef.current === targetProjectId) {
        setDownloadingFileId(null);
      }
    }
  };

  return (
    <section className="detail-section-card private-docs-section" aria-labelledby="private-docs-heading">
      <div className="section-card-header-row">
        <div>
          <h2 id="private-docs-heading" className="detail-card-heading">
            Technical Documents &amp; Source Assets
          </h2>
          <p className="detail-card-desc">
            Confidential engineering assets including KiCad/Altium schematics, PCB layout gerbers, and microcontroller firmware.
          </p>
        </div>

        {access?.canViewPrivateDocs && (
          <span className="workflow-status-badge badge-access-granted">
            {access.canDownloadSchematicsAndCode ? 'FULL DOWNLOAD ACCESS' : 'VIEW-ONLY ACCESS'}
          </span>
        )}
      </div>

      {/* Global Error Banner */}
      {accessError && (
        <div className="alert-banner alert-banner-error" role="alert">
          <span className="alert-icon">⚠️</span>
          <span>{accessError}</span>
          <button type="button" onClick={refreshAccess} className="btn-link-action" style={{ marginLeft: 'auto' }}>
            Retry
          </button>
        </div>
      )}

      {/* Download Error Banner */}
      {downloadError && (
        <div className="alert-banner alert-banner-error" role="alert">
          <span className="alert-icon">⚠️</span>
          <span>{downloadError}</span>
          <button type="button" onClick={() => setDownloadError(null)} className="alert-close-btn" aria-label="Dismiss error">
            ×
          </button>
        </div>
      )}

      {/* Success Notification */}
      {formSuccess && (
        <div className="alert-banner alert-banner-success" role="status">
          <span className="alert-icon">✓</span>
          <span>{formSuccess}</span>
          <button type="button" onClick={() => setFormSuccess(null)} className="alert-close-btn" aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}

      {/* STATE 1: Loading Access Check */}
      {(authLoading || accessLoading) && (
        <div className="private-docs-loading">
          <div className="loading-spinner-small" aria-hidden="true" />
          <span>Verifying departmental access credentials...</span>
        </div>
      )}

      {/* STATE 2: Unauthenticated Visitor */}
      {!authLoading && !accessLoading && !isAuthenticated && (
        <div className="access-gate-card">
          <div className="access-gate-icon" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <div className="access-gate-content">
            <h3 className="access-gate-title">Institutional Authentication Required</h3>
            <p className="access-gate-text">
              Engineering schematics, firmware source code, and validation data are protected under academic intellectual property governance. Please sign in with your student or faculty account to request access.
            </p>
            <div className="access-gate-actions">
              <Link to="/login" className="btn-primary" style={{ padding: '0.45rem 1.1rem', fontSize: '0.85rem' }}>
                Sign In to Request
              </Link>
              <Link to="/signup" className="btn-secondary" style={{ padding: '0.45rem 1.1rem', fontSize: '0.85rem' }}>
                Register as Student
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* STATE 3: Authorized User (Can View Documents) */}
      {!accessLoading && !accessError && isAuthenticated && access?.canViewPrivateDocs && (
        <div className="authorized-docs-container">
          {/* Access context note */}
          <div className="access-info-bar">
            <div className="access-info-badge">
              <span className="badge-dot" style={{ backgroundColor: '#10b981' }} />
              <span>
                {ACCESS_REASON_LABELS[access.reason] || 'Authorized Access'}
              </span>
            </div>

            {access.expiresAt && !Number.isNaN(new Date(access.expiresAt).getTime()) && (
              <span className="access-expiry-text">
                Access valid until: {new Date(access.expiresAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
              </span>
            )}

            {allowAccessRequest && !access.canDownloadSchematicsAndCode && (
              <button
                type="button"
                className="btn-link-action"
                onClick={() => {
                  setRequestLevel('download_schematics_and_code');
                  setShowRequestForm(true);
                }}
              >
                + Request Download Permission
              </button>
            )}
          </div>

          {/* Loading files */}
          {filesLoading && (
            <div className="private-docs-loading">
              <div className="loading-spinner-small" aria-hidden="true" />
              <span>Loading technical documents...</span>
            </div>
          )}

          {/* Files load error */}
          {filesError && (
            <div className="alert-banner alert-banner-error" role="alert">
              <span>{filesError}</span>
              <button type="button" onClick={refreshFiles} className="btn-link-action" style={{ marginLeft: 'auto' }}>
                Retry
              </button>
            </div>
          )}

          {/* Empty files state */}
          {!filesLoading && !filesError && files.length === 0 && (
            <div className="empty-docs-box">
              <div className="empty-docs-icon" aria-hidden="true">📁</div>
              <h4 className="empty-docs-title">No Private Documents Attached</h4>
              <p className="empty-docs-text">
                No confidential technical files or schematics have been registered for this project yet.
              </p>
            </div>
          )}

          {/* Files list */}
          {!filesLoading && files.length > 0 && (
            <div className="private-files-grid">
              {files.map((file) => (
                <div key={file.id} className="private-file-card">
                  <div className="file-card-main">
                    <div className="file-card-icon" aria-hidden="true">
                      {file.fileType === 'circuit_schematic' || file.fileType === 'pcb_layout' ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="2" y="2" width="20" height="20" rx="2" />
                          <path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5" />
                        </svg>
                      ) : file.fileType === 'firmware_source' ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="16 18 22 12 16 6" />
                          <polyline points="8 6 2 12 8 18" />
                        </svg>
                      ) : (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <polyline points="14 2 14 8 20 8" />
                        </svg>
                      )}
                    </div>

                    <div className="file-card-details">
                      <div className="file-card-title-row">
                        <h4 className="file-card-title">{file.title}</h4>
                        <span className="file-type-pill">
                          {FILE_TYPE_LABELS[file.fileType] || file.fileType}
                        </span>
                      </div>

                      <div className="file-card-meta-row">
                        <span className="file-meta-name" title={file.originalFileName}>
                          {file.originalFileName}
                        </span>
                        <span className="file-meta-sep">•</span>
                        <span className="file-meta-size">{formatFileSize(file.fileSizeBytes)}</span>
                        {file.uploadedAt && !Number.isNaN(new Date(file.uploadedAt).getTime()) && (
                          <>
                            <span className="file-meta-sep">•</span>
                            <span className="file-meta-date">
                              Uploaded {new Date(file.uploadedAt).toLocaleDateString()}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="file-card-action">
                    {access.canDownloadSchematicsAndCode ? (
                      <button
                        type="button"
                        className="btn-download-file"
                        onClick={() => handleDownload(file)}
                        disabled={downloadingFileId === file.id}
                        aria-label={`Download ${file.title}`}
                      >
                        {downloadingFileId === file.id ? (
                          <>
                            <span className="loading-spinner-tiny" aria-hidden="true" />
                            <span>Generating URL...</span>
                          </>
                        ) : (
                          <>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                              <polyline points="7 10 12 15 17 10" />
                              <line x1="12" y1="15" x2="12" y2="3" />
                            </svg>
                            <span>Download</span>
                          </>
                        )}
                      </button>
                    ) : (
                      <span className="badge-view-only-tag" title="Approved for document viewing. Downloading schematics and firmware requires download permission.">
                        🔒 View Only
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* STATE 4: Authenticated User (Not Authorized to View Documents) */}
      {!accessLoading && !accessError && isAuthenticated && !access?.canViewPrivateDocs && (
        <div className="unauthorized-access-box">
          {!allowAccessRequest ? (
            <div className="access-gate-card" role="status">
              <div className="access-gate-icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </div>
              <div className="access-gate-content">
                <h3 className="access-gate-title">Restricted Technical Assets</h3>
                <p className="access-gate-text">
                  Private engineering documents for this submission are only visible to assigned faculty guides, project contributors, or administrators.
                </p>
              </div>
            </div>
          ) : access?.activeRequest?.status === 'pending' ? (
            <div className="access-status-card status-pending-card">
              <div className="access-card-header">
                <span className="status-badge-pending">⏳ Access Request Under Evaluation</span>
                <span className="status-date">
                  {access.activeRequest.createdAt
                    ? `Submitted ${new Date(access.activeRequest.createdAt).toLocaleDateString()}`
                    : 'Submitted Recently'}
                </span>
              </div>
              <p className="access-card-body">
                Your request to access <strong>{access.activeRequest.accessLevel === 'download_schematics_and_code' ? 'Download Schematics & Code' : 'View Technical Documents'}</strong> has been routed to the assigned faculty supervisor for academic review.
              </p>
              <div className="access-purpose-snippet">
                <strong>Stated Purpose:</strong> &ldquo;{access.activeRequest.purpose}&rdquo;
              </div>
              <div className="access-footer-actions">
                <Link to="/my-access-requests" className="btn-link-action">
                  View My Access Requests Dashboard →
                </Link>
              </div>
            </div>
          ) : access?.activeRequest?.status === 'rejected' ? (
            /* Sub-state: Rejected Request */
            <div className="access-status-card status-rejected-card">
              <div className="access-card-header">
                <span className="status-badge-rejected">✕ Access Request Returned</span>
                {access.activeRequest.decidedAt && (
                  <span className="status-date">
                    Decided {new Date(access.activeRequest.decidedAt).toLocaleDateString()}
                  </span>
                )}
              </div>
              <p className="access-card-body">
                The supervising faculty reviewer returned your access request with the following feedback:
              </p>
              {access.activeRequest.rejectionReason && (
                <div className="access-rejection-quote">
                  &ldquo;{access.activeRequest.rejectionReason}&rdquo;
                </div>
              )}
              <div className="access-footer-actions">
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: '0.45rem 1rem', fontSize: '0.85rem' }}
                  onClick={() => setShowRequestForm(true)}
                >
                  Submit Revised Request
                </button>
              </div>
            </div>
          ) : access?.activeRequest?.status === 'revoked' ? (
            /* Sub-state: Revoked Grant */
            <div className="access-status-card status-revoked-card">
              <div className="access-card-header">
                <span className="status-badge-revoked">🔒 Access Permission Revoked</span>
              </div>
              <p className="access-card-body">
                Previous access privileges were revoked by the departmental committee:
              </p>
              {access.activeRequest.revocationReason && (
                <div className="access-rejection-quote">
                  &ldquo;{access.activeRequest.revocationReason}&rdquo;
                </div>
              )}
              <div className="access-footer-actions">
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: '0.45rem 1rem', fontSize: '0.85rem' }}
                  onClick={() => setShowRequestForm(true)}
                >
                  Request Re-evaluation
                </button>
              </div>
            </div>
          ) : access?.activeRequest?.status === 'expired' ? (
            /* Sub-state: Expired Grant */
            <div className="access-status-card status-expired-card">
              <div className="access-card-header">
                <span className="status-badge-expired">⏰ Access Grant Expired</span>
              </div>
              <p className="access-card-body">
                Your previous approved evaluation grant has reached its expiration date. You can request a renewal if your study or defense is ongoing.
              </p>
              <div className="access-footer-actions">
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: '0.45rem 1rem', fontSize: '0.85rem' }}
                  onClick={() => setShowRequestForm(true)}
                >
                  Request Renewal
                </button>
              </div>
            </div>
          ) : (
            /* Sub-state: No active request / First-time access */
            <div className="access-gate-card">
              <div className="access-gate-icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </div>
              <div className="access-gate-content">
                <h3 className="access-gate-title">Restricted Technical Assets</h3>
                <p className="access-gate-text">
                  Complete PCB fabrication Gerber archives, circuit schematics, and embedded source firmware are restricted to accredited evaluators and project committee members. Submit a request detailing your academic or evaluation purpose to obtain permission.
                </p>
                <div className="access-gate-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: '0.45rem 1.1rem', fontSize: '0.85rem' }}
                    onClick={() => setShowRequestForm(true)}
                  >
                    Request Document Access
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ACCESS REQUEST MODAL / INLINE FORM */}
      {allowAccessRequest && showRequestForm && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-request-title">
          <div className="modal-card">
            <div className="modal-header">
              <h3 id="modal-request-title" className="modal-title">
                Request Private Document Access
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => {
                  setShowRequestForm(false);
                  setFormError(null);
                }}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSubmitRequest} className="modal-form">
              {formError && (
                <div className="alert-banner alert-banner-error" role="alert" style={{ marginBottom: '1rem' }}>
                  <span>{formError}</span>
                </div>
              )}

              {/* Access Level Selector */}
              <div className="form-group">
                <label className="form-label">Requested Permission Level</label>
                <div className="radio-group-cards">
                  <label className={`radio-card ${requestLevel === 'view_private_docs' ? 'radio-card-selected' : ''}`}>
                    <input
                      type="radio"
                      name="accessLevel"
                      value="view_private_docs"
                      checked={requestLevel === 'view_private_docs'}
                      onChange={() => setRequestLevel('view_private_docs')}
                    />
                    <div className="radio-card-content">
                      <div className="radio-card-title">View Private Documents</div>
                      <div className="radio-card-desc">
                        Inspect verified architecture drawings, technical reports, and schematics metadata.
                      </div>
                    </div>
                  </label>

                  <label className={`radio-card ${requestLevel === 'download_schematics_and_code' ? 'radio-card-selected' : ''}`}>
                    <input
                      type="radio"
                      name="accessLevel"
                      value="download_schematics_and_code"
                      checked={requestLevel === 'download_schematics_and_code'}
                      onChange={() => setRequestLevel('download_schematics_and_code')}
                    />
                    <div className="radio-card-content">
                      <div className="radio-card-title">Download Schematics &amp; Firmware</div>
                      <div className="radio-card-desc">
                        Full download permission for KiCad PCB layouts, Gerber packages, and microcontroller firmware.
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {/* Purpose Textarea */}
              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                  <label htmlFor="request-purpose" className="form-label" style={{ marginBottom: 0 }}>
                    Academic / Evaluation Purpose <span style={{ color: 'var(--accent-red)' }}>*</span>
                  </label>
                  <span style={{ fontSize: '0.75rem', color: requestPurpose.trim().length > 500 ? 'var(--accent-red)' : 'var(--text-muted)' }}>
                    {requestPurpose.trim().length} / 500 characters
                  </span>
                </div>
                <textarea
                  id="request-purpose"
                  className="form-textarea"
                  rows="4"
                  placeholder="Explain why you require access to these technical assets (e.g. project defense evaluation, capstone research comparison, hardware laboratory auditing)..."
                  value={requestPurpose}
                  onChange={(e) => setRequestPurpose(e.target.value)}
                  maxLength={500}
                  required
                />
                <span className="form-hint">
                  Minimum 10 characters required. Reviewed by the assigned faculty guide.
                </span>
              </div>

              {/* Modal Footer */}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setShowRequestForm(false);
                    setFormError(null);
                  }}
                  disabled={submittingRequest}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={submittingRequest || requestPurpose.trim().length < 10}
                >
                  {submittingRequest ? (
                    <>
                      <span className="loading-spinner-tiny" aria-hidden="true" />
                      <span>Submitting...</span>
                    </>
                  ) : (
                    'Submit Request for Review'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import {
  getMySubmissions,
  getProjectQrCodeUrl,
  getCanonicalVerificationUrl,
  isValidQrIdentifier,
} from '../services/api';
import { copyToClipboard } from '../utils/clipboard';
import PrintableLaboratoryBadgeModal from '../components/projects/PrintableLaboratoryBadgeModal';

/**
 * Status presentation mapping for project submission review lifecycle
 */
const STATUS_CONFIG = {
  submitted: {
    label: 'Pending Review',
    className: 'status-pill-submitted',
    description: 'Submitted and queued for department faculty guide review.',
  },
  under_review: {
    label: 'Under Active Review',
    className: 'status-pill-under_review',
    description: 'Faculty reviewer is currently evaluating this project.',
  },
  approved: {
    label: 'Approved & Published',
    className: 'status-pill-approved',
    description: 'Project is verified and publicly available in the academic repository.',
  },
  rejected: {
    label: 'Revisions Requested',
    className: 'status-pill-rejected',
    description: 'The evaluator has provided feedback requiring project revisions.',
  },
};

export default function MySubmissionsPage() {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { navigate } = useRouter();

  const [submissions, setSubmissions] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [copyStateByProject, setCopyStateByProject] = useState({});
  const [failedQrImages, setFailedQrImages] = useState({});
  const [selectedBadgeProject, setSelectedBadgeProject] = useState(null);
  const copyTimeoutRefs = useRef({});

  // Cleanup pending copy feedback timers on component unmount
  useEffect(() => {
    const timeouts = copyTimeoutRefs.current;
    return () => {
      Object.values(timeouts).forEach(clearTimeout);
    };
  }, []);

  const handleCopyVerificationLink = useCallback(async (project) => {
    const projectId = project?.id;
    if (!projectId) return;

    const targetUrl =
      project.canonicalUrl ||
      (project.qrCodeIdentifier && isValidQrIdentifier(project.qrCodeIdentifier)
        ? getCanonicalVerificationUrl(project.qrCodeIdentifier)
        : '');

    if (!targetUrl) {
      setCopyStateByProject((prev) => ({
        ...prev,
        [projectId]: { status: 'error', error: 'Canonical verification link is unavailable.' },
      }));
      return;
    }

    try {
      await copyToClipboard(targetUrl);
      setCopyStateByProject((prev) => ({
        ...prev,
        [projectId]: { status: 'copied', error: null },
      }));

      if (copyTimeoutRefs.current[projectId]) {
        clearTimeout(copyTimeoutRefs.current[projectId]);
      }
      copyTimeoutRefs.current[projectId] = setTimeout(() => {
        setCopyStateByProject((prev) => {
          const next = { ...prev };
          delete next[projectId];
          return next;
        });
      }, 2500);
    } catch (err) {
      setCopyStateByProject((prev) => ({
        ...prev,
        [projectId]: { status: 'error', error: err?.message || 'Unable to copy link to clipboard.' },
      }));

      if (copyTimeoutRefs.current[projectId]) {
        clearTimeout(copyTimeoutRefs.current[projectId]);
      }
      copyTimeoutRefs.current[projectId] = setTimeout(() => {
        setCopyStateByProject((prev) => {
          const next = { ...prev };
          delete next[projectId];
          return next;
        });
      }, 2500);
    }
  }, []);

  // Redirect unauthenticated guests to login
  useEffect(() => {
    if (!authLoading && (!isAuthenticated || !user)) {
      navigate('/login', { replace: true });
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Fetch submissions from backend for pagination and retry
  const fetchSubmissions = useCallback(async (pageToFetch = 1) => {
    setLoading(true);
    setError(null);
    try {
      const response = await getMySubmissions({ page: pageToFetch, limit: 10 });
      if (response?.data) {
        setSubmissions(response.data.submissions || []);
        if (response.data.pagination) {
          setPagination(response.data.pagination);
        }
      }
    } catch (err) {
      setError(err.message || 'Failed to retrieve project submissions. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let ignore = false;
    if (isAuthenticated && user) {
      getMySubmissions({ page: 1, limit: 10 })
        .then((response) => {
          if (!ignore && response?.data) {
            setSubmissions(response.data.submissions || []);
            if (response.data.pagination) {
              setPagination(response.data.pagination);
            }
          }
        })
        .catch((err) => {
          if (!ignore) {
            setError(err.message || 'Failed to retrieve project submissions. Please try again.');
          }
        })
        .finally(() => {
          if (!ignore) {
            setLoading(false);
          }
        });
    }
    return () => {
      ignore = true;
    };
  }, [isAuthenticated, user]);

  // Loading state during auth verification
  if (authLoading || !isAuthenticated || !user) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '6rem 1rem' }}>
        <div style={{ color: 'var(--text-muted)' }}>Verifying session authorization...</div>
      </div>
    );
  }

  // Role Gate: Only students and administrators
  if (user.role !== 'student' && user.role !== 'admin') {
    return (
      <div className="auth-page-wrapper">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <div className="auth-badge">Student Portal Restricted</div>
          <h1 className="auth-title">Student Access Only</h1>
          <p className="auth-subtitle" style={{ marginBottom: '1.5rem' }}>
            The submissions dashboard is reserved for student project owners and laboratory administrators.
          </p>
          <Link to="/" className="btn-secondary">
            Return to Public Repository
          </Link>
        </div>
      </div>
    );
  }

  const handlePageChange = (newPage) => {
    if (newPage >= 1 && newPage <= pagination.totalPages && !loading) {
      fetchSubmissions(newPage);
      window.scrollTo({ top: 80, behavior: 'smooth' });
    }
  };

  return (
    <div className="container-page submissions-container">
      {/* Page Header */}
      <div className="submissions-header">
        <div>
          <div className="auth-badge" style={{ marginBottom: '0.75rem' }}>
            <span className="badge-dot" />
            Student Portal
          </div>
          <h1 className="submissions-title">My Project Submissions</h1>
          <p className="submissions-subtitle">
            Track evaluation progress, review state transitions, and faculty feedback for your submitted academic projects.
          </p>
        </div>

        <div className="submissions-header-actions">
          <Link to="/submit-project" className="btn-primary" aria-label="Submit a new project">
            + Submit New Project
          </Link>
          <Link to="/profile" className="btn-secondary" aria-label="View student profile">
            Profile
          </Link>
        </div>
      </div>

      {/* Error Alert with Retry */}
      {error && (
        <div className="auth-alert auth-alert-error" style={{ marginBottom: '2rem' }} role="alert">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{error}</span>
            <button
              type="button"
              className="btn-secondary"
              style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
              onClick={() => fetchSubmissions(pagination.page)}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading ? (
        <div className="submissions-loading-stack">
          {[1, 2, 3].map((n) => (
            <div key={n} className="submission-card submission-skeleton">
              <div className="skeleton-bar" style={{ width: '40%', height: '24px', marginBottom: '1rem' }} />
              <div className="skeleton-bar" style={{ width: '65%', height: '16px', marginBottom: '1.5rem' }} />
              <div className="skeleton-bar" style={{ width: '100%', height: '60px' }} />
            </div>
          ))}
        </div>
      ) : submissions.length === 0 ? (
        /* Empty State */
        <div className="submissions-empty-card">
          <div className="submissions-empty-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="12" y1="18" x2="12" y2="12" />
              <line x1="9" y1="15" x2="15" y2="15" />
            </svg>
          </div>
          <h2 className="submissions-empty-title">No Project Submissions Yet</h2>
          <p className="submissions-empty-desc">
            You haven&apos;t submitted any laboratory projects yet. Submit your project for department faculty review, physical QR hardware verification, and inclusion in the EC LAB academic repository.
          </p>
          <Link to="/submit-project" className="btn-primary" style={{ padding: '0.8rem 2rem' }}>
            + Submit Your First Project
          </Link>
        </div>
      ) : (
        /* Submissions List */
        <div className="submissions-stack">
          {submissions.map((project) => {
            const statusInfo = STATUS_CONFIG[project.status] || {
              label: project.status,
              className: 'status-pill-submitted',
              description: 'Project review state.',
            };

            const formattedDate = project.createdAt
              ? new Date(project.createdAt).toLocaleDateString('en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : null;

            return (
              <div key={project.id} className="submission-card">
                {/* Card Top Row: Title, Category, Status Badge */}
                <div className="submission-card-header">
                  <div className="submission-title-group">
                    <span className="submission-category-badge">{project.category}</span>
                    <h2 className="submission-card-title">{project.title}</h2>
                  </div>

                  <div className="submission-status-box">
                    <span className={`status-pill ${statusInfo.className}`}>
                      <span className="status-pill-dot" />
                      {statusInfo.label}
                    </span>
                  </div>
                </div>

                {/* Metadata Row: Year, Semester, Lab, Hardware QR */}
                <div className="submission-meta-row">
                  <div className="submission-meta-item">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                      <line x1="16" y1="2" x2="16" y2="6" />
                      <line x1="8" y1="2" x2="8" y2="6" />
                      <line x1="3" y1="10" x2="21" y2="10" />
                    </svg>
                    <span>{project.academicYear} • Semester {project.semester}</span>
                  </div>

                  <div className="submission-meta-item">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                    </svg>
                    <span>{project.laboratory}</span>
                  </div>

                  {project.qrCodeIdentifier && (
                    <div className="submission-meta-item submission-qr-tag">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="7" height="7" />
                        <rect x="14" y="3" width="7" height="7" />
                        <rect x="14" y="14" width="7" height="7" />
                        <rect x="3" y="14" width="7" height="7" />
                      </svg>
                      <code>{project.qrCodeIdentifier}</code>
                    </div>
                  )}

                  {formattedDate && (
                    <div className="submission-meta-item submission-date">
                      Submitted on {formattedDate}
                    </div>
                  )}
                </div>

                {/* Summary */}
                <p className="submission-summary">{project.summary}</p>

                {/* Rejection / Revision Feedback Callout */}
                {project.status === 'rejected' && project.reviewFeedback && (
                  <div className="submission-feedback-callout" role="alert">
                    <div className="submission-feedback-header">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="12" y1="8" x2="12" y2="12" />
                        <line x1="12" y1="16" x2="12.01" y2="16" />
                      </svg>
                      <strong>Faculty Review Feedback & Revisions Requested:</strong>
                    </div>
                    <p className="submission-feedback-content">{project.reviewFeedback}</p>
                    <div className="submission-feedback-tip">
                      Review the feedback above and prepare an updated submission incorporating the requested changes.
                    </div>
                  </div>
                )}

                {/* Review Notice for Pending/Under Review */}
                {project.status === 'submitted' && (
                  <div className="submission-status-notice">
                    <span>
                      <strong>Status:</strong> Queued for evaluation. Your assigned faculty guide has been notified and will review your submission soon.
                    </span>
                  </div>
                )}

                {project.status === 'under_review' && (
                  <div className="submission-status-notice" style={{ borderColor: 'rgba(147, 51, 234, 0.25)', backgroundColor: 'rgba(147, 51, 234, 0.05)' }}>
                    <span style={{ color: '#7e22ce' }}>
                      <strong>Status:</strong> A faculty reviewer has opened your project and is actively conducting evaluation.
                    </span>
                  </div>
                )}

                {/* Guides and Team Members Attribution Chips */}
                <div className="submission-chips-row">
                  {Array.isArray(project.facultyGuides) && project.facultyGuides.length > 0 && (
                    <div className="submission-chip-group">
                      <span className="submission-chip-label">Guides:</span>
                      {project.facultyGuides.map((guide, idx) => (
                        <span key={idx} className="submission-chip submission-chip-guide">
                          {guide.name}{guide.designation ? ` (${guide.designation})` : ''}
                        </span>
                      ))}
                    </div>
                  )}

                  {Array.isArray(project.teamMembers) && project.teamMembers.length > 0 && (
                    <div className="submission-chip-group">
                      <span className="submission-chip-label">Team:</span>
                      {project.teamMembers.map((member, idx) => (
                        <span key={idx} className="submission-chip submission-chip-member">
                          {member.name} {member.rollNumber ? `• ${member.rollNumber}` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Tags */}
                {Array.isArray(project.tags) && project.tags.length > 0 && (
                  <div className="submission-tags-row">
                    {project.tags.map((tag, idx) => (
                      <span key={idx} className="tag-pill" style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem' }}>
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                {/* Approved Project QR Quick Access (Phase 7D.2D Step 4) */}
                {project.status === 'approved' && project.id && project.qrCodeIdentifier && isValidQrIdentifier(project.qrCodeIdentifier) && (
                  <div className="submission-qr-section" aria-label={`QR verification for ${project.title}`}>
                    <div className="submission-qr-header">
                      <div className="submission-qr-heading">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                          <rect x="3" y="3" width="7" height="7" />
                          <rect x="14" y="3" width="7" height="7" />
                          <rect x="3" y="14" width="7" height="7" />
                          <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
                        </svg>
                        <span>Verified QR Code &amp; Quick Access</span>
                      </div>
                      <span className="submission-qr-id-pill">
                        <code>{project.qrCodeIdentifier}</code>
                      </span>
                    </div>

                    <div className="submission-qr-body">
                      {/* QR Image Preview */}
                      <div className="submission-qr-preview-box">
                        {!failedQrImages[project.id] ? (
                          <img
                            src={getProjectQrCodeUrl(project.id, 'svg')}
                            alt={`Official QR code for ${project.title}`}
                            className="submission-qr-preview-img"
                            loading="lazy"
                            onError={() =>
                              setFailedQrImages((prev) => ({ ...prev, [project.id]: true }))
                            }
                          />
                        ) : (
                          <div className="submission-qr-img-fallback">
                            <span aria-hidden="true">ℹ</span>
                            <span>QR image offline</span>
                          </div>
                        )}
                      </div>

                      {/* QR Details and Quick Actions */}
                      <div className="submission-qr-details">
                        <p className="submission-qr-explainer">
                          Official peer-reviewed QR code for hardware prototypes, academic posters, and verification badges.
                        </p>

                        <div className="submission-qr-actions-row">
                          <Link
                            to={`/verify/qr/${project.qrCodeIdentifier}`}
                            className="btn-qr-action btn-qr-action-view"
                            aria-label={`View public verification record for ${project.title}`}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3" />
                            </svg>
                            <span>View Record</span>
                          </Link>

                          <a
                            href={getProjectQrCodeUrl(project.id, 'png', true)}
                            className="btn-qr-action btn-qr-action-download"
                            download={`eclab-qr-${project.qrCodeIdentifier}.png`}
                            title={`Download high-resolution PNG for ${project.title}`}
                            aria-label="Download QR code as PNG image"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                            </svg>
                            <span>Download PNG</span>
                          </a>

                          <a
                            href={getProjectQrCodeUrl(project.id, 'svg', true)}
                            className="btn-qr-action btn-qr-action-download"
                            download={`eclab-qr-${project.qrCodeIdentifier}.svg`}
                            title={`Download vector SVG for ${project.title}`}
                            aria-label="Download QR code as vector SVG"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                            </svg>
                            <span>Download SVG</span>
                          </a>

                          <button
                            type="button"
                            className={`btn-qr-action btn-qr-action-copy ${copyStateByProject[project.id]?.status === 'copied' ? 'is-copied' : ''} ${copyStateByProject[project.id]?.status === 'error' ? 'is-error' : ''}`}
                            onClick={() => handleCopyVerificationLink(project)}
                            aria-label="Copy canonical verification link to clipboard"
                            title="Copy canonical verification link"
                          >
                            {copyStateByProject[project.id]?.status === 'copied' ? (
                              <>
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                                <span>Copied Link!</span>
                              </>
                            ) : copyStateByProject[project.id]?.status === 'error' ? (
                              <>
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                                  <circle cx="12" cy="12" r="10" />
                                  <line x1="12" y1="8" x2="12" y2="12" />
                                  <line x1="12" y1="16" x2="12.01" y2="16" />
                                </svg>
                                <span>Copy Failed</span>
                              </>
                            ) : (
                              <>
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                </svg>
                                <span>Copy Verification Link</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            className="btn-qr-action btn-qr-action-print"
                            onClick={() => setSelectedBadgeProject(project)}
                            aria-label={`Print laboratory QR badge for ${project.title}`}
                            title="Print laboratory QR badge"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                              <polyline points="6 9 6 2 18 2 18 9" />
                              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                              <rect x="6" y="14" width="12" height="8" />
                            </svg>
                            <span>Print Badge</span>
                          </button>
                        </div>

                        {copyStateByProject[project.id]?.status === 'error' && copyStateByProject[project.id]?.error && (
                          <div className="submission-qr-copy-error" role="alert">
                            {copyStateByProject[project.id].error}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Card Actions Footer */}
                <div className="submission-card-footer">
                  {project.status === 'approved' ? (
                    <Link
                      to={`/projects/${project.slug}`}
                      className="btn-primary"
                      style={{ padding: '0.55rem 1.25rem', fontSize: '0.875rem' }}
                      aria-label={`View ${project.title} in public repository`}
                    >
                      View in Public Repository →
                    </Link>
                  ) : (
                    <span className="submission-confidential-tag">
                      Private Submission (Visible to assigned faculty evaluators only)
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {pagination.totalPages > 1 && (
        <div className="pagination-bar">
          <button
            type="button"
            className="btn-secondary pagination-btn"
            disabled={!pagination.hasPrevPage || loading}
            onClick={() => handlePageChange(pagination.page - 1)}
          >
            ← Previous
          </button>

          <span className="pagination-info">
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} total submissions)
          </span>

          <button
            type="button"
            className="btn-secondary pagination-btn"
            disabled={!pagination.hasNextPage || loading}
            onClick={() => handlePageChange(pagination.page + 1)}
          >
            Next →
          </button>
        </div>
      )}

      {/* Printable Laboratory QR Badge Modal (Phase 7D.2D Step 5) */}
      {selectedBadgeProject && (
        <PrintableLaboratoryBadgeModal
          project={selectedBadgeProject}
          isOpen={Boolean(selectedBadgeProject)}
          onClose={() => setSelectedBadgeProject(null)}
        />
      )}
    </div>
  );
}

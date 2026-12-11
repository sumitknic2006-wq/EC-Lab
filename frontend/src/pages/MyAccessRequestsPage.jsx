import { useState, useEffect, useCallback } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import { getMyAccessRequests } from '../services/api';

const STATUS_CONFIG = {
  pending: {
    label: 'Under Review',
    className: 'status-pill-submitted',
    description: 'Awaiting faculty evaluation.',
  },
  approved: {
    label: 'Approved',
    className: 'status-pill-approved',
    description: 'Active grant approved by supervisor.',
  },
  rejected: {
    label: 'Revisions / Returned',
    className: 'status-pill-rejected',
    description: 'Evaluation feedback provided.',
  },
  revoked: {
    label: 'Revoked',
    className: 'status-pill-revoked',
    description: 'Access permission terminated by committee.',
  },
  expired: {
    label: 'Expired',
    className: 'status-pill-expired',
    description: 'Evaluation grant elapsed.',
  },
};

const ACCESS_LEVEL_LABELS = {
  view_private_docs: 'View Private Documents',
  download_schematics_and_code: 'Download Schematics & Firmware',
};

export default function MyAccessRequestsPage() {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { navigate } = useRouter();

  const [requests, setRequests] = useState([]);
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
  const [statusFilter, setStatusFilter] = useState('all');

  // Route protection
  useEffect(() => {
    if (!authLoading && (!isAuthenticated || !user)) {
      navigate('/login', { replace: true });
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Fetch access requests for pagination and manual retry
  const fetchRequests = useCallback(async (pageToFetch = 1, currentStatus = statusFilter) => {
    setLoading(true);
    setError(null);
    try {
      const response = await getMyAccessRequests({
        page: pageToFetch,
        limit: 10,
        status: currentStatus,
      });

      if (response?.data) {
        setRequests(response.data.requests || []);
        if (response.data.pagination) {
          setPagination(response.data.pagination);
        }
      }
    } catch (err) {
      setError(err.message || 'Failed to retrieve access requests. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  // Synchronize on authentication and filter change
  useEffect(() => {
    let ignore = false;
    if (isAuthenticated && user) {
      getMyAccessRequests({
        page: 1,
        limit: 10,
        status: statusFilter,
      })
        .then((response) => {
          if (!ignore && response?.data) {
            setRequests(response.data.requests || []);
            if (response.data.pagination) {
              setPagination(response.data.pagination);
            }
            setError(null);
          }
        })
        .catch((err) => {
          if (!ignore) {
            setError(err.message || 'Failed to retrieve access requests. Please try again.');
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
  }, [isAuthenticated, user, statusFilter]);

  const handleStatusFilterChange = (newStatus) => {
    setStatusFilter(newStatus);
  };

  const handlePageChange = (newPage) => {
    fetchRequests(newPage, statusFilter);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (authLoading) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '5rem 1rem' }}>
        <div className="loading-spinner-small" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
        <p style={{ color: 'var(--text-muted)' }}>Verifying credentials...</p>
      </div>
    );
  }

  return (
    <div className="container-page my-submissions-page-wrapper">
      {/* Page Header */}
      <div className="submissions-header-block">
        <div className="submissions-header-title-group">
          <div className="badge-eclab" style={{ alignSelf: 'flex-start', marginBottom: '0.5rem' }}>
            <span className="badge-dot" />
            <span>Academic Asset Governance</span>
          </div>
          <h1 className="submissions-page-title">My Technical Access Requests</h1>
          <p className="submissions-page-subtitle">
            Track evaluation permissions, faculty decision feedback, and active grant lifecycles for restricted laboratory schematics and source code.
          </p>
        </div>

        <div className="submissions-header-actions">
          <Link to="/" className="btn-secondary" style={{ padding: '0.5rem 1.1rem', fontSize: '0.875rem' }}>
            Browse Projects
          </Link>
          <Link to="/my-submissions" className="btn-secondary" style={{ padding: '0.5rem 1.1rem', fontSize: '0.875rem' }}>
            My Project Submissions
          </Link>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="filter-pill-row" role="tablist" aria-label="Filter access requests by status">
        {[
          { key: 'all', label: 'All Requests' },
          { key: 'pending', label: 'Pending Review' },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Revisions / Returned' },
          { key: 'revoked', label: 'Revoked' },
          { key: 'expired', label: 'Expired' },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={statusFilter === tab.key}
            className={`filter-pill-btn ${statusFilter === tab.key ? 'filter-pill-active' : ''}`}
            onClick={() => handleStatusFilterChange(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Error state */}
      {error && (
        <div className="alert-banner alert-banner-error" role="alert" style={{ marginBottom: '1.5rem' }}>
          <span className="alert-icon">⚠️</span>
          <span>{error}</span>
          <button
            type="button"
            className="btn-link-action"
            onClick={() => fetchRequests(pagination.page, statusFilter)}
            style={{ marginLeft: 'auto' }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="submissions-loading-container">
          <div className="loading-spinner-small" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
          <p style={{ color: 'var(--text-muted)' }}>Retrieving your access requests from EC LAB...</p>
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && requests.length === 0 && (
        <div className="empty-submissions-card">
          <div className="empty-submissions-icon" aria-hidden="true">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <h2 className="empty-submissions-title">No Access Requests Found</h2>
          <p className="empty-submissions-desc">
            {statusFilter !== 'all'
              ? `You do not have any access requests currently marked as "${statusFilter}".`
              : 'You have not submitted any technical asset access requests yet. Visit verified projects to request schematics or firmware access.'}
          </p>
          <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
            <Link to="/" className="btn-primary" style={{ padding: '0.5rem 1.25rem' }}>
              Explore Projects
            </Link>
            {statusFilter !== 'all' && (
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.5rem 1.25rem' }}
                onClick={() => handleStatusFilterChange('all')}
              >
                Clear Filter
              </button>
            )}
          </div>
        </div>
      )}

      {/* Requests List */}
      {!loading && !error && requests.length > 0 && (
        <div className="submissions-list-container">
          {requests.map((req) => {
            const statusMeta = STATUS_CONFIG[req.status] || {
              label: req.status,
              className: 'status-pill-submitted',
            };

            const projectSlug = req.project?.slug;
            const projectTitle = req.project?.title || 'Unknown Project';

            return (
              <article key={req.id} className="submission-card">
                {/* Header Row */}
                <div className="submission-card-header">
                  <div className="submission-card-title-group">
                    {projectSlug ? (
                      <Link to={`/projects/${projectSlug}`} className="submission-card-title-link">
                        <h2 className="submission-card-title">{projectTitle}</h2>
                      </Link>
                    ) : (
                      <h2 className="submission-card-title">{projectTitle}</h2>
                    )}

                    <div className="submission-card-meta-row">
                      {req.project?.category && (
                        <span className="meta-badge-category">{req.project.category}</span>
                      )}
                      {req.project?.department && (
                        <span className="meta-badge-dept">{req.project.department}</span>
                      )}
                      {req.project?.academicYear && (
                        <span className="meta-badge-dept">AY {req.project.academicYear}</span>
                      )}
                    </div>
                  </div>

                  <div className="submission-card-status-block">
                    <span className={`status-pill ${statusMeta.className}`}>
                      {statusMeta.label}
                    </span>
                  </div>
                </div>

                {/* Body Details */}
                <div className="submission-card-body">
                  <div className="request-level-banner">
                    <span className="request-level-label">Requested Level:</span>
                    <span className="request-level-val">
                      {ACCESS_LEVEL_LABELS[req.accessLevel] || req.accessLevel}
                    </span>
                  </div>

                  <div className="request-purpose-block">
                    <span className="request-purpose-title">Stated Purpose:</span>
                    <p className="request-purpose-text">&ldquo;{req.purpose}&rdquo;</p>
                  </div>

                  {/* Rejection / Revision Feedback Box */}
                  {req.status === 'rejected' && req.rejectionReason && (
                    <div className="feedback-notice-card" style={{ marginTop: '0.75rem' }}>
                      <div className="feedback-notice-header">
                        <span className="feedback-notice-icon">💬</span>
                        <span className="feedback-notice-title">Reviewer Feedback</span>
                      </div>
                      <p className="feedback-notice-body">{req.rejectionReason}</p>
                    </div>
                  )}

                  {/* Revocation Reason Box */}
                  {req.status === 'revoked' && req.revocationReason && (
                    <div className="feedback-notice-card" style={{ marginTop: '0.75rem', borderColor: 'rgba(244, 63, 94, 0.3)' }}>
                      <div className="feedback-notice-header">
                        <span className="feedback-notice-icon">🔒</span>
                        <span className="feedback-notice-title">Revocation Reason</span>
                      </div>
                      <p className="feedback-notice-body">{req.revocationReason}</p>
                    </div>
                  )}

                  {/* Decision Notes if provided */}
                  {req.decisionNotes && req.status === 'approved' && (
                    <div className="feedback-notice-card" style={{ marginTop: '0.75rem', borderColor: 'rgba(16, 185, 129, 0.3)' }}>
                      <div className="feedback-notice-header">
                        <span className="feedback-notice-icon">📝</span>
                        <span className="feedback-notice-title">Evaluator Notes</span>
                      </div>
                      <p className="feedback-notice-body">{req.decisionNotes}</p>
                    </div>
                  )}
                </div>

                {/* Card Footer / Timestamps */}
                <div className="submission-card-footer">
                  <div className="submission-footer-meta">
                    <span className="footer-meta-item">
                      Requested:{' '}
                      {req.createdAt
                        ? new Date(req.createdAt).toLocaleDateString('en-US', {
                            year: 'numeric',
                            month: 'short',
                            day: 'numeric',
                          })
                        : 'Recent'}
                    </span>

                    {req.decidedAt && (
                      <span className="footer-meta-item">
                        • Decided: {new Date(req.decidedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                        {req.decidedBy?.name ? ` by ${req.decidedBy.name}` : ''}
                      </span>
                    )}

                    {req.expiresAt && (
                      <span className="footer-meta-item" style={{ color: req.status === 'expired' ? 'var(--text-muted)' : '#10b981' }}>
                        • Expiration: {new Date(req.expiresAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                      </span>
                    )}
                  </div>

                  {projectSlug && (
                    <div className="submission-footer-action">
                      <Link to={`/projects/${projectSlug}`} className="btn-link-action">
                        Open Project Record →
                      </Link>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {!loading && !error && pagination.totalPages > 1 && (
        <div className="pagination-wrapper" aria-label="Access requests pagination">
          <button
            type="button"
            className="pagination-btn"
            disabled={!pagination.hasPrevPage}
            onClick={() => handlePageChange(pagination.page - 1)}
            aria-label="Previous page"
          >
            ← Previous
          </button>
          <span className="pagination-info">
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} requests)
          </span>
          <button
            type="button"
            className="pagination-btn"
            disabled={!pagination.hasNextPage}
            onClick={() => handlePageChange(pagination.page + 1)}
            aria-label="Next page"
          >
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

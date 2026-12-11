import { useState, useEffect, useCallback } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import {
  getAccessRequestQueue,
  approveAccessRequest,
  rejectAccessRequest,
  revokeAccessGrant,
} from '../services/api';

const STATUS_CONFIG = {
  pending: {
    label: 'Pending Review',
    pillClass: 'status-pill-submitted',
    description: 'Requires faculty/admin evaluation.',
  },
  approved: {
    label: 'Approved Grant',
    pillClass: 'status-pill-approved',
    description: 'Active access grant.',
  },
  rejected: {
    label: 'Returned / Rejected',
    pillClass: 'status-pill-rejected',
    description: 'Rejection feedback provided.',
  },
  revoked: {
    label: 'Revoked',
    pillClass: 'status-pill-revoked',
    description: 'Revoked by committee.',
  },
  expired: {
    label: 'Expired',
    pillClass: 'status-pill-expired',
    description: 'Grant period has elapsed.',
  },
};

const ACCESS_LEVEL_LABELS = {
  view_private_docs: 'View Private Documents',
  download_schematics_and_code: 'Download Schematics & Code',
};

export default function AccessManagementPage() {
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
  const [queueError, setQueueError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState('pending');

  // Decision Modal State
  // { type: 'approve' | 'reject' | 'revoke', request: Object } | null
  const [activeModal, setActiveModal] = useState(null);
  const [modalDays, setModalDays] = useState('30');
  const [modalReason, setModalReason] = useState('');
  const [submittingAction, setSubmittingAction] = useState(false);
  const [actionError, setActionError] = useState(null);

  // Security Gate: unauthenticated redirect to login; students redirect to my-access-requests
  useEffect(() => {
    if (!authLoading) {
      if (!isAuthenticated || !user) {
        navigate('/login', { replace: true });
      } else if (user.role !== 'faculty' && user.role !== 'admin') {
        navigate('/my-access-requests', { replace: true });
      }
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Fetch queue
  const fetchQueue = useCallback(async (pageToFetch = 1, currentStatus = statusFilter) => {
    setLoading(true);
    setQueueError(null);
    try {
      const response = await getAccessRequestQueue({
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
      setQueueError(err.message || 'Failed to retrieve access management queue.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  // Synchronize on authentication and filter change
  useEffect(() => {
    let ignore = false;
    if (isAuthenticated && user && (user.role === 'faculty' || user.role === 'admin')) {
      getAccessRequestQueue({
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
            setQueueError(null);
          }
        })
        .catch((err) => {
          if (!ignore) {
            setQueueError(err.message || 'Failed to retrieve access management queue.');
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

  const handleStatusFilter = (st) => {
    setStatusFilter(st);
  };

  const handlePageChange = (newPage) => {
    fetchQueue(newPage, statusFilter);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Open decision modal
  const openApproveModal = (req) => {
    setActiveModal({ type: 'approve', request: req });
    setModalDays('30');
    setActionError(null);
  };

  const openRejectModal = (req) => {
    setActiveModal({ type: 'reject', request: req });
    setModalReason('');
    setActionError(null);
  };

  const openRevokeModal = (req) => {
    setActiveModal({ type: 'revoke', request: req });
    setModalReason('');
    setActionError(null);
  };

  const closeModal = () => {
    if (submittingAction) return;
    setActiveModal(null);
    setModalReason('');
    setActionError(null);
  };

  // Submit Decision
  const handleExecuteDecision = async (e) => {
    e.preventDefault();
    if (!activeModal) return;

    setActionError(null);
    setActionSuccess(null);
    const { type, request } = activeModal;

    setSubmittingAction(true);
    try {
      if (type === 'approve') {
        // Calculate expiration date
        const days = parseInt(modalDays, 10);
        let expiresAt = null;
        if (days > 0) {
          const d = new Date();
          d.setDate(d.getDate() + days);
          expiresAt = d.toISOString();
        }

        const res = await approveAccessRequest(request.id, { expiresAt });
        setActionSuccess(res.message || 'Access request approved successfully.');
      } else if (type === 'reject') {
        const trimmed = modalReason.trim();
        if (!trimmed) {
          setActionError('A constructive rejection reason is required.');
          setSubmittingAction(false);
          return;
        }

        const res = await rejectAccessRequest(request.id, { reason: trimmed });
        setActionSuccess(res.message || 'Access request rejected successfully.');
      } else if (type === 'revoke') {
        const trimmed = modalReason.trim();
        if (!trimmed) {
          setActionError('A mandatory revocation reason is required.');
          setSubmittingAction(false);
          return;
        }

        const res = await revokeAccessGrant(request.id, { reason: trimmed });
        setActionSuccess(res.message || 'Access grant revoked successfully.');
      }

      closeModal();
      await fetchQueue(pagination.page, statusFilter);
    } catch (err) {
      setActionError(err.message || 'Failed to complete evaluation decision. Please try again.');
    } finally {
      setSubmittingAction(false);
    }
  };

  if (authLoading) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '5rem 1rem' }}>
        <div className="loading-spinner-small" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
        <p style={{ color: 'var(--text-muted)' }}>Verifying administrative credentials...</p>
      </div>
    );
  }

  const isAdmin = user?.role === 'admin';

  return (
    <div className="container-page review-dashboard-container">
      {/* Page Header */}
      <div className="review-dashboard-header">
        <div className="review-dashboard-title-group">
          <div className="review-dashboard-header-badge">
            <span className="badge-dot" style={{ backgroundColor: isAdmin ? 'var(--accent-red)' : '#38bdf8' }} />
            <span>
              {isAdmin ? 'Institutional Global Access Oversight' : 'Supervised Projects Access Queue'}
            </span>
          </div>
          <h1 className="review-dashboard-title">Technical Document Access Requests</h1>
          <p className="review-dashboard-subtitle">
            {isAdmin
              ? 'Evaluate, approve, and manage confidential document permissions across all institutional academic projects.'
              : 'Review and decide technical document access requests for your supervised laboratory capstone projects.'}
          </p>
        </div>

        <div className="review-dashboard-header-actions">
          <Link to="/review-dashboard" className="btn-secondary" style={{ padding: '0.45rem 1rem', fontSize: '0.825rem' }}>
            Project Submission Queue →
          </Link>
        </div>
      </div>

      {/* Global Success / Error Banners */}
      {actionSuccess && (
        <div className="alert-banner alert-banner-success" role="status" style={{ marginBottom: '1.25rem' }}>
          <span className="alert-icon">✓</span>
          <span>{actionSuccess}</span>
          <button type="button" onClick={() => setActionSuccess(null)} className="alert-close-btn" aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}

      {queueError && (
        <div className="alert-banner alert-banner-error" role="alert" style={{ marginBottom: '1.25rem' }}>
          <span className="alert-icon">⚠️</span>
          <span>{queueError}</span>
          <button
            type="button"
            className="btn-link-action"
            onClick={() => fetchQueue(pagination.page, statusFilter)}
            style={{ marginLeft: 'auto' }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="filter-pill-row" role="tablist" aria-label="Filter access queue by status">
        {[
          { key: 'pending', label: 'Pending Review' },
          { key: 'approved', label: 'Approved Grants' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'revoked', label: 'Revoked' },
          { key: 'expired', label: 'Expired' },
          { key: 'all', label: 'All Records' },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={statusFilter === tab.key}
            className={`filter-pill-btn ${statusFilter === tab.key ? 'filter-pill-active' : ''}`}
            onClick={() => handleStatusFilter(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Loading Skeleton */}
      {loading && (
        <div className="queue-loading-state">
          <div className="loading-spinner-small" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
          <p style={{ color: 'var(--text-muted)' }}>Loading technical access evaluation queue...</p>
        </div>
      )}

      {/* Empty State */}
      {!loading && !queueError && requests.length === 0 && (
        <div className="empty-submissions-card">
          <div className="empty-submissions-icon" aria-hidden="true">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <h2 className="empty-submissions-title">Queue Clear</h2>
          <p className="empty-submissions-desc">
            {statusFilter === 'pending'
              ? 'There are no pending technical document access requests requiring your review.'
              : `No access requests found with status "${statusFilter}".`}
          </p>
          {statusFilter !== 'pending' && (
            <div style={{ marginTop: '1rem' }}>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.45rem 1.1rem' }}
                onClick={() => handleStatusFilter('pending')}
              >
                View Pending Requests
              </button>
            </div>
          )}
        </div>
      )}

      {/* Access Requests Table / Cards */}
      {!loading && !queueError && requests.length > 0 && (
        <div className="queue-list-container">
          {requests.map((req) => {
            const statusMeta = STATUS_CONFIG[req.status] || {
              label: req.status,
              pillClass: 'status-pill-submitted',
            };

            const projectSlug = req.project?.slug;
            const projectTitle = req.project?.title || 'Unknown Project';

            return (
              <div key={req.id} className="queue-card">
                {/* Header Row */}
                <div className="queue-card-header">
                  <div className="queue-card-title-block">
                    {projectSlug ? (
                      <Link to={`/projects/${projectSlug}`} className="queue-card-title-link">
                        <h3 className="queue-card-title">{projectTitle}</h3>
                      </Link>
                    ) : (
                      <h3 className="queue-card-title">{projectTitle}</h3>
                    )}

                    <div className="queue-card-meta-row">
                      {req.project?.department && (
                        <span className="queue-meta-pill">{req.project.department}</span>
                      )}
                      {req.project?.academicYear && (
                        <span className="queue-meta-pill">AY {req.project.academicYear}</span>
                      )}
                      <span className="queue-meta-pill" style={{ color: '#38bdf8', borderColor: 'rgba(56, 189, 248, 0.3)' }}>
                        {ACCESS_LEVEL_LABELS[req.accessLevel] || req.accessLevel}
                      </span>
                    </div>
                  </div>

                  <span className={`status-pill ${statusMeta.pillClass}`}>
                    {statusMeta.label}
                  </span>
                </div>

                {/* Requester Identity & Purpose */}
                <div className="queue-card-content">
                  <div className="requester-info-bar">
                    <div className="requester-name">
                      <strong>Requester:</strong> {req.user?.name || 'Student'} ({req.user?.rollNumber || 'No Roll'})
                    </div>
                    <div className="requester-email">
                      {req.user?.email} • {req.user?.department || 'Department N/A'}
                    </div>
                  </div>

                  <div className="queue-purpose-box">
                    <div className="queue-purpose-label">Evaluation Purpose</div>
                    <p className="queue-purpose-text">&ldquo;{req.purpose}&rdquo;</p>
                  </div>

                  {/* Feedback / Notes */}
                  {req.rejectionReason && (
                    <div className="feedback-notice-card" style={{ marginTop: '0.5rem' }}>
                      <span className="feedback-notice-title">Rejection Feedback:</span>
                      <p className="feedback-notice-body">{req.rejectionReason}</p>
                    </div>
                  )}

                  {req.revocationReason && (
                    <div className="feedback-notice-card" style={{ marginTop: '0.5rem', borderColor: 'rgba(244, 63, 94, 0.3)' }}>
                      <span className="feedback-notice-title">Revocation Reason:</span>
                      <p className="feedback-notice-body">{req.revocationReason}</p>
                    </div>
                  )}

                  {req.expiresAt && req.status === 'approved' && (
                    <div style={{ fontSize: '0.8rem', color: '#10b981', marginTop: '0.4rem' }}>
                      Grant active until: {new Date(req.expiresAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                    </div>
                  )}
                </div>

                {/* Footer & Actions */}
                <div className="queue-card-footer">
                  <div className="queue-card-timestamp">
                    Submitted:{' '}
                    {req.createdAt
                      ? new Date(req.createdAt).toLocaleDateString('en-US', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })
                      : 'Recent'}
                    {req.decidedAt && (
                      <span> • Decided: {new Date(req.decidedAt).toLocaleDateString()}</span>
                    )}
                  </div>

                  <div className="queue-action-buttons">
                    {/* Pending actions: Approve or Reject */}
                    {req.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          className="btn-primary"
                          style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
                          onClick={() => openApproveModal(req)}
                        >
                          Approve Grant
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem', color: 'var(--accent-red)', borderColor: 'rgba(244, 63, 94, 0.3)' }}
                          onClick={() => openRejectModal(req)}
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {/* Approved actions: Revoke */}
                    {req.status === 'approved' && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem', color: 'var(--accent-red)', borderColor: 'rgba(244, 63, 94, 0.3)' }}
                        onClick={() => openRevokeModal(req)}
                      >
                        Revoke Grant
                      </button>
                    )}

                    {projectSlug && (
                      <Link to={`/projects/${projectSlug}`} className="btn-link-action" style={{ fontSize: '0.8rem' }}>
                        View Project
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {!loading && !queueError && pagination.totalPages > 1 && (
        <div className="pagination-wrapper" aria-label="Access management pagination">
          <button
            type="button"
            className="pagination-btn"
            disabled={!pagination.hasPrevPage}
            onClick={() => handlePageChange(pagination.page - 1)}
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
          >
            Next →
          </button>
        </div>
      )}

      {/* DECISION MODALS */}
      {activeModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3 className="modal-title">
                {activeModal.type === 'approve'
                  ? 'Approve Document Access Grant'
                  : activeModal.type === 'reject'
                  ? 'Reject Access Request'
                  : 'Revoke Access Grant'}
              </h3>
              <button type="button" className="modal-close-btn" onClick={closeModal} aria-label="Close modal">
                ×
              </button>
            </div>

            <form onSubmit={handleExecuteDecision} className="modal-form">
              {actionError && (
                <div className="alert-banner alert-banner-error" role="alert" style={{ marginBottom: '1rem' }}>
                  <span>{actionError}</span>
                </div>
              )}

              <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
                Project: <strong>{activeModal.request.project?.title || 'Selected Project'}</strong>
                <br />
                Requester: <strong>{activeModal.request.user?.name}</strong> ({activeModal.request.user?.rollNumber})
              </p>

              {/* APPROVAL FORM: Expiry Selection */}
              {activeModal.type === 'approve' && (
                <div className="form-group">
                  <label htmlFor="grant-expiry" className="form-label">Grant Validity Duration</label>
                  <select
                    id="grant-expiry"
                    className="form-select"
                    value={modalDays}
                    onChange={(e) => setModalDays(e.target.value)}
                  >
                    <option value="7">7 Days (Short Technical Review)</option>
                    <option value="30">30 Days (Standard Evaluation Cycle)</option>
                    <option value="90">90 Days (Full Academic Semester)</option>
                    <option value="180">180 Days (Extended Research Grant)</option>
                    <option value="0">Indefinite (No Automatic Expiration)</option>
                  </select>
                  <span className="form-hint">
                    After the validity period elapses, the grant automatically transitions to expired.
                  </span>
                </div>
              )}

              {/* REJECTION FORM: Mandatory Constructive Reason */}
              {activeModal.type === 'reject' && (
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                    <label htmlFor="rejection-reason" className="form-label" style={{ marginBottom: 0 }}>
                      Constructive Rejection Reason <span style={{ color: 'var(--accent-red)' }}>*</span>
                    </label>
                    <span style={{ fontSize: '0.75rem', color: modalReason.trim().length > 500 ? 'var(--accent-red)' : 'var(--text-muted)' }}>
                      {modalReason.trim().length} / 500
                    </span>
                  </div>
                  <textarea
                    id="rejection-reason"
                    className="form-textarea"
                    rows="4"
                    placeholder="Provide specific feedback or requirements the student must fulfill to qualify for technical asset access..."
                    value={modalReason}
                    onChange={(e) => setModalReason(e.target.value)}
                    maxLength={500}
                    required
                  />
                  <span className="form-hint">
                    Mandatory. This explanation will be displayed to the student in their dashboard.
                  </span>
                </div>
              )}

              {/* REVOCATION FORM: Mandatory Revocation Reason */}
              {activeModal.type === 'revoke' && (
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                    <label htmlFor="revocation-reason" className="form-label" style={{ marginBottom: 0 }}>
                      Reason for Revoking Access <span style={{ color: 'var(--accent-red)' }}>*</span>
                    </label>
                    <span style={{ fontSize: '0.75rem', color: modalReason.trim().length > 500 ? 'var(--accent-red)' : 'var(--text-muted)' }}>
                      {modalReason.trim().length} / 500
                    </span>
                  </div>
                  <textarea
                    id="revocation-reason"
                    className="form-textarea"
                    rows="4"
                    placeholder="State the institutional reason for terminating this access grant..."
                    value={modalReason}
                    onChange={(e) => setModalReason(e.target.value)}
                    maxLength={500}
                    required
                  />
                  <span className="form-hint">
                    Mandatory audit record. Revoked grants immediately terminate file download and viewing rights.
                  </span>
                </div>
              )}

              {/* Modal Buttons */}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={closeModal}
                  disabled={submittingAction}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={
                    activeModal.type !== 'approve'
                      ? { backgroundColor: 'var(--accent-red)' }
                      : {}
                  }
                  disabled={
                    submittingAction ||
                    (activeModal.type !== 'approve' && !modalReason.trim())
                  }
                >
                  {submittingAction ? (
                    <>
                      <span className="loading-spinner-tiny" aria-hidden="true" />
                      <span>Processing...</span>
                    </>
                  ) : activeModal.type === 'approve' ? (
                    'Confirm Approval'
                  ) : activeModal.type === 'reject' ? (
                    'Submit Rejection'
                  ) : (
                    'Confirm Revocation'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

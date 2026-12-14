import { useState, useEffect, useCallback } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import { getReviewQueue, reviewProject } from '../services/api';
import PrivateDocumentsSection from '../components/projects/PrivateDocumentsSection';

/**
 * Status presentation mapping for review lifecycle
 */
const STATUS_CONFIG = {
  submitted: {
    label: 'Submitted (Pending Review)',
    pillClass: 'status-pill-submitted',
    description: 'Awaiting initial evaluation by an assigned faculty reviewer.',
  },
  under_review: {
    label: 'Under Active Review',
    pillClass: 'status-pill-under_review',
    description: 'Faculty reviewer is actively examining code, schematics, and documentation.',
  },
  approved: {
    label: 'Approved & Published',
    pillClass: 'status-pill-approved',
    description: 'Institutional verification granted. Accessible in the public academic repository.',
  },
  rejected: {
    label: 'Revisions Requested',
    pillClass: 'status-pill-rejected',
    description: 'Evaluator requested changes with required constructive feedback.',
  },
};

const DEPARTMENTS = [
  'Electronics & Communication Engineering',
  'VLSI & Embedded Systems',
  'Robotics & Automation',
  'Signal Processing & Communications',
  'Internet of Things (IoT)',
  'Artificial Intelligence & Machine Learning',
];

/**
 * Validates whether a given string is a safe HTTP or HTTPS URL.
 */
function isValidHttpUrl(str) {
  if (!str || typeof str !== 'string') return false;
  try {
    const parsed = new URL(str.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function ReviewDashboardPage() {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { navigate } = useRouter();

  // Queue state
  const [projects, setProjects] = useState([]);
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

  // Filters
  const [statusFilter, setStatusFilter] = useState(''); // '' means default (submitted + under_review)
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [page, setPage] = useState(1);

  // Selected project for deep inspection
  const [selectedProjectId, setSelectedProjectId] = useState(null);

  // Review action state
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [actionSuccessMessage, setActionSuccessMessage] = useState(null);

  // Modals / Confirmation dialog states
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    action: null, // 'under_review' | 'approved' | 'rejected'
    projectId: null,
    projectTitle: '',
  });
  const [rejectionFeedback, setRejectionFeedback] = useState('');

  // Redirect unauthenticated guests to login
  useEffect(() => {
    if (!authLoading && (!isAuthenticated || !user)) {
      navigate('/login', { replace: true });
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Fetch queue from backend
  const fetchQueue = useCallback(async (pageToFetch = 1, currentStatus = statusFilter, currentDept = departmentFilter) => {
    setLoading(true);
    setQueueError(null);
    try {
      const params = { page: pageToFetch, limit: 10 };
      if (currentStatus) params.status = currentStatus;
      if (currentDept) params.department = currentDept;

      const response = await getReviewQueue(params);
      if (response?.data) {
        const fetchedProjects = response.data.projects || [];
        setProjects(fetchedProjects);
        if (response.data.pagination) {
          setPagination(response.data.pagination);
        }
        // Auto-select first project if nothing selected or current selection not in new list
        setSelectedProjectId((prevId) => {
          if (fetchedProjects.length === 0) return null;
          const stillExists = fetchedProjects.some((p) => p.id === prevId);
          return stillExists ? prevId : fetchedProjects[0].id;
        });
      }
    } catch (err) {
      setQueueError(err.message || 'Failed to load project review queue.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, departmentFilter]);

  // Initial load effect
  useEffect(() => {
    let ignore = false;
    if (isAuthenticated && user && (user.role === 'faculty' || user.role === 'admin')) {
      const params = { page, limit: 10 };
      if (statusFilter) params.status = statusFilter;
      if (departmentFilter) params.department = departmentFilter;

      getReviewQueue(params)
        .then((response) => {
          if (!ignore && response?.data) {
            const fetchedProjects = response.data.projects || [];
            setProjects(fetchedProjects);
            if (response.data.pagination) {
              setPagination(response.data.pagination);
            }
            setSelectedProjectId((prevId) => {
              if (fetchedProjects.length === 0) return null;
              const exists = fetchedProjects.some((p) => p.id === prevId);
              return exists ? prevId : fetchedProjects[0].id;
            });
          }
        })
        .catch((err) => {
          if (!ignore) {
            setQueueError(err.message || 'Failed to load review queue.');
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
  }, [isAuthenticated, user, page, statusFilter, departmentFilter]);

  // Loading state during auth verification
  if (authLoading || !isAuthenticated || !user) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '6rem 1rem' }}>
        <div style={{ color: 'var(--text-muted)' }}>Verifying reviewer credentials...</div>
      </div>
    );
  }

  // Role Gate: Only faculty and administrators
  if (user.role !== 'faculty' && user.role !== 'admin') {
    return (
      <div className="auth-page-wrapper">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <div className="auth-badge">Review Queue Restricted</div>
          <h1 className="auth-title">Access Denied</h1>
          <p className="auth-subtitle" style={{ marginBottom: '1.5rem' }}>
            The Project Review Dashboard is reserved for authorized faculty guides and laboratory administrators.
          </p>
          <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
            <Link to="/my-submissions" className="btn-primary">
              View My Submissions
            </Link>
            <Link to="/" className="btn-secondary">
              Public Repository
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Find currently selected project
  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;

  // Filter change handlers
  const handleStatusFilterChange = (newStatus) => {
    setStatusFilter(newStatus);
    setPage(1);
    fetchQueue(1, newStatus, departmentFilter);
  };

  const handleDepartmentFilterChange = (newDept) => {
    setDepartmentFilter(newDept);
    setPage(1);
    fetchQueue(1, statusFilter, newDept);
  };

  const handlePageChange = (newPage) => {
    if (newPage >= 1 && newPage <= pagination.totalPages && !loading) {
      setPage(newPage);
      fetchQueue(newPage, statusFilter, departmentFilter);
      window.scrollTo({ top: 120, behavior: 'smooth' });
    }
  };

  // Open confirmation modal
  const openActionModal = (action, project) => {
    setActionError(null);
    setActionSuccessMessage(null);
    setRejectionFeedback('');
    setConfirmModal({
      isOpen: true,
      action,
      projectId: project.id,
      projectTitle: project.title,
    });
  };

  const closeActionModal = () => {
    if (actionLoading) return;
    setConfirmModal({
      isOpen: false,
      action: null,
      projectId: null,
      projectTitle: '',
    });
    setRejectionFeedback('');
  };

  // Execute review transition
  const handleConfirmAction = async () => {
    const { action, projectId } = confirmModal;
    if (!action || !projectId) return;

    if (action === 'rejected') {
      if (!rejectionFeedback || rejectionFeedback.trim().length < 10) {
        setActionError('Meaningful review feedback is required when requesting revisions (minimum 10 characters).');
        return;
      }
    }

    setActionLoading(true);
    setActionError(null);

    try {
      const payload = action === 'rejected'
        ? { status: 'rejected', reviewFeedback: rejectionFeedback.trim() }
        : { status: action };

      const response = await reviewProject(projectId, payload);

      if (response?.data?.project) {
        const updated = response.data.project;
        // Update local state in projects list
        setProjects((prev) =>
          prev.map((item) => (item.id === projectId ? { ...item, ...updated } : item))
        );

        const actionText =
          action === 'under_review'
            ? 'moved to Active Review'
            : action === 'approved'
            ? 'approved and published'
            : 'returned for revisions';

        setActionSuccessMessage(`Project "${confirmModal.projectTitle}" successfully ${actionText}.`);
        closeActionModal();
        // Refresh queue to reflect filter scoping if needed
        fetchQueue(page, statusFilter, departmentFilter);
      }
    } catch (err) {
      setActionError(err.message || 'Review action failed. Please refresh the queue and retry.');
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="container-page review-dashboard-container">
      {/* Dashboard Header */}
      <div className="review-dashboard-header">
        <div>
          <div className="auth-badge" style={{ marginBottom: '0.75rem' }}>
            <span className="badge-dot" />
            {user.role === 'admin' ? 'Institutional Administrator Console' : 'Faculty Reviewer Portal'}
          </div>
          <h1 className="review-dashboard-title">Project Review Dashboard</h1>
          <p className="review-dashboard-subtitle">
            {user.role === 'admin'
              ? 'Institutional oversight: inspect and evaluate student laboratory projects across all engineering departments.'
              : 'Assigned mentorship queue: evaluate project submissions, inspect architecture, and record review decisions.'}
          </p>
        </div>

        <div className="review-dashboard-header-badge">
          <div className="reviewer-role-badge">
            <span className="reviewer-role-dot" />
            <span>{user.name}</span>
            <span className="reviewer-role-tag">({user.role.toUpperCase()})</span>
          </div>
          <button
            type="button"
            className="btn-secondary"
            style={{ padding: '0.45rem 1rem', fontSize: '0.85rem' }}
            onClick={() => fetchQueue(page, statusFilter, departmentFilter)}
            disabled={loading}
            aria-label="Refresh review queue"
          >
            ↻ Refresh Queue
          </button>
        </div>
      </div>

      {/* Action Notification Banner */}
      {actionSuccessMessage && (
        <div className="review-alert review-alert-success" role="status">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
          <span>{actionSuccessMessage}</span>
          <button
            type="button"
            className="review-alert-close"
            onClick={() => setActionSuccessMessage(null)}
            aria-label="Dismiss alert"
          >
            ×
          </button>
        </div>
      )}

      {/* Queue Error Alert */}
      {queueError && (
        <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{queueError}</span>
            <button
              type="button"
              className="btn-secondary"
              style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
              onClick={() => fetchQueue(page, statusFilter, departmentFilter)}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Filters Bar */}
      <div className="review-filters-bar">
        {/* Status Filter Tabs */}
        <div className="review-status-tabs" role="tablist" aria-label="Filter submissions by review status">
          {[
            { value: '', label: 'Active Queue' },
            { value: 'submitted', label: 'Submitted' },
            { value: 'under_review', label: 'Under Review' },
            { value: 'approved', label: 'Approved' },
            { value: 'rejected', label: 'Rejected' },
            { value: 'all', label: 'All Statuses' },
          ].map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.value}
              className={`review-status-tab ${statusFilter === tab.value ? 'active' : ''}`}
              onClick={() => handleStatusFilterChange(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Department Filter Select */}
        <div className="review-dept-filter-wrap">
          <label htmlFor="dept-select" className="review-dept-label">
            Department:
          </label>
          <select
            id="dept-select"
            className="review-dept-select"
            value={departmentFilter}
            onChange={(e) => handleDepartmentFilterChange(e.target.value)}
          >
            <option value="">All Departments</option>
            {DEPARTMENTS.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Queue Count Summary */}
      <div className="review-queue-meta-bar">
        <span>
          Showing <strong>{projects.length}</strong> of <strong>{pagination.total}</strong> submissions in queue
        </span>
        {user.role === 'faculty' && (
          <span className="review-queue-scope-note">
            Filtered to projects where you are assigned as faculty guide
          </span>
        )}
      </div>

      {/* Loading Skeleton */}
      {loading ? (
        <div className="review-workspace-loading">
          <div className="submission-skeleton" style={{ height: '400px', borderRadius: 'var(--radius-lg)' }} />
        </div>
      ) : projects.length === 0 ? (
        /* Empty Queue State */
        <div className="submissions-empty-card" style={{ margin: '3rem auto' }}>
          <div className="submissions-empty-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="9 11 12 14 22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </div>
          <h2 className="submissions-empty-title">No Submissions Found</h2>
          <p className="submissions-empty-desc">
            {statusFilter || departmentFilter
              ? 'No projects match your active filter criteria. Try selecting "All Statuses" or clearing the department filter.'
              : 'There are currently no pending project submissions requiring review in your queue.'}
          </p>
          {(statusFilter || departmentFilter) && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setStatusFilter('');
                setDepartmentFilter('');
                fetchQueue(1, '', '');
              }}
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : (
        /* Two-Column Review Workspace: Left Queue List + Right Inspection Console */
        <div className="review-workspace-grid">
          {/* Left Column: Review Queue List */}
          <div className="review-queue-column">
            <div className="review-queue-list">
              {projects.map((proj) => {
                const isSelected = proj.id === selectedProjectId;
                const statusInfo = STATUS_CONFIG[proj.status] || {
                  label: proj.status,
                  pillClass: 'status-pill-submitted',
                };
                const formattedDate = proj.createdAt
                  ? new Date(proj.createdAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })
                  : null;

                const submitterName =
                  typeof proj.submittedBy === 'object' && proj.submittedBy !== null
                    ? proj.submittedBy.name
                    : null;

                return (
                  <div
                    key={proj.id}
                    className={`review-queue-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedProjectId(proj.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        setSelectedProjectId(proj.id);
                      }
                    }}
                    aria-label={`Inspect ${proj.title}`}
                  >
                    <div className="review-queue-card-top">
                      <span className="submission-category-badge" style={{ fontSize: '0.7rem' }}>
                        {proj.category}
                      </span>
                      <span className={`status-pill ${statusInfo.pillClass}`} style={{ fontSize: '0.75rem', padding: '0.2rem 0.65rem' }}>
                        <span className="status-pill-dot" />
                        {proj.status === 'under_review' ? 'In Review' : proj.status}
                      </span>
                    </div>

                    <h3 className="review-queue-card-title">{proj.title}</h3>

                    <div className="review-queue-card-meta">
                      <span>{proj.academicYear} • Sem {proj.semester}</span>
                      <span>{proj.laboratory}</span>
                    </div>

                    <div className="review-queue-card-footer">
                      {submitterName && (
                        <div className="review-submitter-tag">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                            <circle cx="12" cy="7" r="4" />
                          </svg>
                          <span>{submitterName}</span>
                        </div>
                      )}
                      {formattedDate && (
                        <span className="review-date-text">{formattedDate}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Controls */}
            {pagination.totalPages > 1 && (
              <div className="pagination-bar" style={{ marginTop: '1.5rem', paddingTop: '1rem' }}>
                <button
                  type="button"
                  className="btn-secondary pagination-btn"
                  disabled={!pagination.hasPrevPage || loading}
                  onClick={() => handlePageChange(pagination.page - 1)}
                  style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
                >
                  ← Prev
                </button>
                <span className="pagination-info" style={{ fontSize: '0.8rem' }}>
                  {pagination.page} / {pagination.totalPages}
                </span>
                <button
                  type="button"
                  className="btn-secondary pagination-btn"
                  disabled={!pagination.hasNextPage || loading}
                  onClick={() => handlePageChange(pagination.page + 1)}
                  style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem' }}
                >
                  Next →
                </button>
              </div>
            )}
          </div>

          {/* Right Column: Detailed Review & Decision Console */}
          <div className="review-detail-column">
            {selectedProject ? (
              <div className="review-detail-card">
                {/* Header & Status Indicator */}
                <div className="review-detail-header">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
                      <span className="submission-category-badge">{selectedProject.category}</span>
                      <span className="review-dept-chip">{selectedProject.department}</span>
                      {selectedProject.qrCodeIdentifier && (
                        <span className="submission-qr-tag">
                          <code>{selectedProject.qrCodeIdentifier}</code>
                        </span>
                      )}
                    </div>
                    <h2 className="review-detail-title">{selectedProject.title}</h2>
                  </div>

                  <div className="review-detail-status-wrap">
                    <span className={`status-pill ${STATUS_CONFIG[selectedProject.status]?.pillClass || 'status-pill-submitted'}`}>
                      <span className="status-pill-dot" />
                      {STATUS_CONFIG[selectedProject.status]?.label || selectedProject.status}
                    </span>
                  </div>
                </div>

                {/* Submitter & Academic Context Box */}
                <div className="review-context-grid">
                  <div className="review-context-item">
                    <span className="review-context-label">Student Submitter:</span>
                    <strong className="review-context-val">
                      {typeof selectedProject.submittedBy === 'object' && selectedProject.submittedBy !== null
                        ? `${selectedProject.submittedBy.name || 'Student'} (${selectedProject.submittedBy.rollNumber || 'N/A'})`
                        : 'Authenticated Student'}
                    </strong>
                    {typeof selectedProject.submittedBy === 'object' && selectedProject.submittedBy?.email && (
                      <span className="review-context-sub">{selectedProject.submittedBy.email}</span>
                    )}
                  </div>

                  <div className="review-context-item">
                    <span className="review-context-label">Academic Term:</span>
                    <strong className="review-context-val">
                      {selectedProject.academicYear} • Semester {selectedProject.semester}
                    </strong>
                    <span className="review-context-sub">Lab: {selectedProject.laboratory}</span>
                  </div>
                </div>

                {/* Summary */}
                <div className="review-section">
                  <h4 className="review-section-heading">Public Executive Summary</h4>
                  <p className="review-section-text">{selectedProject.summary}</p>
                </div>

                {/* Abstract */}
                <div className="review-section">
                  <h4 className="review-section-heading">Technical Abstract</h4>
                  <div className="review-abstract-box">
                    <p className="review-section-text">{selectedProject.abstract}</p>
                  </div>
                </div>

                {/* Team Members */}
                {Array.isArray(selectedProject.teamMembers) && selectedProject.teamMembers.length > 0 && (
                  <div className="review-section">
                    <h4 className="review-section-heading">Student Team Members</h4>
                    <div className="review-team-list">
                      {selectedProject.teamMembers.map((member, idx) => (
                        <div key={idx} className="review-team-item">
                          <div>
                            <strong>{member.name}</strong>
                            <code className="review-roll-tag">{member.rollNumber}</code>
                          </div>
                          {member.contribution && (
                            <div className="review-contribution-text">Contribution: {member.contribution}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Faculty Mentors */}
                {Array.isArray(selectedProject.facultyGuides) && selectedProject.facultyGuides.length > 0 && (
                  <div className="review-section">
                    <h4 className="review-section-heading">Assigned Faculty Guides</h4>
                    <div className="review-guide-chips">
                      {selectedProject.facultyGuides.map((guide, idx) => (
                        <div key={idx} className="review-guide-chip">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
                            <path d="M6 12v5c3 3 9 3 12 0v-5" />
                          </svg>
                          <span>{guide.name}</span>
                          {guide.designation && <span className="review-guide-desig">({guide.designation})</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Technical Links & Media (Safely Validated URLs) */}
                <div className="review-section">
                  <h4 className="review-section-heading">Demonstration & Technical Assets</h4>
                  <div className="review-assets-grid">
                    {/* Demo Video URL */}
                    <div className="review-asset-box">
                      <span className="review-asset-label">Demonstration Video</span>
                      {selectedProject.publicDemoVideoUrl && isValidHttpUrl(selectedProject.publicDemoVideoUrl) ? (
                        <a
                          href={selectedProject.publicDemoVideoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="review-asset-link"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                          Open Video Stream ↗
                        </a>
                      ) : (
                        <span className="review-asset-missing">None provided</span>
                      )}
                    </div>

                    {/* Flowchart Image URL */}
                    <div className="review-asset-box">
                      <span className="review-asset-label">Architecture Diagram</span>
                      {selectedProject.flowchartImageUrl && isValidHttpUrl(selectedProject.flowchartImageUrl) ? (
                        <a
                          href={selectedProject.flowchartImageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="review-asset-link"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                            <circle cx="8.5" cy="8.5" r="1.5" />
                            <polyline points="21 15 16 10 5 21" />
                          </svg>
                          View Diagram ↗
                        </a>
                      ) : (
                        <span className="review-asset-missing">None provided</span>
                      )}
                    </div>

                    {/* Source Code Repository */}
                    <div className="review-asset-box">
                      <span className="review-asset-label">Source Code Repository</span>
                      {selectedProject.sourceCodeRepository?.url && isValidHttpUrl(selectedProject.sourceCodeRepository.url) ? (
                        <div>
                          <a
                            href={selectedProject.sourceCodeRepository.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="review-asset-link"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />
                            </svg>
                            Repository Link ↗
                          </a>
                          <div style={{ fontSize: '0.75rem', marginTop: '0.35rem', color: 'var(--text-muted)' }}>
                            Visibility: {selectedProject.sourceCodeRepository.isPrivate ? 'Private' : 'Public'}
                          </div>
                          {selectedProject.sourceCodeRepository.accessNotes && (
                            <div className="review-access-notes">
                              Access Notes: {selectedProject.sourceCodeRepository.accessNotes}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="review-asset-missing">None provided</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Tags */}
                {Array.isArray(selectedProject.tags) && selectedProject.tags.length > 0 && (
                  <div className="review-section">
                    <h4 className="review-section-heading">Technology Tags</h4>
                    <div className="submission-tags-row">
                      {selectedProject.tags.map((tag, idx) => (
                        <span key={idx} className="tag-pill" style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem' }}>
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Review History / Recorded Feedback */}
                {selectedProject.status === 'rejected' && selectedProject.reviewFeedback && (
                  <div className="submission-feedback-callout" style={{ marginTop: '1.5rem' }}>
                    <div className="submission-feedback-header">
                      <strong>Recorded Revision Feedback:</strong>
                    </div>
                    <p className="submission-feedback-content">{selectedProject.reviewFeedback}</p>
                    {selectedProject.reviewedBy && (
                      <div className="submission-feedback-tip">
                        Issued by{' '}
                        {typeof selectedProject.reviewedBy === 'object'
                          ? selectedProject.reviewedBy.name || 'Faculty Evaluator'
                          : 'Faculty Evaluator'}{' '}
                        {selectedProject.reviewedAt
                          ? `on ${new Date(selectedProject.reviewedAt).toLocaleDateString()}`
                          : ''}
                      </div>
                    )}
                  </div>
                )}

                {/* Confidential Technical Assets & Private Documents Viewer */}
                <PrivateDocumentsSection
                  key={selectedProject.id}
                  projectId={selectedProject.id}
                  allowAccessRequest={false}
                />

                {/* Action Decision Console */}
                <div className="review-action-console">
                  <h3 className="review-console-heading">Formal Review Decision</h3>

                  {/* If submitted: transition to under_review */}
                  {selectedProject.status === 'submitted' && (
                    <div className="review-action-panel">
                      <p className="review-action-desc">
                        This project is in queue. Marking it as <strong>Under Active Review</strong> communicates to the student that an evaluator is reviewing their submission.
                      </p>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => openActionModal('under_review', selectedProject)}
                        disabled={actionLoading}
                      >
                        Start Review (Move to Under Review)
                      </button>
                    </div>
                  )}

                  {/* If under_review: approve or reject with feedback */}
                  {selectedProject.status === 'under_review' && (
                    <div className="review-action-panel">
                      <p className="review-action-desc">
                        Complete your evaluation. You may approve the project for public repository publishing or request revisions with constructive feedback.
                      </p>
                      <div className="review-action-buttons">
                        <button
                          type="button"
                          className="btn-primary review-btn-approve"
                          onClick={() => openActionModal('approved', selectedProject)}
                          disabled={actionLoading}
                        >
                          ✓ Approve & Publish Project
                        </button>
                        <button
                          type="button"
                          className="btn-secondary review-btn-reject"
                          onClick={() => openActionModal('rejected', selectedProject)}
                          disabled={actionLoading}
                        >
                          ✕ Request Revisions (Reject)
                        </button>
                      </div>
                    </div>
                  )}

                  {/* If approved: Finalized */}
                  {selectedProject.status === 'approved' && (
                    <div className="review-finalized-box approved">
                      <div className="review-finalized-text">
                        <strong>Decision Finalized:</strong> This project has been approved and published to the central academic repository.
                      </div>
                      <Link
                        to={`/projects/${selectedProject.slug}`}
                        className="btn-primary"
                        style={{ padding: '0.45rem 1rem', fontSize: '0.85rem' }}
                      >
                        View in Public Repository →
                      </Link>
                    </div>
                  )}

                  {/* If rejected: Finalized */}
                  {selectedProject.status === 'rejected' && (
                    <div className="review-finalized-box rejected">
                      <div className="review-finalized-text">
                        <strong>Decision Finalized:</strong> Revisions requested. The student has been notified and must address the feedback before resubmission.
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="review-detail-card review-detail-empty">
                <p>Select a project from the left queue to view detailed documentation and execute review actions.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Action Confirmation Modal */}
      {confirmModal.isOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div className="review-modal-card">
            <h3 id="modal-title" className="review-modal-title">
              {confirmModal.action === 'under_review' && 'Start Active Review'}
              {confirmModal.action === 'approved' && 'Confirm Project Approval'}
              {confirmModal.action === 'rejected' && 'Request Revisions with Feedback'}
            </h3>

            <p className="review-modal-project-title">
              Project: <strong>{confirmModal.projectTitle}</strong>
            </p>

            {/* Error inside modal */}
            {actionError && (
              <div className="auth-alert auth-alert-error" style={{ marginBottom: '1rem', fontSize: '0.875rem' }} role="alert">
                {actionError}
              </div>
            )}

            {/* Modal Body for under_review */}
            {confirmModal.action === 'under_review' && (
              <p className="review-modal-desc">
                Are you ready to begin evaluating this project? Its status will transition to <strong>Under Active Review</strong>.
              </p>
            )}

            {/* Modal Body for approved */}
            {confirmModal.action === 'approved' && (
              <p className="review-modal-desc">
                By approving this project, you certify that its documentation, academic metadata, and student attributions meet departmental laboratory standards. It will be <strong>immediately published</strong> to the public academic repository.
              </p>
            )}

            {/* Modal Body for rejected */}
            {confirmModal.action === 'rejected' && (
              <div className="review-rejection-form">
                <label htmlFor="rejection-feedback-input" className="review-feedback-label">
                  Constructive Review Feedback (Mandatory, min 10 characters):
                </label>
                <textarea
                  id="rejection-feedback-input"
                  className="review-feedback-textarea"
                  rows={4}
                  placeholder="Explain why revisions are required and describe what changes the student must make..."
                  value={rejectionFeedback}
                  onChange={(e) => setRejectionFeedback(e.target.value)}
                  disabled={actionLoading}
                />
                <div className="review-char-count">
                  {rejectionFeedback.trim().length} / 10 minimum characters
                </div>
              </div>
            )}

            {/* Modal Actions */}
            <div className="review-modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={closeActionModal}
                disabled={actionLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`btn-primary ${
                  confirmModal.action === 'rejected'
                    ? 'review-btn-reject-confirm'
                    : confirmModal.action === 'approved'
                    ? 'review-btn-approve'
                    : ''
                }`}
                onClick={handleConfirmAction}
                disabled={
                  actionLoading ||
                  (confirmModal.action === 'rejected' && rejectionFeedback.trim().length < 10)
                }
              >
                {actionLoading ? (
                  <span className="submit-spinner" />
                ) : confirmModal.action === 'under_review' ? (
                  'Confirm: Start Review'
                ) : confirmModal.action === 'approved' ? (
                  'Confirm: Approve & Publish'
                ) : (
                  'Confirm: Request Revisions'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

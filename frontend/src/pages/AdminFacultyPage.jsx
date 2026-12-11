import { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import {
  getAdminFacultyList,
  createAdminFaculty,
  updateAdminFaculty,
  fetchCsrfToken,
} from '../services/api';

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const FACULTY_ID_REGEX = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

const INITIAL_CREATE_FORM = {
  name: '',
  email: '',
  facultyId: '',
  department: 'Electronics & Communication Engineering',
  designation: 'Associate Professor',
  password: '',
};

function validatePasswordComplexity(password) {
  if (!password || typeof password !== 'string') {
    return 'Initial password is required.';
  }
  if (password.length < 8 || password.length > 128) {
    return 'Password must be between 8 and 128 characters.';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one uppercase letter, one lowercase letter, and one number.';
  }
  return null;
}

function useAccessibleModal({
  isOpen,
  isBusy,
  onClose,
  modalRef,
  initialFocusRef,
  triggerRef,
  fallbackFocusRef,
}) {
  const onCloseRef = useRef(onClose);
  const isBusyRef = useRef(isBusy);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
    isBusyRef.current = isBusy;
  });

  useEffect(() => {
    if (!isOpen) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const triggerEl = triggerRef?.current;
        if (triggerEl && typeof triggerEl.focus === 'function' && document.contains(triggerEl)) {
          triggerEl.focus();
        } else if (
          fallbackFocusRef?.current &&
          typeof fallbackFocusRef.current.focus === 'function' &&
          document.contains(fallbackFocusRef.current)
        ) {
          fallbackFocusRef.current.focus();
        }
      }
      return undefined;
    }

    wasOpenRef.current = true;

    const rafId = window.requestAnimationFrame(() => {
      const target =
        initialFocusRef?.current && document.contains(initialFocusRef.current)
          ? initialFocusRef.current
          : modalRef.current;
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
    });

    const handleKeyDown = (e) => {
      const container = modalRef.current;
      if (!container) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (!isBusyRef.current) {
          onCloseRef.current?.();
        }
        return;
      }

      if (e.key === 'Tab') {
        const focusableSelector =
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const focusables = Array.from(container.querySelectorAll(focusableSelector)).filter(
          (el) => el.getAttribute('aria-hidden') !== 'true'
        );

        if (focusables.length === 0) {
          e.preventDefault();
          container.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (!container.contains(active)) {
          e.preventDefault();
          first.focus();
          return;
        }

        if (e.shiftKey) {
          if (active === first || active === container) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, modalRef, initialFocusRef, triggerRef, fallbackFocusRef]);
}

export default function AdminFacultyPage() {
  const { user, isAuthenticated, loading: authLoading, refreshUser } = useAuth();
  const { navigate } = useRouter();

  const [facultyList, setFacultyList] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false,
  });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  // Filters & Pagination
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'active' | 'inactive'
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);

  // Feedback Banners
  const [actionSuccess, setActionSuccess] = useState('');
  const [actionError, setActionError] = useState('');

  // Create Faculty Modal State (password kept strictly in volatile component state)
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState(INITIAL_CREATE_FORM);
  const [createFieldErrors, setCreateFieldErrors] = useState({});
  const [createApiError, setCreateApiError] = useState('');
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [showCreatePassword, setShowCreatePassword] = useState(false);

  // Edit Faculty Modal State
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({
    name: '',
    facultyId: '',
    department: '',
    designation: '',
  });
  const [editFieldErrors, setEditFieldErrors] = useState({});
  const [editApiError, setEditApiError] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Deactivation Confirmation Modal & Per-ID Concurrent Reactivation State
  const [deactivateTarget, setDeactivateTarget] = useState(null);
  const [deactivateError, setDeactivateError] = useState('');
  const [deactivateSubmitting, setDeactivateSubmitting] = useState(false);
  const [reactivatingIds, setReactivatingIds] = useState({});

  // Lifecycle, Synchronous Concurrency, Stale-Response, and Accessibility Refs
  const isMountedRef = useRef(true);
  const createSubmittingRef = useRef(false);
  const editSubmittingRef = useRef(false);
  const deactivateSubmittingRef = useRef(false);
  const inFlightReactivateRef = useRef(new Set());
  const createRequestSeqRef = useRef(0);
  const editRequestSeqRef = useRef(0);
  const deactivateRequestSeqRef = useRef(0);
  const reactivateSeqMapRef = useRef(new Map());

  const provisionBtnRef = useRef(null);
  const lastModalTriggerRef = useRef(null);
  const createModalRef = useRef(null);
  const createNameInputRef = useRef(null);
  const editModalRef = useRef(null);
  const editNameInputRef = useRef(null);
  const deactivateModalRef = useRef(null);
  const deactivateCancelBtnRef = useRef(null);

  const isAdmin = Boolean(isAuthenticated && user && user.role === 'admin');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  /**
   * Synchronizes expired sessions (401) via AuthProvider.refreshUser(), while preserving
   * authorization errors and refreshing tokens on CSRF-specific 403 responses.
   */
  const resolveApiFailure = useCallback(
    async (err, fallbackMessage) => {
      if (err?.status === 401) {
        try {
          await refreshUser();
        } catch {
          // AuthProvider clears user on 401; route guard redirects to /login
        }
        return err?.message || 'Your administrator session has expired. Please sign in again.';
      }

      if (err?.status === 403 && typeof err?.message === 'string' && err.message.toLowerCase().includes('csrf')) {
        await fetchCsrfToken().catch(() => {});
        return 'Your security verification token expired or was invalid. A fresh token has been retrieved—please retry.';
      }

      return err?.message || fallbackMessage;
    },
    [refreshUser]
  );

  // Strict Route Guard: redirect guests to /login and non-admin users to /profile
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated || !user) {
      navigate('/login', { replace: true });
    } else if (user.role !== 'admin') {
      navigate('/profile', { replace: true });
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Fetch paginated Faculty directory strictly when verified as Admin
  useEffect(() => {
    if (!isAdmin) return undefined;

    let cancelled = false;
    let keepLoadingForClamp = false;
    const controller = new AbortController();

    async function loadDirectory() {
      setListLoading(true);
      setListError('');
      try {
        const response = await getAdminFacultyList({
          page,
          limit: 10,
          status: statusFilter,
          search: appliedSearch,
          signal: controller.signal,
        });

        if (cancelled || !isMountedRef.current) return;

        const records = Array.isArray(response?.data?.faculty) ? response.data.faculty : [];
        const rawPagination = response?.data?.pagination;
        const rawTotalPages = Number(rawPagination?.totalPages);
        const parsedTotalPages =
          Number.isInteger(rawTotalPages) && rawTotalPages >= 0 ? Math.max(1, rawTotalPages) : null;

        // Clamp out-of-range page > 1 when server reports fewer pages (avoids empty page trap)
        if (records.length === 0 && page > 1 && parsedTotalPages !== null && parsedTotalPages < page) {
          keepLoadingForClamp = true;
          setPage(parsedTotalPages);
          return;
        }

        setFacultyList(records);
        if (rawPagination && typeof rawPagination === 'object') {
          const rawPage = Number(rawPagination.page);
          const rawLimit = Number(rawPagination.limit);
          const rawTotal = Number(rawPagination.total);
          const normalizedTotalPages = parsedTotalPages || 1;
          const normalizedPage =
            Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(rawPage, normalizedTotalPages) : page;

          setPagination({
            page: normalizedPage,
            limit: Number.isInteger(rawLimit) && rawLimit >= 1 ? rawLimit : 10,
            total: Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : records.length,
            totalPages: normalizedTotalPages,
            hasNextPage: Boolean(rawPagination.hasNextPage) && normalizedPage < normalizedTotalPages,
            hasPrevPage: Boolean(rawPagination.hasPrevPage) && normalizedPage > 1,
          });
        } else {
          setPagination({
            page: 1,
            limit: 10,
            total: records.length,
            totalPages: 1,
            hasNextPage: false,
            hasPrevPage: false,
          });
        }
      } catch (err) {
        if (err?.name === 'AbortError' || cancelled || !isMountedRef.current) return;
        const resolvedMessage = await resolveApiFailure(
          err,
          'Unable to load faculty directory. Please retry.'
        );
        if (cancelled || !isMountedRef.current) return;
        setListError(resolvedMessage);
      } finally {
        if (!cancelled && !keepLoadingForClamp && isMountedRef.current) {
          setListLoading(false);
        }
      }
    }

    loadDirectory();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isAdmin, page, statusFilter, appliedSearch, reloadTick, resolveApiFailure]);

  const closeCreateModal = () => {
    if (createSubmitting || createSubmittingRef.current) return;
    setCreateOpen(false);
    setCreateForm(INITIAL_CREATE_FORM);
    setCreateFieldErrors({});
    setCreateApiError('');
    setShowCreatePassword(false);
  };

  const closeEditModal = () => {
    if (editSubmitting || editSubmittingRef.current) return;
    setEditTarget(null);
    setEditFieldErrors({});
    setEditApiError('');
  };

  const closeDeactivateModal = () => {
    if (deactivateSubmitting || deactivateSubmittingRef.current) return;
    setDeactivateTarget(null);
    setDeactivateError('');
  };

  useAccessibleModal({
    isOpen: createOpen,
    isBusy: createSubmitting,
    onClose: closeCreateModal,
    modalRef: createModalRef,
    initialFocusRef: createNameInputRef,
    triggerRef: lastModalTriggerRef,
    fallbackFocusRef: provisionBtnRef,
  });

  useAccessibleModal({
    isOpen: Boolean(editTarget),
    isBusy: editSubmitting,
    onClose: closeEditModal,
    modalRef: editModalRef,
    initialFocusRef: editNameInputRef,
    triggerRef: lastModalTriggerRef,
    fallbackFocusRef: provisionBtnRef,
  });

  useAccessibleModal({
    isOpen: Boolean(deactivateTarget),
    isBusy: deactivateSubmitting,
    onClose: closeDeactivateModal,
    modalRef: deactivateModalRef,
    initialFocusRef: deactivateCancelBtnRef,
    triggerRef: lastModalTriggerRef,
    fallbackFocusRef: provisionBtnRef,
  });

  // Prevent rendering any Admin controls to unauthenticated or non-admin users
  if (authLoading || !isAdmin) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '5rem 1rem' }}>
        <div className="loading-spinner-small" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
        <p style={{ color: 'var(--text-muted)' }}>Verifying administrator authorization...</p>
      </div>
    );
  }

  // --- Filter & Search Handlers ---
  const handleStatusTab = (nextStatus) => {
    if (nextStatus === statusFilter) return;
    setStatusFilter(nextStatus);
    setPage(1);
    setActionError('');
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const cleaned = searchInput.trim().slice(0, 100);
    setAppliedSearch(cleaned);
    setPage(1);
    setActionError('');
  };

  const handleClearFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setStatusFilter('all');
    setPage(1);
    setActionError('');
  };

  const handlePageChange = (nextPage) => {
    if (listLoading || nextPage < 1 || nextPage > (pagination.totalPages || 1)) return;
    setPage(nextPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRetryList = () => {
    setReloadTick((prev) => prev + 1);
  };

  // --- Create Faculty Modal Handlers ---
  const openCreateModal = () => {
    lastModalTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCreateForm(INITIAL_CREATE_FORM);
    setCreateFieldErrors({});
    setCreateApiError('');
    setShowCreatePassword(false);
    setCreateOpen(true);
  };

  const handleCreateFieldChange = (field, value) => {
    setCreateForm((prev) => ({ ...prev, [field]: value }));
    if (createFieldErrors[field]) {
      setCreateFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (createApiError) setCreateApiError('');
  };

  const validateCreateForm = () => {
    const errs = {};
    const cleanName = createForm.name.trim();
    const cleanEmail = createForm.email.trim().toLowerCase();
    const cleanFacultyId = createForm.facultyId.trim().toUpperCase();
    const cleanDept = createForm.department.trim();
    const cleanDesig = createForm.designation.trim();

    if (cleanName.length < 2 || cleanName.length > 100) {
      errs.name = 'Full name must be between 2 and 100 characters.';
    }
    if (!EMAIL_REGEX.test(cleanEmail)) {
      errs.email = 'Please enter a valid institutional email address.';
    }
    if (!FACULTY_ID_REGEX.test(cleanFacultyId)) {
      errs.facultyId = 'Faculty ID must be 3–40 characters (letters, numbers, hyphens, or underscores).';
    }
    if (cleanDept.length < 2 || cleanDept.length > 120) {
      errs.department = 'Department must be between 2 and 120 characters.';
    }
    if (cleanDesig.length < 2 || cleanDesig.length > 100) {
      errs.designation = 'Academic designation must be between 2 and 100 characters.';
    }
    const pwdError = validatePasswordComplexity(createForm.password);
    if (pwdError) {
      errs.password = pwdError;
    }
    return errs;
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (createSubmitting || createSubmittingRef.current) return;

    setCreateApiError('');
    setActionSuccess('');
    setActionError('');

    const errs = validateCreateForm();
    if (Object.keys(errs).length > 0) {
      setCreateFieldErrors(errs);
      return;
    }

    const requestSeq = ++createRequestSeqRef.current;
    createSubmittingRef.current = true;
    setCreateSubmitting(true);
    try {
      const payload = {
        name: createForm.name.trim(),
        email: createForm.email.trim().toLowerCase(),
        facultyId: createForm.facultyId.trim().toUpperCase(),
        department: createForm.department.trim(),
        designation: createForm.designation.trim(),
        password: createForm.password,
      };
      const response = await createAdminFaculty(payload);

      if (!isMountedRef.current || requestSeq !== createRequestSeqRef.current) return;

      setCreateForm(INITIAL_CREATE_FORM);
      setShowCreatePassword(false);
      setCreateOpen(false);
      setActionSuccess(response?.message || 'Faculty account provisioned successfully.');
      setPage(1);
      setReloadTick((prev) => prev + 1);
    } catch (err) {
      if (!isMountedRef.current || requestSeq !== createRequestSeqRef.current) return;
      const resolvedMessage = await resolveApiFailure(err, 'Failed to provision faculty account.');
      if (!isMountedRef.current || requestSeq !== createRequestSeqRef.current) return;
      setCreateApiError(resolvedMessage);
    } finally {
      if (requestSeq === createRequestSeqRef.current) {
        createSubmittingRef.current = false;
        if (isMountedRef.current) {
          setCreateSubmitting(false);
        }
      }
    }
  };

  // --- Edit Faculty Modal Handlers ---
  const openEditModal = (member) => {
    lastModalTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditTarget(member);
    setEditForm({
      name: member.name || '',
      facultyId: member.facultyId || '',
      department: member.department || 'Electronics & Communication Engineering',
      designation: member.designation || '',
    });
    setEditFieldErrors({});
    setEditApiError('');
  };

  const handleEditFieldChange = (field, value) => {
    setEditForm((prev) => ({ ...prev, [field]: value }));
    if (editFieldErrors[field]) {
      setEditFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (editApiError) setEditApiError('');
  };

  const validateEditForm = () => {
    const errs = {};
    const cleanName = editForm.name.trim();
    const cleanFacultyId = editForm.facultyId.trim().toUpperCase();
    const cleanDept = editForm.department.trim();
    const cleanDesig = editForm.designation.trim();

    if (cleanName.length < 2 || cleanName.length > 100) {
      errs.name = 'Full name must be between 2 and 100 characters.';
    }
    if (!FACULTY_ID_REGEX.test(cleanFacultyId)) {
      errs.facultyId = 'Faculty ID must be 3–40 characters (letters, numbers, hyphens, or underscores).';
    }
    if (cleanDept.length < 2 || cleanDept.length > 120) {
      errs.department = 'Department must be between 2 and 120 characters.';
    }
    if (cleanDesig.length < 2 || cleanDesig.length > 100) {
      errs.designation = 'Academic designation must be between 2 and 100 characters.';
    }
    return errs;
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editTarget || editSubmitting || editSubmittingRef.current) return;

    setEditApiError('');
    setActionSuccess('');
    setActionError('');

    const errs = validateEditForm();
    if (Object.keys(errs).length > 0) {
      setEditFieldErrors(errs);
      return;
    }

    const targetId = editTarget.id;
    const requestSeq = ++editRequestSeqRef.current;
    editSubmittingRef.current = true;
    setEditSubmitting(true);
    try {
      const response = await updateAdminFaculty(targetId, {
        name: editForm.name.trim(),
        facultyId: editForm.facultyId.trim().toUpperCase(),
        department: editForm.department.trim(),
        designation: editForm.designation.trim(),
      });

      if (!isMountedRef.current || requestSeq !== editRequestSeqRef.current) return;

      setEditTarget(null);
      setActionSuccess(response?.message || 'Faculty account updated successfully.');
      setReloadTick((prev) => prev + 1);
    } catch (err) {
      if (!isMountedRef.current || requestSeq !== editRequestSeqRef.current) return;
      const resolvedMessage = await resolveApiFailure(err, 'Failed to update faculty details.');
      if (!isMountedRef.current || requestSeq !== editRequestSeqRef.current) return;
      setEditApiError(resolvedMessage);
    } finally {
      if (requestSeq === editRequestSeqRef.current) {
        editSubmittingRef.current = false;
        if (isMountedRef.current) {
          setEditSubmitting(false);
        }
      }
    }
  };

  // --- Deactivate / Reactivate Handlers ---
  const openDeactivateModal = (member) => {
    lastModalTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDeactivateTarget(member);
    setDeactivateError('');
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget || deactivateSubmitting || deactivateSubmittingRef.current) return;

    setDeactivateError('');
    setActionSuccess('');
    setActionError('');

    const targetId = deactivateTarget.id;
    const targetName = deactivateTarget.name;
    const requestSeq = ++deactivateRequestSeqRef.current;
    deactivateSubmittingRef.current = true;
    setDeactivateSubmitting(true);
    try {
      await updateAdminFaculty(targetId, { isActive: false });
      if (!isMountedRef.current || requestSeq !== deactivateRequestSeqRef.current) return;

      setDeactivateTarget(null);
      setActionSuccess(`Faculty account "${targetName}" has been deactivated.`);
      setReloadTick((prev) => prev + 1);
    } catch (err) {
      if (!isMountedRef.current || requestSeq !== deactivateRequestSeqRef.current) return;
      const resolvedMessage = await resolveApiFailure(err, 'Failed to deactivate faculty account.');
      if (!isMountedRef.current || requestSeq !== deactivateRequestSeqRef.current) return;
      setDeactivateError(resolvedMessage);
    } finally {
      if (requestSeq === deactivateRequestSeqRef.current) {
        deactivateSubmittingRef.current = false;
        if (isMountedRef.current) {
          setDeactivateSubmitting(false);
        }
      }
    }
  };

  const handleReactivate = async (member) => {
    const memberId = member?.id;
    if (!memberId || inFlightReactivateRef.current.has(memberId)) return;

    const requestSeq = (reactivateSeqMapRef.current.get(memberId) || 0) + 1;
    reactivateSeqMapRef.current.set(memberId, requestSeq);
    inFlightReactivateRef.current.add(memberId);

    setActionSuccess('');
    setActionError('');
    setReactivatingIds((prev) => ({ ...prev, [memberId]: true }));

    try {
      await updateAdminFaculty(memberId, { isActive: true });
      if (!isMountedRef.current || reactivateSeqMapRef.current.get(memberId) !== requestSeq) return;

      setActionSuccess(`Faculty account "${member.name}" has been reactivated.`);
      setReloadTick((prev) => prev + 1);
    } catch (err) {
      if (!isMountedRef.current || reactivateSeqMapRef.current.get(memberId) !== requestSeq) return;
      const resolvedMessage = await resolveApiFailure(err, 'Failed to reactivate faculty account.');
      if (!isMountedRef.current || reactivateSeqMapRef.current.get(memberId) !== requestSeq) return;
      setActionError(resolvedMessage);
    } finally {
      if (reactivateSeqMapRef.current.get(memberId) === requestSeq) {
        inFlightReactivateRef.current.delete(memberId);
        if (isMountedRef.current) {
          setReactivatingIds((prev) => {
            if (!prev[memberId]) return prev;
            const next = { ...prev };
            delete next[memberId];
            return next;
          });
        }
      }
    }
  };

  const hasActiveFilters = statusFilter !== 'all' || Boolean(appliedSearch);

  return (
    <div className="container-page review-dashboard-container">
      {/* Page Header */}
      <div className="review-dashboard-header">
        <div className="review-dashboard-title-group">
          <div className="auth-badge" style={{ marginBottom: '0.85rem' }}>
            <span className="badge-dot" style={{ backgroundColor: 'var(--accent-red)' }} />
            <span>Administrator Identity Governance</span>
          </div>
          <h1 className="review-dashboard-title">Faculty Account Management</h1>
          <p className="review-dashboard-subtitle">
            Provision verified institutional faculty accounts, update academic credentials, and manage guide eligibility.
          </p>
        </div>

        <div className="review-dashboard-header-actions admin-faculty-header-actions">
          <Link to="/review-dashboard" className="btn-secondary" style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
            Review Queue
          </Link>
          <button
            ref={provisionBtnRef}
            type="button"
            className="btn-primary"
            onClick={openCreateModal}
          >
            + Provision Faculty
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {actionSuccess && (
        <div className="review-alert review-alert-success" role="status">
          <span>✓</span>
          <span>{actionSuccess}</span>
          <button
            type="button"
            onClick={() => setActionSuccess('')}
            className="review-alert-close"
            aria-label="Dismiss success message"
          >
            ×
          </button>
        </div>
      )}

      {actionError && (
        <div className="auth-alert auth-alert-error faculty-directory-alert" role="alert">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="review-alert-close"
            aria-label="Dismiss error message"
          >
            ×
          </button>
        </div>
      )}

      {listError && (
        <div className="auth-alert auth-alert-error faculty-directory-alert" role="alert">
          <span>{listError}</span>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleRetryList}
            style={{ padding: '0.35rem 0.9rem', fontSize: '0.825rem' }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Search & Status Filter Controls */}
      <div className="review-filters-bar admin-faculty-toolbar">
        <div className="review-status-tabs" role="tablist" aria-label="Filter faculty accounts by status">
          {[
            { key: 'all', label: 'All Accounts' },
            { key: 'active', label: 'Active' },
            { key: 'inactive', label: 'Inactive' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.key}
              className={`review-status-tab ${statusFilter === tab.key ? 'active' : ''}`}
              onClick={() => handleStatusTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form className="admin-faculty-search-form" onSubmit={handleSearchSubmit}>
          <input
            id="admin-faculty-search"
            type="search"
            className="form-input admin-faculty-search-input"
            placeholder="Search name, email, Faculty ID, department..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            maxLength={100}
            aria-label="Search faculty accounts"
          />
          <button type="submit" className="btn-secondary" style={{ padding: '0.55rem 1rem', fontSize: '0.85rem' }}>
            Search
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              className="btn-secondary"
              style={{ padding: '0.55rem 0.9rem', fontSize: '0.85rem' }}
              onClick={handleClearFilters}
            >
              Reset
            </button>
          )}
        </form>
      </div>

      {/* Loading State */}
      {listLoading && (
        <div className="admin-faculty-loading-card" role="status" aria-live="polite">
          <span className="submit-spinner faculty-directory-spinner" aria-hidden="true" />
          <span>Loading institutional faculty directory...</span>
        </div>
      )}

      {/* Empty State */}
      {!listLoading && !listError && facultyList.length === 0 && (
        <div className="admin-faculty-empty-card">
          <h2 className="admin-faculty-empty-title">
            {hasActiveFilters ? 'No Matching Faculty Accounts' : 'No Faculty Accounts Provisioned'}
          </h2>
          <p className="admin-faculty-empty-desc">
            {hasActiveFilters
              ? 'No faculty records matched your current search or activation status filter.'
              : 'Provision the first verified faculty member to enable project guide assignments and reviews.'}
          </p>
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap', marginTop: '1.25rem' }}>
            {hasActiveFilters && (
              <button type="button" className="btn-secondary" onClick={handleClearFilters}>
                Reset Filters
              </button>
            )}
            <button type="button" className="btn-primary" onClick={openCreateModal}>
              + Provision Faculty
            </button>
          </div>
        </div>
      )}

      {/* Faculty Directory Cards */}
      {!listLoading && !listError && facultyList.length > 0 && (
        <div className="admin-faculty-list">
          {facultyList.map((member) => {
            const isReactivatingThis = Boolean(reactivatingIds[member.id]);
            return (
              <div key={member.id} className="admin-faculty-card">
                <div className="admin-faculty-card-header">
                  <div className="admin-faculty-card-title-block">
                    <h3 className="admin-faculty-card-title">{member.name}</h3>
                    <div className="admin-faculty-meta-pills">
                      <span className="review-dept-chip" style={{ fontFamily: 'var(--font-mono)' }}>
                        {member.facultyId || 'No Faculty ID'}
                      </span>
                      <span className="review-dept-chip">{member.designation || 'Faculty'}</span>
                      <span className="review-dept-chip">{member.department}</span>
                    </div>
                  </div>

                  <span
                    className={`status-pill ${
                      member.isActive ? 'status-pill-approved' : 'status-pill-revoked'
                    }`}
                  >
                    <span className="status-pill-dot" />
                    {member.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>

                <div className="admin-faculty-meta-line">
                  <span>
                    <strong>Email:</strong> {member.email}
                  </span>
                  <span>
                    <strong>Provisioned:</strong>{' '}
                    {member.createdAt
                      ? new Date(member.createdAt).toLocaleDateString('en-US', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })
                      : 'Recent'}
                  </span>
                </div>

                <div className="admin-faculty-card-footer">
                  <div className="admin-faculty-status-note">
                    {member.isActive
                      ? 'Eligible for student guide assignment & review access'
                      : 'Hidden from student directory; sign-in & assignments blocked'}
                  </div>

                  <div className="admin-faculty-card-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '0.45rem 0.95rem', fontSize: '0.825rem' }}
                      onClick={() => openEditModal(member)}
                      disabled={isReactivatingThis}
                    >
                      Edit Details
                    </button>

                    {member.isActive ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{
                          padding: '0.45rem 0.95rem',
                          fontSize: '0.825rem',
                          color: 'var(--accent-red)',
                          borderColor: 'var(--accent-red-border)',
                        }}
                        onClick={() => openDeactivateModal(member)}
                      >
                        Deactivate
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-primary"
                        style={{ padding: '0.45rem 0.95rem', fontSize: '0.825rem' }}
                        onClick={() => handleReactivate(member)}
                        disabled={isReactivatingThis}
                      >
                        {isReactivatingThis ? 'Reactivating...' : 'Reactivate'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {!listLoading && !listError && pagination.totalPages > 1 && (
        <div className="pagination-bar" aria-label="Faculty directory pagination">
          <button
            type="button"
            className="btn-secondary pagination-btn"
            disabled={!pagination.hasPrevPage}
            onClick={() => handlePageChange(pagination.page - 1)}
          >
            ← Previous
          </button>
          <span className="pagination-info">
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} faculty)
          </span>
          <button
            type="button"
            className="btn-secondary pagination-btn"
            disabled={!pagination.hasNextPage}
            onClick={() => handlePageChange(pagination.page + 1)}
          >
            Next →
          </button>
        </div>
      )}

      {/* CREATE FACULTY MODAL */}
      {createOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="create-faculty-title">
          <div ref={createModalRef} className="modal-card admin-faculty-modal-card" tabIndex={-1}>
            <div className="modal-header">
              <h2 id="create-faculty-title" className="modal-title">Provision Faculty Account</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={closeCreateModal}
                disabled={createSubmitting}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="modal-form" noValidate>
              {createApiError && (
                <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '1rem' }}>
                  <span>{createApiError}</span>
                </div>
              )}

              <div className="form-group" style={{ marginBottom: '0.95rem' }}>
                <label className="form-label" htmlFor="create-faculty-name">Full Name *</label>
                <input
                  ref={createNameInputRef}
                  id="create-faculty-name"
                  type="text"
                  className={`form-input ${createFieldErrors.name ? 'form-input-error' : ''}`}
                  placeholder="Dr. Ananya Sharma"
                  value={createForm.name}
                  onChange={(e) => handleCreateFieldChange('name', e.target.value)}
                  maxLength={100}
                  disabled={createSubmitting}
                  required
                />
                {createFieldErrors.name && <div className="form-field-error">{createFieldErrors.name}</div>}
              </div>

              <div className="submit-grid-2" style={{ marginBottom: '0.95rem' }}>
                <div className="form-group">
                  <label className="form-label" htmlFor="create-faculty-email">Institutional Email *</label>
                  <input
                    id="create-faculty-email"
                    type="email"
                    className={`form-input ${createFieldErrors.email ? 'form-input-error' : ''}`}
                    placeholder="sharma.ece@eclab.edu"
                    value={createForm.email}
                    onChange={(e) => handleCreateFieldChange('email', e.target.value)}
                    autoComplete="off"
                    disabled={createSubmitting}
                    required
                  />
                  {createFieldErrors.email && <div className="form-field-error">{createFieldErrors.email}</div>}
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="create-faculty-id">Faculty ID *</label>
                  <input
                    id="create-faculty-id"
                    type="text"
                    className={`form-input ${createFieldErrors.facultyId ? 'form-input-error' : ''}`}
                    placeholder="FAC-EC-101"
                    value={createForm.facultyId}
                    onChange={(e) => handleCreateFieldChange('facultyId', e.target.value)}
                    maxLength={40}
                    disabled={createSubmitting}
                    required
                  />
                  {createFieldErrors.facultyId && <div className="form-field-error">{createFieldErrors.facultyId}</div>}
                </div>
              </div>

              <div className="submit-grid-2" style={{ marginBottom: '0.95rem' }}>
                <div className="form-group">
                  <label className="form-label" htmlFor="create-faculty-dept">Department *</label>
                  <input
                    id="create-faculty-dept"
                    type="text"
                    className={`form-input ${createFieldErrors.department ? 'form-input-error' : ''}`}
                    value={createForm.department}
                    onChange={(e) => handleCreateFieldChange('department', e.target.value)}
                    maxLength={120}
                    disabled={createSubmitting}
                    required
                  />
                  {createFieldErrors.department && <div className="form-field-error">{createFieldErrors.department}</div>}
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="create-faculty-designation">Academic Designation *</label>
                  <input
                    id="create-faculty-designation"
                    type="text"
                    className={`form-input ${createFieldErrors.designation ? 'form-input-error' : ''}`}
                    placeholder="Associate Professor"
                    value={createForm.designation}
                    onChange={(e) => handleCreateFieldChange('designation', e.target.value)}
                    maxLength={100}
                    disabled={createSubmitting}
                    required
                  />
                  {createFieldErrors.designation && <div className="form-field-error">{createFieldErrors.designation}</div>}
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '1rem' }}>
                <label className="form-label" htmlFor="create-faculty-password">Initial Password *</label>
                <div className="form-input-wrapper">
                  <input
                    id="create-faculty-password"
                    type={showCreatePassword ? 'text' : 'password'}
                    className={`form-input has-toggle ${createFieldErrors.password ? 'form-input-error' : ''}`}
                    placeholder="Minimum 8 chars (upper, lower, number)"
                    value={createForm.password}
                    onChange={(e) => handleCreateFieldChange('password', e.target.value)}
                    autoComplete="new-password"
                    maxLength={128}
                    disabled={createSubmitting}
                    required
                  />
                  <button
                    type="button"
                    className="btn-password-toggle"
                    onClick={() => setShowCreatePassword((prev) => !prev)}
                    aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                  >
                    {showCreatePassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                {createFieldErrors.password && <div className="form-field-error">{createFieldErrors.password}</div>}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={closeCreateModal}
                  disabled={createSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={createSubmitting}
                >
                  {createSubmitting ? 'Provisioning...' : 'Create Faculty Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT FACULTY MODAL */}
      {editTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="edit-faculty-title">
          <div ref={editModalRef} className="modal-card admin-faculty-modal-card" tabIndex={-1}>
            <div className="modal-header">
              <h2 id="edit-faculty-title" className="modal-title">Edit Faculty Details</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={closeEditModal}
                disabled={editSubmitting}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="modal-form" noValidate>
              {editApiError && (
                <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '1rem' }}>
                  <span>{editApiError}</span>
                </div>
              )}

              <div className="auth-notice-box" style={{ marginTop: 0, marginBottom: '1rem' }}>
                <strong>Account Email:</strong> {editTarget.email}
              </div>

              <div className="form-group" style={{ marginBottom: '0.95rem' }}>
                <label className="form-label" htmlFor="edit-faculty-name">Full Name *</label>
                <input
                  ref={editNameInputRef}
                  id="edit-faculty-name"
                  type="text"
                  className={`form-input ${editFieldErrors.name ? 'form-input-error' : ''}`}
                  value={editForm.name}
                  onChange={(e) => handleEditFieldChange('name', e.target.value)}
                  maxLength={100}
                  disabled={editSubmitting}
                  required
                />
                {editFieldErrors.name && <div className="form-field-error">{editFieldErrors.name}</div>}
              </div>

              <div className="form-group" style={{ marginBottom: '0.95rem' }}>
                <label className="form-label" htmlFor="edit-faculty-id">Faculty ID *</label>
                <input
                  id="edit-faculty-id"
                  type="text"
                  className={`form-input ${editFieldErrors.facultyId ? 'form-input-error' : ''}`}
                  value={editForm.facultyId}
                  onChange={(e) => handleEditFieldChange('facultyId', e.target.value)}
                  maxLength={40}
                  disabled={editSubmitting}
                  required
                />
                {editFieldErrors.facultyId && <div className="form-field-error">{editFieldErrors.facultyId}</div>}
              </div>

              <div className="form-group" style={{ marginBottom: '0.95rem' }}>
                <label className="form-label" htmlFor="edit-faculty-dept">Department *</label>
                <input
                  id="edit-faculty-dept"
                  type="text"
                  className={`form-input ${editFieldErrors.department ? 'form-input-error' : ''}`}
                  value={editForm.department}
                  onChange={(e) => handleEditFieldChange('department', e.target.value)}
                  maxLength={120}
                  disabled={editSubmitting}
                  required
                />
                {editFieldErrors.department && <div className="form-field-error">{editFieldErrors.department}</div>}
              </div>

              <div className="form-group" style={{ marginBottom: '1rem' }}>
                <label className="form-label" htmlFor="edit-faculty-designation">Academic Designation *</label>
                <input
                  id="edit-faculty-designation"
                  type="text"
                  className={`form-input ${editFieldErrors.designation ? 'form-input-error' : ''}`}
                  value={editForm.designation}
                  onChange={(e) => handleEditFieldChange('designation', e.target.value)}
                  maxLength={100}
                  disabled={editSubmitting}
                  required
                />
                {editFieldErrors.designation && <div className="form-field-error">{editFieldErrors.designation}</div>}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={closeEditModal}
                  disabled={editSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={editSubmitting}
                >
                  {editSubmitting ? 'Saving Changes...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRM DEACTIVATION MODAL */}
      {deactivateTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="deactivate-faculty-title">
          <div ref={deactivateModalRef} className="modal-card admin-faculty-modal-card" tabIndex={-1}>
            <div className="modal-header">
              <h2 id="deactivate-faculty-title" className="modal-title">Confirm Faculty Deactivation</h2>
              <button
                type="button"
                className="modal-close-btn"
                onClick={closeDeactivateModal}
                disabled={deactivateSubmitting}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <div className="modal-form">
              {deactivateError && (
                <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '1rem' }}>
                  <span>{deactivateError}</span>
                </div>
              )}

              <p className="review-modal-desc" style={{ marginBottom: '1rem' }}>
                Are you sure you want to deactivate <strong>{deactivateTarget.name}</strong> (
                <code>{deactivateTarget.facultyId}</code>)?
              </p>

              <div className="auth-notice-box" style={{ marginTop: 0, marginBottom: '1.25rem' }}>
                Deactivating this account blocks future sign-ins, hides it from the verified student guide selector, and terminates access to new review assignments while preserving existing project attribution history.
              </div>

              <div className="modal-footer">
                <button
                  ref={deactivateCancelBtnRef}
                  type="button"
                  className="btn-secondary"
                  onClick={closeDeactivateModal}
                  disabled={deactivateSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ backgroundColor: 'var(--accent-red)' }}
                  onClick={handleConfirmDeactivate}
                  disabled={deactivateSubmitting}
                >
                  {deactivateSubmitting ? 'Deactivating...' : 'Confirm Deactivation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

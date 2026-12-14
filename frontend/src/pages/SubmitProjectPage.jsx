import { useState, useEffect, useMemo } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';
import { getFacultyDirectory, submitProject } from '../services/api';
import { validateFlowchartImageUrl } from '../utils/imageUrlValidator';

/**
 * Allowed project categories matching backend schema enum
 */
const ALLOWED_CATEGORIES = [
  'Embedded Systems',
  'IoT & Smart Systems',
  'VLSI & Microelectronics',
  'Robotics & Automation',
  'Communication & Signal Processing',
  'Edge AI & Computer Vision',
  'Power Electronics & Renewable Energy',
  'Other',
];

/**
 * Validates whether a given string is a valid HTTP or HTTPS URL.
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

/**
 * SubmitProjectPage
 * Route entry point that verifies user authentication and role before rendering the form.
 * Guests are redirected immediately to /login without exposing the form structure.
 */
export default function SubmitProjectPage() {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { navigate } = useRouter();

  // Redirect guest to login without exposing the form
  useEffect(() => {
    if (!authLoading && (!isAuthenticated || !user)) {
      navigate('/login', { replace: true });
    }
  }, [authLoading, isAuthenticated, user, navigate]);

  // Guard for guest or loading state
  if (authLoading || !isAuthenticated || !user) {
    return (
      <div className="container-page" style={{ textAlign: 'center', padding: '6rem 1rem' }}>
        <div style={{ color: 'var(--text-muted)' }}>Verifying session authorization...</div>
      </div>
    );
  }

  // Client-side role gate for students and admins
  if (user.role !== 'student' && user.role !== 'admin') {
    return (
      <div className="auth-page-wrapper">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <div className="auth-badge">Student Portal Restricted</div>
          <h1 className="auth-title">Student Access Only</h1>
          <p className="auth-subtitle" style={{ marginBottom: '1.5rem' }}>
            New project submissions can only be initiated by registered student accounts.
          </p>
          <Link to="/" className="btn-secondary">
            Return to Public Repository
          </Link>
        </div>
      </div>
    );
  }

  return <SubmitProjectForm user={user} />;
}

/**
 * SubmitProjectForm
 * Multi-section interactive project submission form.
 * Mounts only after authentication and role verification have confirmed student identity.
 */
function SubmitProjectForm({ user }) {
  // Form Field States initialized with authenticated user profile
  const [formData, setFormData] = useState({
    title: '',
    summary: '',
    abstract: '',
    academicYear: '2025-2026',
    semester: 7,
    laboratory: '',
    category: 'Embedded Systems',
    department: user?.department || 'Electronics & Communication Engineering',
    publicDemoVideoUrl: '',
    flowchartImageUrl: '',
    sourceCodeRepoUrl: '',
    sourceCodeIsPrivate: true,
    sourceCodeAccessNotes: '',
  });

  const [tags, setTags] = useState(['embedded', 'stm32', 'sensors']);
  const [tagInput, setTagInput] = useState('');

  const [teamMembers, setTeamMembers] = useState([
    {
      name: user?.name || '',
      rollNumber: user?.rollNumber || '',
      contribution: 'Lead Hardware & Firmware Architect',
    },
  ]);

  const [facultyGuides, setFacultyGuides] = useState([{ faculty: '' }]);
  const [facultyDirectory, setFacultyDirectory] = useState([]);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [directoryError, setDirectoryError] = useState('');
  const [directoryTruncated, setDirectoryTruncated] = useState(false);
  const [directoryReloadTick, setDirectoryReloadTick] = useState(0);

  const [errors, setErrors] = useState({});
  const [apiError, setApiError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [submittedProject, setSubmittedProject] = useState(null);

  useEffect(() => {
    let isCancelled = false;
    const controller = new AbortController();

    async function loadVerifiedFacultyDirectory() {
      setDirectoryLoading(true);
      setDirectoryError('');
      setDirectoryTruncated(false);

      try {
        const collected = [];
        const seenIds = new Set();
        let page = 1;
        let hasNextPage = true;
        const maxPages = 50;

        while (hasNextPage && page <= maxPages) {
          const response = await getFacultyDirectory({
            page,
            limit: 50,
            signal: controller.signal,
          });
          const pageItems = Array.isArray(response?.data?.faculty)
            ? response.data.faculty
            : [];

          for (const item of pageItems) {
            if (item?._id && !seenIds.has(item._id)) {
              seenIds.add(item._id);
              collected.push(item);
            }
          }

          hasNextPage = Boolean(response?.data?.pagination?.hasNextPage);
          page += 1;
        }

        const hitPaginationCap = Boolean(hasNextPage);

        if (!isCancelled) {
          setFacultyDirectory(collected);
          setDirectoryTruncated(hitPaginationCap);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || isCancelled) return;
        setFacultyDirectory([]);
        setDirectoryError(
          err?.message || 'Unable to load the verified faculty directory. Please retry.'
        );
      } finally {
        if (!isCancelled) {
          setDirectoryLoading(false);
        }
      }
    }

    loadVerifiedFacultyDirectory();

    return () => {
      isCancelled = true;
      controller.abort();
    };
  }, [directoryReloadTick]);

  const facultyById = useMemo(
    () => new Map(facultyDirectory.map((member) => [member._id, member])),
    [facultyDirectory]
  );

  const handleRetryDirectory = () => {
    setDirectoryReloadTick((prev) => prev + 1);
  };

  // --- Handlers ---
  const handleInputChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  // Tag Management (Max 20)
  const handleAddTag = () => {
    const clean = tagInput.trim().toLowerCase().slice(0, 40);
    if (!clean) return;
    if (tags.includes(clean)) {
      setTagInput('');
      return;
    }
    if (tags.length >= 20) {
      setErrors((prev) => ({ ...prev, tags: 'Maximum 20 technology tags allowed.' }));
      return;
    }
    setTags((prev) => [...prev, clean]);
    setTagInput('');
    setErrors((prev) => {
      const next = { ...prev };
      delete next.tags;
      return next;
    });
  };

  const handleRemoveTag = (indexToRemove) => {
    setTags((prev) => prev.filter((_, idx) => idx !== indexToRemove));
  };

  // Team Member Management (Max 10)
  const handleAddMember = () => {
    if (teamMembers.length >= 10) return;
    setTeamMembers((prev) => [
      ...prev,
      { name: '', rollNumber: '', contribution: '' },
    ]);
  };

  const handleRemoveMember = (idx) => {
    if (teamMembers.length <= 1) return;
    setTeamMembers((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleMemberChange = (idx, field, value) => {
    setTeamMembers((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: value };
      return next;
    });
    const errorKey = `member_${idx}_${field}`;
    if (errors[errorKey]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[errorKey];
        return next;
      });
    }
  };

  // Faculty Guide Management (1-5 verified faculty members)
  const maxSelectableGuides =
    facultyDirectory.length > 0 ? Math.min(5, facultyDirectory.length) : 5;

  const handleAddGuide = () => {
    if (facultyGuides.length >= maxSelectableGuides) return;
    setFacultyGuides((prev) => [...prev, { faculty: '' }]);
  };

  const handleRemoveGuide = (idx) => {
    if (facultyGuides.length <= 1) return;
    setFacultyGuides((prev) => prev.filter((_, i) => i !== idx));
    setErrors((prev) => {
      const next = {};
      Object.entries(prev).forEach(([key, value]) => {
        if (key === 'facultyGuides') {
          return;
        }
        const match = /^guide_(\d+)_(.+)$/.exec(key);
        if (!match) {
          next[key] = value;
          return;
        }
        const guideIndex = Number(match[1]);
        const field = match[2];
        if (guideIndex < idx) {
          next[key] = value;
        } else if (guideIndex > idx) {
          next[`guide_${guideIndex - 1}_${field}`] = value;
        }
      });
      return next;
    });
  };

  const handleGuideChange = (idx, facultyId) => {
    const isDuplicate =
      Boolean(facultyId) &&
      facultyGuides.some((guide, i) => i !== idx && guide.faculty === facultyId);
    if (isDuplicate) return;

    setFacultyGuides((prev) => {
      const next = [...prev];
      next[idx] = { faculty: facultyId };
      return next;
    });

    setErrors((prev) => {
      const next = { ...prev };
      delete next[`guide_${idx}_faculty`];
      delete next.facultyGuides;
      return next;
    });
  };

  // Client-Side Validation
  const validateForm = () => {
    const newErrors = {};

    const cleanTitle = formData.title.trim();
    if (!cleanTitle) {
      newErrors.title = 'Project title is required.';
    } else if (cleanTitle.length < 3 || cleanTitle.length > 200) {
      newErrors.title = 'Title must be between 3 and 200 characters.';
    }

    const cleanSummary = formData.summary.trim();
    if (!cleanSummary) {
      newErrors.summary = 'Project summary is required.';
    } else if (cleanSummary.length < 10 || cleanSummary.length > 1000) {
      newErrors.summary = 'Summary must be between 10 and 1,000 characters.';
    }

    const cleanAbstract = formData.abstract.trim();
    if (!cleanAbstract) {
      newErrors.abstract = 'Detailed technical abstract is required.';
    } else if (cleanAbstract.length < 20 || cleanAbstract.length > 10000) {
      newErrors.abstract = 'Abstract must be between 20 and 10,000 characters.';
    }

    const cleanYear = formData.academicYear.trim();
    const yearRegex = /^\d{4}-\d{4}$/;
    if (!cleanYear) {
      newErrors.academicYear = 'Academic year is required.';
    } else if (!yearRegex.test(cleanYear)) {
      newErrors.academicYear = 'Academic year must follow YYYY-YYYY format (e.g. 2025-2026).';
    }

    const semNum = Number(formData.semester);
    if (!Number.isInteger(semNum) || semNum < 1 || semNum > 8) {
      newErrors.semester = 'Semester must be an integer between 1 and 8.';
    }

    const cleanLab = formData.laboratory.trim();
    if (!cleanLab) {
      newErrors.laboratory = 'Laboratory name is required.';
    } else if (cleanLab.length < 2 || cleanLab.length > 150) {
      newErrors.laboratory = 'Laboratory name must be between 2 and 150 characters.';
    }

    if (!formData.category || !ALLOWED_CATEGORIES.includes(formData.category)) {
      newErrors.category = 'Please choose an approved academic category.';
    }

    if (formData.publicDemoVideoUrl && !isValidHttpUrl(formData.publicDemoVideoUrl)) {
      newErrors.publicDemoVideoUrl = 'Demo video must be a valid HTTP or HTTPS URL.';
    }

    if (formData.flowchartImageUrl) {
      const flowchartCheck = validateFlowchartImageUrl(formData.flowchartImageUrl);
      if (!flowchartCheck.valid) {
        newErrors.flowchartImageUrl =
          flowchartCheck.error || 'Flowchart image URL must use an approved HTTPS origin.';
      }
    }

    if (formData.sourceCodeRepoUrl && !isValidHttpUrl(formData.sourceCodeRepoUrl)) {
      newErrors.sourceCodeRepoUrl = 'Repository URL must be a valid HTTP or HTTPS URL.';
    }

    // Team members validation
    if (!teamMembers || teamMembers.length === 0) {
      newErrors.teamMembers = 'At least one student team member is required.';
    } else {
      teamMembers.forEach((member, i) => {
        if (!member.name || !member.name.trim()) {
          newErrors[`member_${i}_name`] = 'Team member name is required.';
        }
        if (!member.rollNumber || !member.rollNumber.trim()) {
          newErrors[`member_${i}_rollNumber`] = 'Roll number is required.';
        }
      });
    }

    // Faculty guides validation (1-5 distinct active verified faculty IDs)
    if (directoryLoading) {
      newErrors.facultyGuides = 'Verified faculty directory is still loading. Please wait.';
    } else if (directoryError) {
      newErrors.facultyGuides = 'Verified faculty directory failed to load. Please retry.';
    } else if (facultyDirectory.length === 0) {
      newErrors.facultyGuides = 'No active verified faculty members are available for selection.';
    } else if (!facultyGuides || facultyGuides.length === 0 || facultyGuides.length > 5) {
      newErrors.facultyGuides = 'Select between 1 and 5 verified faculty guides.';
    } else {
      const selectedIds = new Set();
      facultyGuides.forEach((guide, i) => {
        const facultyId = guide?.faculty?.trim() || '';
        if (!facultyId) {
          newErrors[`guide_${i}_faculty`] = 'Please select a verified faculty guide.';
        } else if (!/^[a-f\d]{24}$/i.test(facultyId) || !facultyById.has(facultyId)) {
          newErrors[`guide_${i}_faculty`] = 'Selected faculty guide is not an active verified member.';
        } else if (selectedIds.has(facultyId)) {
          newErrors[`guide_${i}_faculty`] = 'Duplicate faculty guide selected. Choose a different member.';
        } else {
          selectedIds.add(facultyId);
        }
      });
    }

    return newErrors;
  };

  // Submit Handler
  const handleSubmit = async (e) => {
    e.preventDefault();
    setApiError('');

    const validationErrors = validateForm();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      window.scrollTo({ top: 120, behavior: 'smooth' });
      return;
    }

    // Construct backend payload
    const payload = {
      title: formData.title.trim(),
      summary: formData.summary.trim(),
      abstract: formData.abstract.trim(),
      academicYear: formData.academicYear.trim(),
      semester: Number(formData.semester),
      laboratory: formData.laboratory.trim(),
      category: formData.category,
      department: formData.department.trim() || user?.department || 'Electronics & Communication Engineering',
      tags: tags.map((t) => t.trim().toLowerCase()),
      publicDemoVideoUrl: formData.publicDemoVideoUrl.trim() || null,
      flowchartImageUrl: formData.flowchartImageUrl.trim() || null,
      sourceCodeRepository: formData.sourceCodeRepoUrl.trim()
        ? {
            url: formData.sourceCodeRepoUrl.trim(),
            isPrivate: Boolean(formData.sourceCodeIsPrivate),
            accessNotes: formData.sourceCodeAccessNotes.trim() || null,
          }
        : null,
      teamMembers: teamMembers.map((m) => ({
        name: m.name.trim(),
        rollNumber: m.rollNumber.trim().toUpperCase(),
        contribution: m.contribution?.trim() || null,
      })),
      facultyGuides: facultyGuides.map((g) => ({
        faculty: g.faculty,
      })),
    };

    setIsSubmitting(true);
    try {
      const response = await submitProject(payload);
      const project = response?.data?.project;
      setSubmittedProject(project);
      setSubmitSuccess(true);
      window.scrollTo({ top: 80, behavior: 'smooth' });
    } catch (err) {
      setApiError(err.message || 'Submission failed. Please check the form and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Success State Render ---
  if (submitSuccess && submittedProject) {
    return (
      <div className="submit-page-wrapper">
        <div className="submit-card" style={{ textAlign: 'center', padding: '3.5rem 2rem' }}>
          <div className="submit-success-icon-wrap">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#059669" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>

          <div className="auth-badge" style={{ backgroundColor: 'rgba(5, 150, 105, 0.1)', borderColor: 'rgba(5, 150, 105, 0.3)', color: '#059669' }}>
            Submission Queued For Faculty Review
          </div>

          <h1 className="submit-title" style={{ marginTop: '0.75rem', marginBottom: '0.5rem' }}>
            Project Submitted Successfully
          </h1>

          <p className="submit-subtitle" style={{ maxWidth: '640px', margin: '0 auto 2rem auto' }}>
            Your project <strong>&ldquo;{submittedProject.title}&rdquo;</strong> has entered the institutional review pipeline with initial status <code>{submittedProject.status}</code>.
          </p>

          <div className="profile-grid" style={{ maxWidth: '600px', margin: '0 auto 2.5rem auto', textAlign: 'left' }}>
            <div className="profile-field-box">
              <div className="profile-field-label">Assigned QR Identifier</div>
              <div className="profile-field-value" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                {submittedProject.qrCodeIdentifier}
              </div>
            </div>
            <div className="profile-field-box">
              <div className="profile-field-label">Review Status</div>
              <div className="profile-field-value" style={{ color: '#0284c7', textTransform: 'capitalize' }}>
                ● {submittedProject.status}
              </div>
            </div>
            <div className="profile-field-box">
              <div className="profile-field-label">Academic Category</div>
              <div className="profile-field-value">{submittedProject.category}</div>
            </div>
            <div className="profile-field-box">
              <div className="profile-field-label">Academic Year</div>
              <div className="profile-field-value">{submittedProject.academicYear}</div>
            </div>
          </div>

          <div className="auth-notice-box" style={{ maxWidth: '600px', margin: '0 auto 2rem auto', textAlign: 'left' }}>
            <strong>Institutional Policy Notice:</strong> To safeguard academic integrity, project submissions remain private to assigned faculty guides and administrators until approved. It will not appear in the public repository until formal approval is granted.
          </div>

          <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center', flexWrap: 'wrap' }}>
            <Link to="/my-submissions" className="btn-primary">
              View in My Submissions →
            </Link>
            <Link to="/" className="btn-secondary">
              Browse Repository
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // --- Main Form Render ---
  return (
    <div className="submit-page-wrapper">
      <div className="submit-card">
        {/* Header */}
        <div className="submit-header">
          <div className="auth-badge">
            <span className="badge-dot" />
            Phase 6 Student Portal
          </div>
          <h1 className="submit-title">Submit Academic Project</h1>
          <p className="submit-subtitle">
            Submit your laboratory project for department faculty guide evaluation, physical QR verification, and public repository inclusion.
          </p>
        </div>

        {/* Global Error Notice */}
        {apiError && (
          <div className="auth-alert auth-alert-error" role="alert">
            {apiError}
          </div>
        )}

        {Object.keys(errors).length > 0 && (
          <div className="auth-alert auth-alert-error" role="alert">
            Please resolve the {Object.keys(errors).length} highlighted validation {Object.keys(errors).length === 1 ? 'error' : 'errors'} below before submitting.
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          {/* Section 1: Academic Identity */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">1</div>
              <div>
                <h2 className="submit-section-title">Academic Context & Identity</h2>
                <p className="submit-section-desc">Classify the project within your institutional curriculum.</p>
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: '1.25rem' }}>
              <label className="form-label" htmlFor="proj-title">
                Project Title *
                <span className="form-label-hint">{formData.title.length}/200</span>
              </label>
              <input
                id="proj-title"
                type="text"
                className={`form-input ${errors.title ? 'form-input-error' : ''}`}
                placeholder="e.g. Smart Solar Irrigation Node with LoRa Telemetry"
                value={formData.title}
                onChange={(e) => handleInputChange('title', e.target.value)}
                maxLength={200}
                required
              />
              {errors.title && <div className="form-field-error">{errors.title}</div>}
            </div>

            <div className="submit-grid-2">
              <div className="form-group">
                <label className="form-label" htmlFor="proj-category">Category *</label>
                <select
                  id="proj-category"
                  className={`form-input form-select ${errors.category ? 'form-input-error' : ''}`}
                  value={formData.category}
                  onChange={(e) => handleInputChange('category', e.target.value)}
                  required
                >
                  {ALLOWED_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
                {errors.category && <div className="form-field-error">{errors.category}</div>}
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="proj-laboratory">Laboratory Name *</label>
                <input
                  id="proj-laboratory"
                  type="text"
                  className={`form-input ${errors.laboratory ? 'form-input-error' : ''}`}
                  placeholder="e.g. Advanced Embedded Systems Lab"
                  value={formData.laboratory}
                  onChange={(e) => handleInputChange('laboratory', e.target.value)}
                  maxLength={150}
                  required
                />
                {errors.laboratory && <div className="form-field-error">{errors.laboratory}</div>}
              </div>
            </div>

            <div className="submit-grid-3" style={{ marginTop: '1.25rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="proj-academicYear">Academic Year *</label>
                <input
                  id="proj-academicYear"
                  type="text"
                  className={`form-input ${errors.academicYear ? 'form-input-error' : ''}`}
                  placeholder="2025-2026"
                  value={formData.academicYear}
                  onChange={(e) => handleInputChange('academicYear', e.target.value)}
                  maxLength={9}
                  required
                />
                {errors.academicYear && <div className="form-field-error">{errors.academicYear}</div>}
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="proj-semester">Semester *</label>
                <select
                  id="proj-semester"
                  className={`form-input form-select ${errors.semester ? 'form-input-error' : ''}`}
                  value={formData.semester}
                  onChange={(e) => handleInputChange('semester', e.target.value)}
                  required
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
                    <option key={sem} value={sem}>Semester {sem}</option>
                  ))}
                </select>
                {errors.semester && <div className="form-field-error">{errors.semester}</div>}
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="proj-dept">Department</label>
                <input
                  id="proj-dept"
                  type="text"
                  className="form-input"
                  value={formData.department}
                  onChange={(e) => handleInputChange('department', e.target.value)}
                  placeholder="Electronics & Communication Engineering"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Technical Summary & Abstract */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">2</div>
              <div>
                <h2 className="submit-section-title">Summary & Technical Abstract</h2>
                <p className="submit-section-desc">Provide both an executive summary for public cataloguing and an in-depth abstract.</p>
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: '1.25rem' }}>
              <label className="form-label" htmlFor="proj-summary">
                Public Summary *
                <span className="form-label-hint">{formData.summary.length}/1,000 chars</span>
              </label>
              <textarea
                id="proj-summary"
                rows={3}
                className={`form-input form-textarea ${errors.summary ? 'form-input-error' : ''}`}
                placeholder="Brief high-level overview explaining the purpose and real-world application..."
                value={formData.summary}
                onChange={(e) => handleInputChange('summary', e.target.value)}
                maxLength={1000}
                required
              />
              {errors.summary && <div className="form-field-error">{errors.summary}</div>}
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="proj-abstract">
                Detailed Technical Abstract *
                <span className="form-label-hint">{formData.abstract.length}/10,000 chars</span>
              </label>
              <textarea
                id="proj-abstract"
                rows={6}
                className={`form-input form-textarea ${errors.abstract ? 'form-input-error' : ''}`}
                placeholder="Comprehensive technical description including hardware architecture, microcontroller selection, sensor interfacing, firmware structure, and benchmark outcomes..."
                value={formData.abstract}
                onChange={(e) => handleInputChange('abstract', e.target.value)}
                maxLength={10000}
                required
              />
              {errors.abstract && <div className="form-field-error">{errors.abstract}</div>}
            </div>
          </div>

          {/* Section 3: Technology Tags */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">3</div>
              <div>
                <h2 className="submit-section-title">Technology & Keyword Tags</h2>
                <p className="submit-section-desc">Add tags to improve discoverability across the academic project index.</p>
              </div>
            </div>

            <div className="tag-input-row">
              <input
                type="text"
                className="form-input"
                placeholder="e.g. stm32, lora, spi, solar (press Add or Enter)"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
                maxLength={40}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={handleAddTag}
                style={{ padding: '0.7rem 1.25rem', whiteSpace: 'nowrap' }}
              >
                + Add Tag
              </button>
            </div>
            {errors.tags && <div className="form-field-error">{errors.tags}</div>}

            <div className="tags-pill-list">
              {tags.map((tag, idx) => (
                <span key={idx} className="tag-pill">
                  #{tag}
                  <button
                    type="button"
                    className="tag-pill-remove"
                    onClick={() => handleRemoveTag(idx)}
                    aria-label={`Remove tag ${tag}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Section 4: Team Members */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">4</div>
              <div>
                <h2 className="submit-section-title">Student Team Members ({teamMembers.length}/10)</h2>
                <p className="submit-section-desc">List all contributing students with institutional roll numbers.</p>
              </div>
            </div>

            {errors.teamMembers && <div className="form-field-error" style={{ marginBottom: '1rem' }}>{errors.teamMembers}</div>}

            <div className="repeater-list">
              {teamMembers.map((member, idx) => (
                <div key={idx} className="repeater-card">
                  <div className="repeater-header">
                    <span className="repeater-title">Team Member #{idx + 1}</span>
                    {teamMembers.length > 1 && (
                      <button
                        type="button"
                        className="btn-remove-item"
                        onClick={() => handleRemoveMember(idx)}
                      >
                        Remove
                      </button>
                    )}
                  </div>

                  <div className="submit-grid-2">
                    <div className="form-group">
                      <label className="form-label">Full Name *</label>
                      <input
                        type="text"
                        className={`form-input ${errors[`member_${idx}_name`] ? 'form-input-error' : ''}`}
                        placeholder="Student Name"
                        value={member.name}
                        onChange={(e) => handleMemberChange(idx, 'name', e.target.value)}
                        maxLength={100}
                        required
                      />
                      {errors[`member_${idx}_name`] && (
                        <div className="form-field-error">{errors[`member_${idx}_name`]}</div>
                      )}
                    </div>

                    <div className="form-group">
                      <label className="form-label">Institutional Roll Number *</label>
                      <input
                        type="text"
                        className={`form-input ${errors[`member_${idx}_rollNumber`] ? 'form-input-error' : ''}`}
                        placeholder="e.g. ROLL-2025-042"
                        value={member.rollNumber}
                        onChange={(e) => handleMemberChange(idx, 'rollNumber', e.target.value)}
                        maxLength={50}
                        required
                      />
                      {errors[`member_${idx}_rollNumber`] && (
                        <div className="form-field-error">{errors[`member_${idx}_rollNumber`]}</div>
                      )}
                    </div>
                  </div>

                  <div className="form-group" style={{ marginTop: '0.75rem' }}>
                    <label className="form-label">Key Contribution</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Firmware Architecture, PCB Layout, Sensor Calibration"
                      value={member.contribution}
                      onChange={(e) => handleMemberChange(idx, 'contribution', e.target.value)}
                      maxLength={250}
                    />
                  </div>
                </div>
              ))}
            </div>

            {teamMembers.length < 10 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={handleAddMember}
                style={{ marginTop: '0.75rem', width: '100%', justifyContent: 'center' }}
              >
                + Add Another Team Member
              </button>
            )}
          </div>

          {/* Section 5: Faculty Guides */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">5</div>
              <div>
                <h2 className="submit-section-title">Faculty Guides & Supervisors ({facultyGuides.length}/5)</h2>
                <p className="submit-section-desc">Select 1 to 5 verified active faculty members who supervise and review this submission.</p>
              </div>
            </div>

            {errors.facultyGuides && (
              <div className="form-field-error" style={{ marginBottom: '1rem' }}>
                {errors.facultyGuides}
              </div>
            )}

            {directoryLoading && (
              <div className="auth-notice-box faculty-directory-loading" role="status" aria-live="polite">
                <span className="submit-spinner faculty-directory-spinner" aria-hidden="true" />
                <span>Loading verified faculty directory...</span>
              </div>
            )}

            {!directoryLoading && directoryError && (
              <div className="auth-alert auth-alert-error faculty-directory-alert" role="alert">
                <span>{directoryError}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleRetryDirectory}
                  style={{ flexShrink: 0 }}
                >
                  Retry
                </button>
              </div>
            )}

            {!directoryLoading && !directoryError && facultyDirectory.length === 0 && (
              <div className="auth-notice-box" role="status">
                <span>
                  No active verified faculty members are currently available in the directory. Please contact an administrator before submitting.
                </span>
              </div>
            )}

            {!directoryLoading && !directoryError && facultyDirectory.length > 0 && (
              <>
                {directoryTruncated && (
                  <div className="auth-alert faculty-directory-warning" role="alert">
                    <span>
                      <strong>Incomplete Directory Warning:</strong> Displaying the first{' '}
                      {facultyDirectory.length.toLocaleString()} active faculty members (pagination
                      safety limit reached; additional records remain on the server). If your faculty
                      guide is missing, please contact an administrator.
                    </span>
                  </div>
                )}

                <div className="repeater-list">
                  {facultyGuides.map((guide, idx) => {
                    const selectedFaculty = guide.faculty ? facultyById.get(guide.faculty) : null;
                    const selectedElsewhere = new Set(
                      facultyGuides
                        .filter((_, i) => i !== idx)
                        .map((item) => item.faculty)
                        .filter(Boolean)
                    );

                    return (
                      <div key={idx} className="repeater-card">
                        <div className="repeater-header">
                          <span className="repeater-title">Faculty Guide #{idx + 1}</span>
                          {facultyGuides.length > 1 && (
                            <button
                              type="button"
                              className="btn-remove-item"
                              onClick={() => handleRemoveGuide(idx)}
                            >
                              Remove
                            </button>
                          )}
                        </div>

                        <div className="form-group" style={{ marginBottom: selectedFaculty ? '1rem' : 0 }}>
                          <label className="form-label" htmlFor={`faculty-guide-select-${idx}`}>
                            Verified Faculty Member *
                          </label>
                          <select
                            id={`faculty-guide-select-${idx}`}
                            className={`form-input form-select ${errors[`guide_${idx}_faculty`] ? 'form-input-error' : ''}`}
                            value={guide.faculty}
                            onChange={(e) => handleGuideChange(idx, e.target.value)}
                            required
                          >
                            <option value="">Select verified faculty member...</option>
                            {facultyDirectory.map((member) => {
                              const alreadyPicked = selectedElsewhere.has(member._id);
                              const labelParts = [
                                member.name,
                                member.facultyId ? `(${member.facultyId})` : '',
                                member.designation ? `— ${member.designation}` : '',
                              ].filter(Boolean);

                              return (
                                <option
                                  key={member._id}
                                  value={member._id}
                                  disabled={alreadyPicked}
                                >
                                  {labelParts.join(' ')}
                                  {alreadyPicked ? ' [Already Selected]' : ''}
                                </option>
                              );
                            })}
                          </select>
                          {errors[`guide_${idx}_faculty`] && (
                            <div className="form-field-error">{errors[`guide_${idx}_faculty`]}</div>
                          )}
                        </div>

                        {selectedFaculty && (
                          <div className="submit-grid-3 faculty-verified-grid">
                            <div className="profile-field-box">
                              <span className="profile-field-label">Faculty ID</span>
                              <span className="profile-field-value">
                                {selectedFaculty.facultyId || 'Verified Faculty'}
                              </span>
                            </div>
                            <div className="profile-field-box">
                              <span className="profile-field-label">Academic Designation</span>
                              <span className="profile-field-value">
                                {selectedFaculty.designation || 'Faculty'}
                              </span>
                            </div>
                            <div className="profile-field-box">
                              <span className="profile-field-label">Department</span>
                              <span className="profile-field-value">
                                {selectedFaculty.department || 'Electronics & Communication Engineering'}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {facultyGuides.length < maxSelectableGuides && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleAddGuide}
                    style={{ marginTop: '0.75rem', width: '100%', justifyContent: 'center' }}
                  >
                    + Add Another Faculty Guide
                  </button>
                )}
              </>
            )}
          </div>

          {/* Section 6: Demonstration & Source Code */}
          <div className="submit-section">
            <div className="submit-section-header">
              <div className="submit-step-badge">6</div>
              <div>
                <h2 className="submit-section-title">Media & Source Code Repository</h2>
                <p className="submit-section-desc">Public demo links and source code references.</p>
              </div>
            </div>

            <div className="submit-grid-2">
              <div className="form-group">
                <label className="form-label" htmlFor="proj-video">Public Demo Video URL</label>
                <input
                  id="proj-video"
                  type="url"
                  className={`form-input ${errors.publicDemoVideoUrl ? 'form-input-error' : ''}`}
                  placeholder="https://youtube.com/watch?v=..."
                  value={formData.publicDemoVideoUrl}
                  onChange={(e) => handleInputChange('publicDemoVideoUrl', e.target.value)}
                />
                {errors.publicDemoVideoUrl && <div className="form-field-error">{errors.publicDemoVideoUrl}</div>}
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="proj-flowchart">System Architecture / Flowchart URL</label>
                <input
                  id="proj-flowchart"
                  type="url"
                  className={`form-input ${errors.flowchartImageUrl ? 'form-input-error' : ''}`}
                  placeholder="https://raw.githubusercontent.com/..."
                  value={formData.flowchartImageUrl}
                  onChange={(e) => handleInputChange('flowchartImageUrl', e.target.value)}
                />
                <small className="form-help-text">
                  Approved hosts: https://raw.githubusercontent.com or official EC LAB storage.
                </small>
                {errors.flowchartImageUrl && <div className="form-field-error">{errors.flowchartImageUrl}</div>}
              </div>
            </div>

            <div className="repeater-card" style={{ marginTop: '1.25rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="proj-repo">Source Code Repository URL</label>
                <input
                  id="proj-repo"
                  type="url"
                  className={`form-input ${errors.sourceCodeRepoUrl ? 'form-input-error' : ''}`}
                  placeholder="https://github.com/..."
                  value={formData.sourceCodeRepoUrl}
                  onChange={(e) => handleInputChange('sourceCodeRepoUrl', e.target.value)}
                />
                {errors.sourceCodeRepoUrl && <div className="form-field-error">{errors.sourceCodeRepoUrl}</div>}
              </div>

              <div style={{ marginTop: '0.85rem' }}>
                <label className="checkbox-container">
                  <input
                    type="checkbox"
                    checked={formData.sourceCodeIsPrivate}
                    onChange={(e) => handleInputChange('sourceCodeIsPrivate', e.target.checked)}
                  />
                  <span>
                    <strong>Private Repository:</strong> Restrict source code URL to institutional evaluators with approved access requests.
                  </span>
                </label>
              </div>

              <div className="form-group" style={{ marginTop: '0.85rem' }}>
                <label className="form-label" htmlFor="proj-repo-notes">Access Notes / Branch Information</label>
                <input
                  id="proj-repo-notes"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Evaluator access credentials or branches provided upon faculty guide request"
                  value={formData.sourceCodeAccessNotes}
                  onChange={(e) => handleInputChange('sourceCodeAccessNotes', e.target.value)}
                  maxLength={500}
                />
              </div>
            </div>
          </div>

          {/* Submission Action Bar */}
          <div className="submit-action-bar">
            <Link to="/profile" className="btn-secondary" style={{ padding: '0.85rem 1.5rem' }}>
              Cancel
            </Link>

            <button
              type="submit"
              className="btn-primary"
              disabled={isSubmitting || directoryLoading || Boolean(directoryError) || facultyDirectory.length === 0}
              style={{
                padding: '0.85rem 2.25rem',
                fontSize: '1rem',
                opacity:
                  isSubmitting || directoryLoading || Boolean(directoryError) || facultyDirectory.length === 0
                    ? 0.7
                    : 1,
              }}
            >
              {isSubmitting ? (
                <>
                  <span className="submit-spinner" />
                  Submitting to Review Queue...
                </>
              ) : (
                'Submit Project for Faculty Review →'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

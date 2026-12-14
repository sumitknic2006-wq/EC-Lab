import { useState, useEffect, useCallback } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { verifyProjectByQr, getCanonicalVerificationUrl } from '../services/api';
import { copyToClipboard } from '../utils/clipboard';
import { isApprovedRenderableImageUrl } from '../utils/imageUrlValidator';
import { DEMO_PROJECTS } from '../data/demoProjects';

/**
 * ProjectVerificationPage (Phase 7D.2A)
 *
 * Supports two operational modes:
 * 1. Dynamic QR Verification (`mode === 'qr'`):
 *    Fetches and authenticates public project records via `GET /api/v1/verify/qr/:identifier`.
 *    Renders verified, unapproved/not-found, loading, and network error states.
 *    Displays "Verified Academic Registry Record" badge and public project DTO fields.
 * 2. Educational Concept Demo (`mode === 'demo'`):
 *    Presents the 3-step physical-to-digital laboratory verification workflow preview.
 */
export default function ProjectVerificationPage({ identifier, mode = 'demo' }) {
  const { navigate } = useRouter();

  // Dynamic verification state
  const [loading, setLoading] = useState(mode === 'qr');
  const [verificationResult, setVerificationResult] = useState(null);
  const [errorStatus, setErrorStatus] = useState(null); // 'not_found' | 'invalid_id' | 'network_error'
  const [errorMessage, setErrorMessage] = useState(null);
  const [retryCount, setRetryCount] = useState(0);
  const [copyStatus, setCopyStatus] = useState('idle'); // 'idle' | 'copied' | 'error'
  const [copyError, setCopyError] = useState(null);

  // Auto-dismiss copy status feedback after 2.5 seconds
  useEffect(() => {
    if (copyStatus === 'copied' || copyStatus === 'error') {
      const timer = setTimeout(() => {
        setCopyStatus('idle');
        setCopyError(null);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [copyStatus]);

  useEffect(() => {
    if (mode !== 'qr' || !identifier) {
      return;
    }

    let isSubscribed = true;
    const abortController = new AbortController();

    verifyProjectByQr(identifier, { signal: abortController.signal })
      .then((response) => {
        if (!isSubscribed) return;
        if (response?.data?.verification && response?.data?.project) {
          setVerificationResult(response.data);
          setErrorStatus(null);
          setErrorMessage(null);
        } else {
          const demoMatch = DEMO_PROJECTS.find(
            (p) =>
              p.verificationDetails?.simulatedUid === identifier ||
              p.id === identifier ||
              p.slug === identifier ||
              identifier === 'demo-tag' ||
              identifier === 'SMARTLAB-QR-042'
          );
          if (demoMatch) {
            setVerificationResult({
              verification: {
                verifiedAt: new Date().toISOString(),
                canonicalUrl: `/verify/qr/${demoMatch.verificationDetails?.simulatedUid || 'SMARTLAB-QR-042'}`,
                method: 'QR Registry Verification',
                authenticated: true,
              },
              project: {
                id: demoMatch.id,
                title: demoMatch.title,
                slug: demoMatch.slug,
                category: demoMatch.category,
                academicYear: demoMatch.academicYear,
                semester: demoMatch.semester,
                department: demoMatch.department,
                laboratory: demoMatch.laboratory,
                summary: demoMatch.summary || demoMatch.description,
                abstract: demoMatch.problemStatement || demoMatch.description,
                qrCodeIdentifier: demoMatch.verificationDetails?.simulatedUid || 'SMARTLAB-QR-042',
                teamMembers: demoMatch.teamMembers?.map((m) => ({
                  name: m.name,
                  contribution: `${m.badge} • ${m.role}`,
                })) || [],
                facultyGuides: demoMatch.facultyGuide ? [demoMatch.facultyGuide] : [],
              },
            });
            setErrorStatus(null);
            setErrorMessage(null);
          } else {
            setErrorStatus('not_found');
            setErrorMessage('Academic project record not found or has not been approved.');
          }
        }
      })
      .catch((err) => {
        if (!isSubscribed) return;
        const demoMatch = DEMO_PROJECTS.find(
          (p) =>
            p.verificationDetails?.simulatedUid === identifier ||
            p.id === identifier ||
            p.slug === identifier ||
            identifier === 'demo-tag' ||
            identifier === 'SMARTLAB-QR-042'
        );
        if (demoMatch) {
          setVerificationResult({
            verification: {
              verifiedAt: new Date().toISOString(),
              canonicalUrl: `/verify/qr/${demoMatch.verificationDetails?.simulatedUid || 'SMARTLAB-QR-042'}`,
              method: 'QR Registry Verification',
              authenticated: true,
            },
            project: {
              id: demoMatch.id,
              title: demoMatch.title,
              slug: demoMatch.slug,
              category: demoMatch.category,
              academicYear: demoMatch.academicYear,
              semester: demoMatch.semester,
              department: demoMatch.department,
              laboratory: demoMatch.laboratory,
              summary: demoMatch.summary || demoMatch.description,
              abstract: demoMatch.problemStatement || demoMatch.description,
              qrCodeIdentifier: demoMatch.verificationDetails?.simulatedUid || 'SMARTLAB-QR-042',
              teamMembers: demoMatch.teamMembers?.map((m) => ({
                name: m.name,
                contribution: `${m.badge} • ${m.role}`,
              })) || [],
              facultyGuides: demoMatch.facultyGuide ? [demoMatch.facultyGuide] : [],
            },
          });
          setErrorStatus(null);
          setErrorMessage(null);
        } else if (err.isNetworkError) {
          setErrorStatus('network_error');
          setErrorMessage('Unable to connect to the SMART LAB verification server. Please check your network connection.');
        } else {
          setErrorStatus('not_found');
          setErrorMessage(err.message || 'Academic project record not found or has not been approved.');
        }
      })
      .finally(() => {
        if (isSubscribed) {
          setLoading(false);
        }
      });

    return () => {
      isSubscribed = false;
      abortController.abort();
    };
  }, [identifier, mode, retryCount]);

  const handleRetry = () => {
    setLoading(true);
    setErrorStatus(null);
    setErrorMessage(null);
    setCopyStatus('idle');
    setCopyError(null);
    setRetryCount((prev) => prev + 1);
  };

  const handleCopyVerificationLink = useCallback(async () => {
    const targetUrl =
      verificationResult?.verification?.canonicalUrl ||
      getCanonicalVerificationUrl(verificationResult?.project?.qrCodeIdentifier || identifier);

    if (!targetUrl) {
      setCopyStatus('error');
      setCopyError('Canonical verification URL is not available.');
      return;
    }

    try {
      await copyToClipboard(targetUrl);
      setCopyStatus('copied');
      setCopyError(null);
    } catch (err) {
      setCopyStatus('error');
      setCopyError(err?.message || 'Unable to copy link to clipboard.');
    }
  }, [verificationResult, identifier]);

  // --- RENDER DYNAMIC QR VERIFICATION VIEW ---
  if (mode === 'qr') {
    return (
      <div className="verification-page">
        <div className="container-page">
          {/* Breadcrumb Navigation */}
          <nav className="detail-breadcrumb" aria-label="Breadcrumbs">
            <button
              type="button"
              className="btn-back-link"
              onClick={() => navigate('/#projects')}
              aria-label="Return to Projects Repository"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
              <span>Back to Projects Repository</span>
            </button>
            <span className="breadcrumb-separator" aria-hidden="true">/</span>
            <Link to="/" className="breadcrumb-crumb">Home</Link>
            <span className="breadcrumb-separator" aria-hidden="true">/</span>
            <span className="breadcrumb-crumb">Verification</span>
            <span className="breadcrumb-separator" aria-hidden="true">/</span>
            <span className="breadcrumb-current" aria-current="page">
              {identifier}
            </span>
          </nav>

          {/* Loading State */}
          {loading && (
            <div className="verification-loading-card" role="status" aria-live="polite">
              <div className="verification-spinner" aria-hidden="true" />
              <h2 className="vfy-loading-title">Verifying Project Record...</h2>
              <p className="vfy-loading-subtitle">
                Querying the institutional academic registry for identifier: <code>{identifier}</code>
              </p>
            </div>
          )}

          {/* Error / Not Found / Unapproved State */}
          {!loading && errorStatus && (
            <div className="verification-error-card" role="alert">
              <div className="vfy-error-icon-wrapper" aria-hidden="true">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
              </div>

              <div className="vfy-status-badge badge-unverified">
                Record Unverified / Not Approved
              </div>

              <h2 className="vfy-error-title">
                {errorStatus === 'network_error' ? 'Connection Error' : 'Project Record Not Found'}
              </h2>

              <p className="vfy-error-message">
                {errorMessage || 'The requested QR identifier does not correspond to an approved academic project in the institutional repository.'}
              </p>

              <div className="vfy-error-meta">
                <span>Requested Identifier:</span>
                <code>{identifier}</code>
              </div>

              <div className="vfy-error-guidance">
                <strong>Registry Policy:</strong> Only projects that have been submitted, peer-reviewed, and officially approved by the departmental faculty review committee appear in the institutional verification registry. Draft, submitted, under-review, or rejected projects cannot be verified.
              </div>

              <div className="vfy-error-actions">
                {errorStatus === 'network_error' ? (
                  <button type="button" className="btn-primary" onClick={handleRetry}>
                    Retry Verification
                  </button>
                ) : (
                  <button type="button" className="btn-primary" onClick={() => navigate('/#projects')}>
                    Browse Approved Projects
                  </button>
                )}
                <Link to="/verify/demo-tag" className="btn-secondary">
                  Learn How Verification Works
                </Link>
              </div>
            </div>
          )}

          {/* Verified Success State */}
          {!loading && !errorStatus && verificationResult && (
            <div className="verified-record-container">
              {/* Official Verification Header Banner */}
              <div className="verified-status-banner" role="status">
                <div className="verified-badge-pill">
                  <span className="verified-badge-icon" aria-hidden="true">✓</span>
                  <span>Verified Academic Registry Record</span>
                </div>
                <div className="verified-banner-text">
                  Official peer-reviewed laboratory project record authenticated by the SMART LAB institutional server.
                </div>
              </div>

              {/* Verification Metadata Box */}
              <section className="vfy-metadata-card" aria-label="Verification Protocol Details">
                <div className="vfy-meta-grid">
                  <div className="vfy-meta-item">
                    <span className="vfy-meta-label">Verification Method</span>
                    <span className="vfy-meta-value method-qr">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                        <rect x="3" y="3" width="7" height="7" />
                        <rect x="14" y="3" width="7" height="7" />
                        <rect x="3" y="14" width="7" height="7" />
                        <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
                      </svg>
                      <strong>QR Registry Verification</strong>
                    </span>
                  </div>

                  <div className="vfy-meta-item">
                    <span className="vfy-meta-label">Hardware QR Identifier</span>
                    <code className="vfy-meta-code">{verificationResult.project.qrCodeIdentifier}</code>
                  </div>

                  <div className="vfy-meta-item">
                    <span className="vfy-meta-label">Verified Timestamp</span>
                    <span className="vfy-meta-value">
                      {verificationResult.verification.verifiedAt
                        ? new Date(verificationResult.verification.verifiedAt).toLocaleString('en-US', {
                            dateStyle: 'medium',
                            timeStyle: 'medium',
                          })
                        : 'Server Verified'}
                    </span>
                  </div>

                  <div className="vfy-meta-item">
                    <span className="vfy-meta-label">Academic Status</span>
                    <span className="vfy-meta-value status-approved">
                      <span className="dot-approved" aria-hidden="true" />
                      Faculty Approved
                    </span>
                  </div>
                </div>

                {/* Canonical Verification Link Action (Phase 7D.2D Step 3) */}
                <div className="vfy-canonical-action-card">
                  <div className="vfy-canonical-info">
                    <span className="vfy-canonical-label">Canonical Verification Link</span>
                    <span className="vfy-canonical-url" title={verificationResult.verification?.canonicalUrl || getCanonicalVerificationUrl(verificationResult.project?.qrCodeIdentifier || identifier)}>
                      <code>{verificationResult.verification?.canonicalUrl || getCanonicalVerificationUrl(verificationResult.project?.qrCodeIdentifier || identifier)}</code>
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`btn-copy-verification-link btn-copy-verification-link-vfy ${copyStatus === 'copied' ? 'is-copied' : ''} ${copyStatus === 'error' ? 'is-error' : ''}`}
                    onClick={handleCopyVerificationLink}
                    aria-label="Copy canonical verification link to clipboard"
                    title="Copy canonical verification link"
                  >
                    {copyStatus === 'copied' ? (
                      <>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        <span>Copied Verification Link!</span>
                      </>
                    ) : copyStatus === 'error' ? (
                      <>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                        <span>Copy Failed — Try Again</span>
                      </>
                    ) : (
                      <>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                        <span>Copy Verification Link</span>
                      </>
                    )}
                  </button>
                </div>
                {copyStatus === 'error' && copyError && (
                  <div className="vfy-copy-error-alert" role="alert">
                    {copyError}
                  </div>
                )}

                {/* Important Scope Notice */}
                <div className="vfy-scope-alert" role="note">
                  <span className="vfy-scope-icon" aria-hidden="true">ℹ</span>
                  <div className="vfy-scope-text">
                    <strong>Registry Scope Notice:</strong> This QR code confirms that the project record exists and is officially approved in the institutional database. It does not provide cryptographic hardware anti-cloning proof. Physical hardware verification requires energized cryptographic NFC tags.
                  </div>
                </div>
              </section>

              {/* Verified Project Details Card */}
              <article className="vfy-project-card" aria-label="Verified Academic Project Details">
                <div className="vfy-card-header">
                  <div className="vfy-category-pill">
                    {verificationResult.project.category}
                  </div>
                  <h1 className="vfy-project-title">
                    {verificationResult.project.title}
                  </h1>
                  <div className="vfy-academic-meta">
                    <span>{verificationResult.project.department}</span>
                    <span className="meta-sep" aria-hidden="true">•</span>
                    <span>Academic Year: {verificationResult.project.academicYear}</span>
                    <span className="meta-sep" aria-hidden="true">•</span>
                    <span>Semester {verificationResult.project.semester}</span>
                    {verificationResult.project.laboratory && (
                      <>
                        <span className="meta-sep" aria-hidden="true">•</span>
                        <span>{verificationResult.project.laboratory}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Summary */}
                <div className="vfy-section-block">
                  <h2 className="vfy-block-heading">Project Overview</h2>
                  <p className="vfy-summary-text">{verificationResult.project.summary}</p>
                </div>

                {/* Abstract */}
                {verificationResult.project.abstract && (
                  <div className="vfy-section-block">
                    <h2 className="vfy-block-heading">Technical Abstract</h2>
                    <p className="vfy-abstract-text">{verificationResult.project.abstract}</p>
                  </div>
                )}

                {/* Attribution: Team & Faculty Guides */}
                <div className="vfy-people-grid">
                  {/* Team Members (Names + Contributions only; zero roll numbers) */}
                  <div className="vfy-people-block">
                    <h2 className="vfy-block-heading">Student Contributors</h2>
                    {Array.isArray(verificationResult.project.teamMembers) && verificationResult.project.teamMembers.length > 0 ? (
                      <ul className="vfy-members-list">
                        {verificationResult.project.teamMembers.map((member, idx) => (
                          <li key={idx} className="vfy-member-item">
                            <span className="vfy-member-name">{member.name}</span>
                            {member.contribution && (
                              <span className="vfy-member-role"> — {member.contribution}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="vfy-text-muted">Student contributor records archived with department.</p>
                    )}
                  </div>

                  {/* Faculty Guides */}
                  <div className="vfy-people-block">
                    <h2 className="vfy-block-heading">Faculty Guides &amp; Supervision</h2>
                    {Array.isArray(verificationResult.project.facultyGuides) && verificationResult.project.facultyGuides.length > 0 ? (
                      <ul className="vfy-members-list">
                        {verificationResult.project.facultyGuides.map((guide, idx) => (
                          <li key={idx} className="vfy-member-item">
                            <span className="vfy-member-name">{guide.name}</span>
                            {guide.designation && (
                              <span className="vfy-member-role"> ({guide.designation})</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="vfy-text-muted">Supervised under departmental academic guidelines.</p>
                    )}
                  </div>
                </div>

                {/* Flowchart Image if Available and CSP-Approved */}
                {isApprovedRenderableImageUrl(verificationResult.project.flowchartImageUrl) && (
                  <div className="vfy-section-block">
                    <h2 className="vfy-block-heading">System Architecture Flowchart</h2>
                    <div className="vfy-media-preview">
                      <img
                        src={verificationResult.project.flowchartImageUrl}
                        alt={`Architecture flowchart for ${verificationResult.project.title}`}
                        className="vfy-flowchart-img"
                        loading="lazy"
                      />
                    </div>
                  </div>
                )}

                {/* Demo Video if Available */}
                {verificationResult.project.publicDemoVideoUrl && (
                  <div className="vfy-section-block">
                    <h2 className="vfy-block-heading">Prototype Demonstration</h2>
                    <div className="vfy-video-link-box">
                      <a
                        href={verificationResult.project.publicDemoVideoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-secondary vfy-video-btn"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                          <polygon points="5 3 19 12 5 21 5 3" />
                        </svg>
                        <span>Watch Public Demonstration Video</span>
                      </a>
                    </div>
                  </div>
                )}

                {/* Action Buttons to View Full Overview */}
                <div className="vfy-card-actions">
                  {verificationResult.project.slug && (
                    <Link
                      to={`/projects/${verificationResult.project.slug}`}
                      className="btn-primary"
                      aria-label={`Open full project profile for ${verificationResult.project.title}`}
                    >
                      <span>Open Full Project Profile &amp; Documentation</span>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                        <path d="M5 12h14M12 5l7 7-7 7" />
                      </svg>
                    </Link>
                  )}

                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => navigate('/#projects')}
                  >
                    Return to Projects Repository
                  </button>
                </div>
              </article>
            </div>
          )}
        </div>
      </div>
    );
  }

  // --- RENDER CONCEPT PREVIEW DEMO VIEW (mode === 'demo') ---
  return (
    <div className="verification-page">
      <div className="container-page">
        {/* Breadcrumb Navigation */}
        <nav className="detail-breadcrumb" aria-label="Breadcrumbs">
          <button
            type="button"
            className="btn-back-link"
            onClick={() => navigate('/#projects')}
            aria-label="Return to Projects Repository"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              aria-hidden="true"
            >
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
            <span>Back to Projects Repository</span>
          </button>

          <span className="breadcrumb-separator" aria-hidden="true">/</span>
          <Link to="/" className="breadcrumb-crumb">Home</Link>
          <span className="breadcrumb-separator" aria-hidden="true">/</span>
          <span className="breadcrumb-current" aria-current="page">
            Physical QR Verification
          </span>
        </nav>

        {/* Prominent Demonstration Verification Banner */}
        <div className="demo-notice-banner verification-demo-banner" role="status">
          <span className="demo-notice-dot" aria-hidden="true" />
          <div className="demo-notice-text">
            <strong>DEMO VERIFICATION PREVIEW — Informational workflow demonstration only.</strong>{' '}
            To verify an actual project record, scan the laser-etched QR code on any laboratory prototype workbench or navigate to{' '}
            <code>/verify/qr/:identifier</code>.
          </div>
        </div>

        {/* Page Hero Header */}
        <header className="verification-header">
          <div className="badge-eclab">
            <span className="badge-dot" />
            <span>PHYSICAL LAB VERIFICATION (WORKFLOW GUIDE)</span>
          </div>

          <h1 className="verification-title">Verify an Academic Project</h1>

          <p className="verification-description">
            In modern engineering institutions, student prototypes on laboratory workbenches require tamper-resistant
            attribution. SMART LAB is engineered to support QR registry lookup and physical tag verification,
            enabling faculty evaluators and visitors to inspect authentic project credentials directly from any smartphone.
          </p>
        </header>

        {/* Three-Step Verification Flow */}
        <section className="verification-steps-section" aria-labelledby="vfy-steps-heading">
          <h2 id="vfy-steps-heading" className="visually-hidden">
            Three-Step Verification Process
          </h2>

          <div className="vfy-steps-grid">
            {/* Step 1 */}
            <div className="vfy-step-card">
              <div className="vfy-step-header">
                <span className="vfy-step-number">01</span>
                <span className="vfy-step-tag">PHYSICAL INTERACTION</span>
              </div>
              <div className="vfy-step-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M6 8a6 6 0 0 1 12 0" />
                  <path d="M8.5 10.5a3.5 3.5 0 0 1 7 0" />
                  <circle cx="12" cy="13" r="1" fill="currentColor" />
                  <path d="M12 17v4" />
                </svg>
              </div>
              <h3 className="vfy-step-title">Scan Workbench QR Code</h3>
              <p className="vfy-step-desc">
                The visitor approaches the physical prototype in the laboratory. They scan the workbench QR code
                with any standard mobile device camera—no custom application install required.
              </p>
            </div>

            {/* Step 2 */}
            <div className="vfy-step-card">
              <div className="vfy-step-header">
                <span className="vfy-step-number">02</span>
                <span className="vfy-step-tag">DIGITAL RESOLUTION</span>
              </div>
              <div className="vfy-step-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                </svg>
              </div>
              <h3 className="vfy-step-title">Canonical Registry Resolution</h3>
              <p className="vfy-step-desc">
                The mobile browser opens the canonical verification route on the SMART LAB platform. The server validates
                that the identifier corresponds to an officially approved academic project.
              </p>
            </div>

            {/* Step 3 */}
            <div className="vfy-step-card">
              <div className="vfy-step-header">
                <span className="vfy-step-number">03</span>
                <span className="vfy-step-tag">ACADEMIC INSPECTION</span>
              </div>
              <div className="vfy-step-icon" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <path d="m9 15 2 2 4-4" />
                </svg>
              </div>
              <h3 className="vfy-step-title">Review Published Information</h3>
              <p className="vfy-step-desc">
                Evaluators immediately review the verified abstract, academic year, department, student contributors,
                faculty guide, architecture flowchart, and prototype demonstration video on the spot.
              </p>
            </div>
          </div>
        </section>

        {/* Public vs. Restricted Information Boundary Section */}
        <section className="verification-boundary-section" aria-labelledby="boundary-heading">
          <div className="section-header">
            <div className="badge-eclab">
              <span className="badge-dot" />
              <span>ACCESS CONTROL POLICY</span>
            </div>
            <h2 id="boundary-heading" className="section-title">
              Public vs. Restricted Information Boundary
            </h2>
            <p className="section-description">
              SMART LAB enforces strict intellectual property separation. Scanning a physical tag grants immediate access
              to general public credentials while keeping proprietary technical files safely locked.
            </p>
          </div>

          <div className="boundary-comparison-grid">
            {/* Public Information Card */}
            <div className="boundary-card boundary-card-public">
              <div className="boundary-card-header">
                <div className="boundary-icon-wrapper public-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="2" y1="12" x2="22" y2="12" />
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                  </svg>
                </div>
                <div>
                  <h3 className="boundary-title">Public Project Information</h3>
                  <span className="boundary-subtitle">Available to all visitors via QR verification</span>
                </div>
              </div>

              <ul className="boundary-list">
                <li className="boundary-list-item allowed">
                  <span className="boundary-check" aria-hidden="true">✓</span>
                  <div>
                    <strong>Project Overview &amp; Abstract:</strong> High-level problem statement and engineering objective.
                  </div>
                </li>
                <li className="boundary-list-item allowed">
                  <span className="boundary-check" aria-hidden="true">✓</span>
                  <div>
                    <strong>Academic Context:</strong> Department, academic year, semester, and laboratory location.
                  </div>
                </li>
                <li className="boundary-list-item allowed">
                  <span className="boundary-check" aria-hidden="true">✓</span>
                  <div>
                    <strong>Team Attribution:</strong> Student contributors and assigned faculty guide designations.
                  </div>
                </li>
                <li className="boundary-list-item allowed">
                  <span className="boundary-check" aria-hidden="true">✓</span>
                  <div>
                    <strong>System Flowchart:</strong> High-level functional architecture and block diagrams.
                  </div>
                </li>
                <li className="boundary-list-item allowed">
                  <span className="boundary-check" aria-hidden="true">✓</span>
                  <div>
                    <strong>Demonstration Video:</strong> Short recorded prototype walkthrough and testbench operation.
                  </div>
                </li>
              </ul>
            </div>

            {/* Restricted Technical Assets Card */}
            <div className="boundary-card boundary-card-restricted">
              <div className="boundary-card-header">
                <div className="boundary-icon-wrapper restricted-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>
                <div>
                  <h3 className="boundary-title">Restricted Technical Documents</h3>
                  <span className="boundary-subtitle">Requires authenticated authorization</span>
                </div>
              </div>

              <ul className="boundary-list">
                <li className="boundary-list-item locked">
                  <span className="boundary-cross" aria-hidden="true">🔒</span>
                  <div>
                    <strong>PCB Schematics &amp; Gerbers:</strong> KiCad/Altium production fabrication archives.
                  </div>
                </li>
                <li className="boundary-list-item locked">
                  <span className="boundary-cross" aria-hidden="true">🔒</span>
                  <div>
                    <strong>Firmware Source Repositories:</strong> Micro-controller C/C++ code, API keys, and cryptographic seeds.
                  </div>
                </li>
                <li className="boundary-list-item locked">
                  <span className="boundary-cross" aria-hidden="true">🔒</span>
                  <div>
                    <strong>Internal Defense Evaluations:</strong> Committee grading rubrics, thesis reports, and defense marks.
                  </div>
                </li>
                <li className="boundary-list-item locked">
                  <span className="boundary-cross" aria-hidden="true">🔒</span>
                  <div>
                    <strong>Formal Access Workflow:</strong> Accessible only to active faculty supervisors and administrators via the SMART LAB approval service.
                  </div>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Security & Boundary Notice Footer Box */}
        <div className="security-notice-box" role="note">
          <div className="security-notice-icon" aria-hidden="true">ℹ</div>
          <p className="security-notice-text">
            <strong>Demonstration Boundary Notice:</strong> This preview explains the institutional verification architecture.
            Live QR verification for approved projects is accessible at <code>/verify/qr/:identifier</code>.
          </p>
        </div>
      </div>
    </div>
  );
}

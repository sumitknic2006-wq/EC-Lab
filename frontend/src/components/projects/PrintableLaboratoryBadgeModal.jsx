import { useEffect, useCallback } from 'react';
import { getProjectQrCodeUrl, getCanonicalVerificationUrl, isValidQrIdentifier } from '../../services/api';

/**
 * PrintableLaboratoryBadgeModal (Phase 7D.2D Step 5)
 *
 * Renders an official institutional QR badge for approved projects.
 * Supports on-screen preview and clean, high-contrast browser-native printing (window.print()).
 *
 * Security:
 * - Only approved projects with valid QR identifiers can render.
 * - Displays public metadata only; strictly zero private files, storage keys, or roll numbers.
 * - Uses the authoritative server canonicalUrl or canonical route.
 */
export default function PrintableLaboratoryBadgeModal({ project, isOpen, onClose }) {
  // Handle Escape key to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  if (!isOpen || !project) {
    return null;
  }

  // Security gate: strictly approved projects with valid QR identifier
  const isApproved = project.isApproved === true || project.status === 'approved';
  const hasValidQr = project.qrCodeIdentifier && isValidQrIdentifier(project.qrCodeIdentifier);

  if (!isApproved || !hasValidQr) {
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="badge-error-title">
        <div className="modal-card">
          <div className="modal-header">
            <h3 id="badge-error-title" className="modal-title">Badge Unavailable</h3>
            <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close modal">
              &times;
            </button>
          </div>
          <div className="modal-form">
            <p style={{ color: 'var(--text-muted)' }}>
              Printable laboratory QR badges are only available for peer-reviewed and faculty-approved projects with a valid hardware QR identifier.
            </p>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const canonicalUrl =
    project.canonicalUrl || getCanonicalVerificationUrl(project.qrCodeIdentifier);

  const guides = Array.isArray(project.facultyGuides) ? project.facultyGuides : [];
  const members = Array.isArray(project.teamMembers) ? project.teamMembers : [];

  return (
    <div className="modal-backdrop badge-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="badge-modal-title">
      <div className="modal-card badge-modal-card">
        {/* Screen-only Modal Header */}
        <div className="modal-header badge-modal-header">
          <div>
            <h3 id="badge-modal-title" className="modal-title">
              Laboratory QR Badge
            </h3>
            <span className="badge-modal-subtitle">
              Print-ready institutional verification card for hardware and posters
            </span>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close badge modal"
          >
            &times;
          </button>
        </div>

        {/* Printable Badge Container */}
        <div className="badge-modal-body">
          <div id="printable-laboratory-badge" className="lab-qr-badge">
            {/* Badge Top Header */}
            <div className="badge-header">
              <div className="badge-brand">
                <span className="badge-brand-title">SMART LAB</span>
                <span className="badge-brand-sub">Electronics &amp; Communication Engineering</span>
              </div>
              <div className="badge-header-tag">
                <span>Official Registry Badge</span>
              </div>
            </div>

            {/* Badge Title & Academic Metadata */}
            <div className="badge-project-info">
              <span className="badge-category-tag">{project.category || 'Academic Project'}</span>
              <h2 className="badge-project-title">{project.title}</h2>
              <div className="badge-academic-meta">
                {project.laboratory && <span><strong>Lab:</strong> {project.laboratory}</span>}
                {project.academicYear && (
                  <span>
                    <strong>Academic Year:</strong> {project.academicYear}
                    {project.semester ? ` • Semester ${project.semester}` : ''}
                  </span>
                )}
                {project.department && <span><strong>Dept:</strong> {project.department}</span>}
              </div>
            </div>

            {/* Central QR Core */}
            <div className="badge-qr-core">
              <div className="badge-qr-frame">
                <img
                  src={getProjectQrCodeUrl(project.id, 'svg')}
                  alt={`Verification QR Code for ${project.title}`}
                  className="badge-qr-image"
                />
              </div>

              <div className="badge-scan-callout">
                <div className="badge-scan-text">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                    <rect x="3" y="3" width="7" height="7" />
                    <rect x="14" y="3" width="7" height="7" />
                    <rect x="3" y="14" width="7" height="7" />
                    <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
                  </svg>
                  <span>Scan to Verify Project</span>
                </div>
                <div className="badge-qr-identifier-box">
                  <span className="badge-id-label">Hardware QR Identifier</span>
                  <code className="badge-id-code">{project.qrCodeIdentifier}</code>
                </div>
                <div className="badge-canonical-url-box">
                  <code>{canonicalUrl}</code>
                </div>
              </div>
            </div>

            {/* Attribution Details (Guides & Team Members - zero roll numbers) */}
            {(guides.length > 0 || members.length > 0) && (
              <div className="badge-attribution-grid">
                {guides.length > 0 && (
                  <div className="badge-attribution-col">
                    <span className="badge-attr-label">Faculty Supervision</span>
                    <ul className="badge-attr-list">
                      {guides.map((g, idx) => (
                        <li key={idx} className="badge-attr-item">
                          {g.name}{g.designation ? ` (${g.designation})` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {members.length > 0 && (
                  <div className="badge-attribution-col">
                    <span className="badge-attr-label">Student Contributors</span>
                    <ul className="badge-attr-list">
                      {members.map((m, idx) => (
                        <li key={idx} className="badge-attr-item">
                          {m.name}{m.contribution ? ` — ${m.contribution}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Verification Status & Policy Wording */}
            <div className="badge-footer">
              <div className="badge-status-line">
                <span className="badge-check-icon" aria-hidden="true">✓</span>
                <span><strong>Verified Academic Registry Record:</strong> Authenticated by the institutional repository.</span>
              </div>
              <p className="badge-disclaimer">
                Registry Scope Notice: Scanning this code authenticates the peer-reviewed digital record in the SMART LAB registry. It does not provide cryptographic hardware anti-cloning proof.
              </p>
            </div>
          </div>
        </div>

        {/* Screen-only Modal Footer Actions */}
        <div className="modal-footer badge-modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary btn-print-badge"
            onClick={handlePrint}
            aria-label="Print this laboratory QR badge"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <polyline points="6 9 6 2 18 2 18 9" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <rect x="6" y="14" width="12" height="8" />
            </svg>
            <span>Print QR Badge</span>
          </button>
        </div>
      </div>
    </div>
  );
}

import { Link } from '../../routes/router';

/**
 * Footer
 * Modern, clean SaaS footer matching the luminous Outreach.ai aesthetic.
 */
export default function Footer() {
  const currentYear = new Date().getFullYear();

  return (
    <footer className="pe-footer">
      <div className="container-page">
        <div className="pe-footer-grid">
          {/* Brand Column */}
          <div className="pe-footer-brand-col">
            <div className="pe-footer-logo-row">
              <span className="rb-brand-mark" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <circle cx="12" cy="12" r="2.2" fill="currentColor" />
                  <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(30 12 12)" />
                  <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(-30 12 12)" />
                  <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(90 12 12)" />
                </svg>
              </span>
              <span className="pe-footer-logo-text">
                SMART <span className="pe-footer-logo-accent">LAB</span>
              </span>
            </div>
            <p className="pe-footer-desc">
              Smart laboratory repository and physical hardware verification system using tamper-proof QR technology.
            </p>
          </div>

          {/* Nav Column 1 */}
          <div className="pe-footer-nav-col">
            <div className="pe-footer-col-title">
              Repository
            </div>
            <div className="pe-footer-col-links">
              <Link to="/#projects" className="pe-footer-link">
                All Projects
              </Link>
              <Link to="/#workflow" className="pe-footer-link">
                The Workflow
              </Link>
              <Link to="/#capabilities" className="pe-footer-link">
                Capabilities
              </Link>
            </div>
          </div>

          {/* Nav Column 2 */}
          <div className="pe-footer-nav-col">
            <div className="pe-footer-col-title">
              Hardware Verification
            </div>
            <div className="pe-footer-col-links">
              <Link to="/verify/demo-tag" className="pe-footer-link">
                QR Verification Demo
              </Link>
              <Link to="/#projects" className="pe-footer-link">
                Verified QR Registry
              </Link>
              <Link to="/signup" className="pe-footer-link">
                Student Access
              </Link>
            </div>
          </div>

          {/* Nav Column 3 */}
          <div className="pe-footer-nav-col">
            <div className="pe-footer-col-title">
              Account &amp; Security
            </div>
            <div className="pe-footer-col-links">
              <Link to="/login" className="pe-footer-link">
                Sign In
              </Link>
              <Link to="/signup" className="pe-footer-link">
                Register as Student
              </Link>
              <Link to="/verify/qr/SMARTLAB-QR-042" className="pe-footer-link">
                Live QR Audit
              </Link>
            </div>
          </div>
        </div>

        {/* Bottom Attribution */}
        <div className="pe-footer-bottom">
          <div className="pe-footer-copyright">
            &copy; {currentYear} Electronics &amp; Communication Engineering Laboratory. All rights reserved.
          </div>
          <div className="pe-footer-badges">
            <span>Hardware Tagging v2.0</span>
            <span className="pe-footer-badge-sep" aria-hidden="true">•</span>
            <span>REST API v1</span>
            <span className="pe-footer-badge-sep" aria-hidden="true">•</span>
            <span>Tamper-proof Physical Audit</span>
          </div>
        </div>
      </div>
    </footer>
  );
}

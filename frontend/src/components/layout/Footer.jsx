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
              <span className="rb-pro-badge">Pro</span>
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
              <a href="#projects" className="pe-footer-link">
                All Projects
              </a>
              <a href="#workflow" className="pe-footer-link">
                The Workflow
              </a>
              <a href="#capabilities" className="pe-footer-link">
                Capabilities
              </a>
            </div>
          </div>

          {/* Nav Column 2 */}
          <div className="pe-footer-nav-col">
            <div className="pe-footer-col-title">
              Hardware Verification
            </div>
            <div className="pe-footer-col-links">
              <Link to="/verify/demo-tag" className="pe-footer-link">
                NFC Tag Demo
              </Link>
              <a href="#projects" className="pe-footer-link">
                QR Code Scanner
              </a>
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
              <a href="#pricing" className="pe-footer-link">
                Faculty Licensing
              </a>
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

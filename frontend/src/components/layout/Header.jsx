import { useState, useEffect } from 'react';
import { Link } from '../../routes/router';
import { useRouter } from '../../routes/useRouter';
import { useAuth } from '../../context/useAuth';

/**
 * Header Component - React Bits Pro Inspired Minimalist Navigation
 * Preserves all authentication states, role-aware dashboard links,
 * laboratory wing selection, and the responsive mobile navigation drawer.
 */
export default function Header() {
  const { user, loading, logout, isAuthenticated } = useAuth();
  const { navigate } = useRouter();
  const [showAnnouncement, setShowAnnouncement] = useState(true);
  const [selectedCampus, setSelectedCampus] = useState('ECE Main Block • Lab 402');
  const [openMenu, setOpenMenu] = useState(null); // 'repository' | 'verification' | 'workspace' | null
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);

  useEffect(() => {
    const updateScroll = () => {
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / docHeight) * 100)) : 0;
      setScrollProgress(pct);
    };
    window.addEventListener('scroll', updateScroll, { passive: true });
    updateScroll();
    return () => window.removeEventListener('scroll', updateScroll);
  }, []);

  const handleLogout = async () => {
    await logout();
    setIsMobileMenuOpen(false);
    setOpenMenu(null);
    navigate('/');
  };

  const closeAllMenus = () => {
    setOpenMenu(null);
    setIsMobileMenuOpen(false);
  };

  const toggleDropdown = (name) => {
    setOpenMenu((prev) => (prev === name ? null : name));
  };

  const campuses = [
    'ECE Main Block • Lab 402',
    'Embedded Systems & IoT Lab',
    'Robotics & Automation Lab',
    'VLSI Design & Cleanroom',
    'Communication & Microwave Lab',
  ];

  const workspacePath =
    isAuthenticated && (user?.role === 'faculty' || user?.role === 'admin')
      ? '/review-dashboard'
      : '/my-submissions';

  const workspaceLabel =
    isAuthenticated && (user?.role === 'faculty' || user?.role === 'admin')
      ? 'Review Queue'
      : 'My Projects';

  return (
    <header className="pe-master-header">
      {/* Top Announcement Strip matching React Bits Pro header */}
      {showAnnouncement && (
        <div className="rb-announcement-bar" role="region" aria-label="Registry Announcement">
          <div className="rb-announcement-inner">
            <span>🎓 Institutional Academic Registry — Instant QR Verification &amp; Lab Archives</span>
            <Link to="/verify/qr/SMARTLAB-QR-042" className="rb-announcement-pill">
              SMARTLAB-QR-042 →
            </Link>
          </div>
          <button
            type="button"
            className="rb-announcement-close"
            onClick={() => setShowAnnouncement(false)}
            aria-label="Dismiss announcement"
          >
            ×
          </button>
        </div>
      )}

      {/* Primary Single-Row Navigation Bar */}
      <div className="pe-main-navbar">
        <div className="container-page pe-navbar-container">
          {/* Left: Atom/Lab Mark + SMART LAB + Pro/QR Badge */}
          <div className="pe-brand-group">
            <Link to="/" className="pe-brand-link" aria-label="SMART LAB Home" onClick={closeAllMenus}>
              <div className="pe-brand-title-row">
                <span className="rb-brand-mark" aria-hidden="true">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                    <circle cx="12" cy="12" r="2.2" fill="currentColor" />
                    <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(30 12 12)" />
                    <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(-30 12 12)" />
                    <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(90 12 12)" />
                  </svg>
                </span>
                <span className="pe-brand-name">
                  SMART <span className="pe-brand-accent">LAB</span>
                </span>
              </div>
            </Link>
          </div>

          {/* Center: Clean Minimal Navigation Items with Dropdowns */}
          <nav className="rb-desktop-nav" aria-label="Primary Navigation">
            <div className="pe-subnav-dropdown-item">
              <button
                type="button"
                className="rb-nav-link"
                onClick={() => toggleDropdown('repository')}
                aria-expanded={openMenu === 'repository'}
              >
                <span>Repository</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {openMenu === 'repository' && (
                <div className="pe-subnav-dropdown-menu" role="menu">
                  <a href="/#projects" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">📦 All Hardware Projects</div>
                    <div className="pe-menu-link-desc">Explore verified ECE prototypes &amp; fabrication files</div>
                  </a>
                  <a href="/#workflow" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">⚡ End-to-End Lab Workflow</div>
                    <div className="pe-menu-link-desc">Automated pipeline from submission to QR archive</div>
                  </a>
                  <a href="/#capabilities" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">🛡️ Technical Capabilities</div>
                    <div className="pe-menu-link-desc">Schematics indexing, pinouts, and audit logs</div>
                  </a>
                </div>
              )}
            </div>

            <div className="pe-subnav-dropdown-item">
              <button
                type="button"
                className="rb-nav-link"
                onClick={() => toggleDropdown('verification')}
                aria-expanded={openMenu === 'verification'}
              >
                <span>Verification</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {openMenu === 'verification' && (
                <div className="pe-subnav-dropdown-menu" role="menu">
                  <Link to="/verify/demo-tag" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">🏷️ Physical Tag Verification</div>
                    <div className="pe-menu-link-desc">Test interactive QR lookup &amp; public DTO boundaries</div>
                  </Link>
                  <Link to="/verify/qr/SMARTLAB-QR-042" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">✅ Live Sample Verification</div>
                    <div className="pe-menu-link-desc">Inspect verified project SMARTLAB-QR-042</div>
                  </Link>
                </div>
              )}
            </div>

            <div className="pe-subnav-dropdown-item">
              <button
                type="button"
                className="rb-nav-link"
                onClick={() => toggleDropdown('workspace')}
                aria-expanded={openMenu === 'workspace'}
              >
                <span>Workspace</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {openMenu === 'workspace' && (
                <div className="pe-subnav-dropdown-menu" role="menu">
                  <Link to="/submit-project" className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">📄 Submit Academic Project</div>
                    <div className="pe-menu-link-desc">Upload schematics, BOM, and request faculty approval</div>
                  </Link>
                  <Link to={workspacePath} className="pe-dropdown-link" onClick={closeAllMenus}>
                    <div className="pe-menu-link-title">📋 {workspaceLabel}</div>
                    <div className="pe-menu-link-desc">Manage project status, QR badges, and evaluations</div>
                  </Link>
                  <Link
                    to={isAuthenticated && (user?.role === 'faculty' || user?.role === 'admin') ? '/access-requests' : '/my-access-requests'}
                    className="pe-dropdown-link"
                    onClick={closeAllMenus}
                  >
                    <div className="pe-menu-link-title">🔑 Private Access Requests</div>
                    <div className="pe-menu-link-desc">Track or review encrypted schematic access grants</div>
                  </Link>
                  {isAuthenticated && user?.role === 'admin' && (
                    <Link to="/admin/faculty" className="pe-dropdown-link" onClick={closeAllMenus}>
                      <div className="pe-menu-link-title">🏛️ Faculty Management</div>
                      <div className="pe-menu-link-desc">Provision, edit, and manage verified faculty accounts</div>
                    </Link>
                  )}
                </div>
              )}
            </div>

            <Link to="/verify/demo-tag" className="rb-nav-link" onClick={closeAllMenus}>
              QR Sandbox
            </Link>
          </nav>

          {/* Right: Quick QR Icon, Auth, Primary Dark Pill CTA, and Mobile Hamburger */}
          <div className="pe-header-right-group">
            <Link
              to="/verify/demo-tag"
              className="rb-header-icon-btn"
              title="Verify QR Tag"
              aria-label="Verify QR Tag"
              onClick={closeAllMenus}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
              </svg>
            </Link>

            <span className="pe-nav-divider" aria-hidden="true" />

            <div className="pe-auth-trigger-group">
              {loading ? (
                <span className="pe-auth-loading">...</span>
              ) : isAuthenticated && user ? (
                <div className="pe-user-logged-box">
                  <Link to="/profile" className="pe-user-profile-btn" aria-label="View Profile" onClick={closeAllMenus}>
                    <span className="pe-user-avatar">
                      {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
                    </span>
                    <span className="pe-user-name">{user.name.split(' ')[0]}</span>
                  </Link>

                  <button
                    type="button"
                    className="pe-logout-btn"
                    onClick={handleLogout}
                    aria-label="Sign out"
                  >
                    Logout
                  </button>
                </div>
              ) : (
                <Link to="/login" className="pe-login-btn" onClick={closeAllMenus}>
                  <span>Sign In</span>
                </Link>
              )}
            </div>

            <Link
              to={isAuthenticated ? workspacePath : '/submit-project'}
              className="rb-header-cta-btn"
              onClick={closeAllMenus}
            >
              {isAuthenticated ? workspaceLabel : 'Submit Project'}
            </Link>

            {/* Mobile Navigation Drawer Toggle */}
            <button
              type="button"
              className={`pe-mobile-menu-toggle ${isMobileMenuOpen ? 'is-active' : ''}`}
              onClick={() => {
                setIsMobileMenuOpen((prev) => !prev);
                setOpenMenu(null);
              }}
              aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={isMobileMenuOpen}
            >
              <span className="pe-menu-bar pe-bar-top" />
              <span className="pe-menu-bar pe-bar-mid" />
              <span className="pe-menu-bar pe-bar-bot" />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Navigation Drawer (Shown on viewports <= 768px when toggled) */}
      {isMobileMenuOpen && (
        <div className="pe-mobile-drawer" role="dialog" aria-modal="true" aria-label="Mobile Navigation Menu">
          <div className="container-page pe-mobile-drawer-content">
            <div className="pe-mobile-drawer-section">
              <div className="pe-mobile-drawer-title">Academic Laboratory Wing</div>
              <select
                className="pe-mobile-campus-select"
                value={selectedCampus}
                onChange={(e) => setSelectedCampus(e.target.value)}
                aria-label="Select Department Laboratory"
              >
                {campuses.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div className="pe-mobile-drawer-section">
              <div className="pe-mobile-drawer-title">Explore Repository</div>
              <div className="pe-mobile-nav-links">
                <a href="/#projects" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                  <span>📦 All Hardware Projects</span>
                </a>
                <Link to="/submit-project" className="pe-mobile-nav-item pe-mobile-highlight" onClick={closeAllMenus}>
                  <span>📄 Submit Academic Project</span>
                </Link>
                <Link to="/verify/demo-tag" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                  <span>🏷️ Physical Tag Verification Demo</span>
                </Link>
                <a href="/#workflow" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                  <span>⚡ End-to-End Lab Workflow</span>
                </a>
                <a href="/#capabilities" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                  <span>🛡️ Technical Capabilities</span>
                </a>
                <a href="/#projects" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                  <span>📦 Hardware Projects</span>
                </a>
              </div>
            </div>

            <div className="pe-mobile-drawer-section">
              <div className="pe-mobile-drawer-title">Account &amp; Management</div>
              <div className="pe-mobile-nav-links">
                {isAuthenticated && user ? (
                  <>
                    <Link to="/profile" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                      <span>👤 {user.name} ({user.role})</span>
                    </Link>
                    {user.role === 'faculty' || user.role === 'admin' ? (
                      <Link to="/review-dashboard" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                        <span>📋 Review Queue</span>
                      </Link>
                    ) : (
                      <Link to="/my-submissions" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                        <span>📂 My Submissions</span>
                      </Link>
                    )}
                    <Link
                      to={user.role === 'faculty' || user.role === 'admin' ? '/access-requests' : '/my-access-requests'}
                      className="pe-mobile-nav-item"
                      onClick={closeAllMenus}
                    >
                      <span>🔑 Access Requests</span>
                    </Link>
                    {user.role === 'admin' && (
                      <Link to="/admin/faculty" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                        <span>🏛️ Faculty Management</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      className="pe-mobile-logout-btn"
                      onClick={handleLogout}
                    >
                      Sign Out
                    </button>
                  </>
                ) : (
                  <>
                    <Link to="/login" className="pe-mobile-nav-item" onClick={closeAllMenus}>
                      <span>🔑 Sign In</span>
                    </Link>
                    <Link to="/signup" className="pe-mobile-nav-item pe-mobile-highlight" onClick={closeAllMenus}>
                      <span>📝 Register as Student</span>
                    </Link>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="rb-scroll-progress-track" aria-hidden="true">
        <div
          className="rb-scroll-progress-fill"
          style={{ width: `${scrollProgress.toFixed(1)}%` }}
        />
      </div>
    </header>
  );
}

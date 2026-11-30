import { useState } from 'react';
import { Link } from '../../routes/router';
import { useRouter } from '../../routes/useRouter';
import { useAuth } from '../../context/useAuth';

/**
 * Header Component - Exact PharmEasy Diagnostics Structure
 * Level 1: "Take it easy" tagline + PharmEasy teal brand + Location/Campus selector + Download App / Guidelines / Login / Cart
 * Level 2: Secondary horizontal navigation bar (Medicine/Projects, Lab Tests ⌵, Health Blogs, PLUS, Value Store, + Submit Project)
 */
export default function Header() {
  const { user, loading, logout, isAuthenticated } = useAuth();
  const { navigate } = useRouter();
  const [selectedCampus, setSelectedCampus] = useState('ECE Main Block • Lab 402');
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [isWorkflowOpen, setIsWorkflowOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    setIsMobileMenuOpen(false);
    navigate('/');
  };

  const closeMobileMenu = () => {
    setIsMobileMenuOpen(false);
  };

  const campuses = [
    'ECE Main Block • Lab 402',
    'Embedded Systems & IoT Lab',
    'Robotics & Automation Lab',
    'VLSI Design & Cleanroom',
    'Communication & Microwave Lab',
  ];

  return (
    <header className="pe-master-header">
      {/* =========================================================================
          LEVEL 1: Primary Brand & Utility Header (PharmEasy Top Bar)
          ========================================================================= */}
      <div className="pe-main-navbar">
        <div className="container-page pe-navbar-container">
          {/* Left: Tagline + Brand + Campus/Pincode Selector */}
          <div className="pe-brand-group">
            <Link to="/" className="pe-brand-link" aria-label="SMART LAB Home">
              <div className="pe-logo-stack">
                <span className="pe-tagline">Take it easy</span>
                <div className="pe-brand-title-row">
                  <img
                    src="/images/smart-lab-icon.png"
                    alt="SMART LAB"
                    className="pe-brand-logo-img"
                    width="34"
                    height="34"
                  />
                  <span className="pe-brand-name">SMART <span className="pe-brand-accent">LAB</span></span>
                </div>
              </div>
            </Link>

            <span className="pe-nav-divider" aria-hidden="true" />

            {/* Location / Campus Selector (Matching PharmEasy "Select Pincode") */}
            <div className="pe-location-wrapper">
              <button
                type="button"
                className="pe-location-btn"
                onClick={() => {
                  setIsLocationOpen((prev) => !prev);
                  setIsWorkflowOpen(false);
                }}
                aria-expanded={isLocationOpen}
                aria-haspopup="listbox"
                title="Select Academic Laboratory Wing"
              >
                <div className="pe-location-meta">
                  <span className="pe-location-label">Express access to</span>
                  <div className="pe-location-value-row">
                    <span className="pe-location-value">{selectedCampus}</span>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </div>
                </div>
              </button>

              {isLocationOpen && (
                <ul className="pe-dropdown-menu pe-location-dropdown" role="listbox">
                  <li className="pe-dropdown-header">Select Department Laboratory:</li>
                  {campuses.map((c) => (
                    <li
                      key={c}
                      role="option"
                      aria-selected={c === selectedCampus}
                      className={`pe-dropdown-item ${c === selectedCampus ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedCampus(c);
                        setIsLocationOpen(false);
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                        <circle cx="12" cy="10" r="3" />
                      </svg>
                      <span>{c}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Right: Quick Action Links (Download App, Offers, Login/Signup, Cart) */}
          <div className="pe-header-right-group">
            {/* Download App equivalent -> Physical QR / Tag Scanner */}
            <Link
              to="/verify/demo-tag"
              className="pe-app-pill-btn"
              title="Interactive Physical Hardware Tag Verification"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
                <line x1="12" y1="18" x2="12.01" y2="18" />
              </svg>
              <span>Verify Tag</span>
            </Link>

            {/* Offers equivalent -> Guidelines / Rubrics */}
            <a href="#governance" className="pe-utility-link">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                <line x1="7" y1="7" x2="7.01" y2="7" />
              </svg>
              <span>Guidelines</span>
            </a>

            {/* Authentication Group */}
            <div className="pe-auth-trigger-group">
              {loading ? (
                <span className="pe-auth-loading">...</span>
              ) : isAuthenticated && user ? (
                <div className="pe-user-logged-box">
                  <Link to="/profile" className="pe-user-profile-btn" aria-label="View Profile">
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
                <Link to="/login" className="pe-login-btn">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                  <span>Login / Signup</span>
                </Link>
              )}
            </div>

            {/* Cart equivalent -> Workspace / Submissions */}
            <Link
              to={isAuthenticated && user?.role === 'faculty' ? '/review-dashboard' : '/my-submissions'}
              className="pe-cart-btn"
              title="View your active submissions or review tasks"
            >
              <div className="pe-cart-icon-box">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <circle cx="9" cy="21" r="1" />
                  <circle cx="20" cy="21" r="1" />
                  <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                </svg>
                <span className="pe-cart-badge">
                  {isAuthenticated && user?.role === 'faculty' ? 'Queue' : 'Lab'}
                </span>
              </div>
              <span className="pe-cart-label">
                {isAuthenticated && user?.role === 'faculty' ? 'Review Queue' : 'My Projects'}
              </span>
            </Link>

            {/* Mobile Navigation Drawer Toggle */}
            <button
              type="button"
              className={`pe-mobile-menu-toggle ${isMobileMenuOpen ? 'is-active' : ''}`}
              onClick={() => {
                setIsMobileMenuOpen((prev) => !prev);
                setIsLocationOpen(false);
                setIsWorkflowOpen(false);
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

      {/* =========================================================================
          LEVEL 2: Secondary Category & Service Navigation Bar (PharmEasy Sub-Navbar)
          ========================================================================= */}
      <nav className="pe-sub-navbar" aria-label="Secondary Laboratory Navigation">
        <div className="container-page pe-subnav-container">
          <div className="pe-subnav-links-row">
            {/* Service 1: Hardware Projects (Matching "Medicine") */}
            <a href="#projects" className="pe-subnav-item active">
              <span>Hardware Projects</span>
            </a>

            {/* Service 2: Lab Workflows Dropdown (Matching "Lab Tests ⌵") */}
            <div className="pe-subnav-dropdown-item">
              <button
                type="button"
                className="pe-subnav-dropdown-trigger"
                onClick={() => {
                  setIsWorkflowOpen((prev) => !prev);
                  setIsLocationOpen(false);
                }}
                aria-expanded={isWorkflowOpen}
              >
                <span>Lab Workflows</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {isWorkflowOpen && (
                <div className="pe-subnav-dropdown-menu" role="menu">
                  <a href="#workflow" className="pe-dropdown-link" onClick={() => setIsWorkflowOpen(false)}>
                    <div className="pe-menu-link-title">⚡ End-to-End Lab Workflow</div>
                    <div className="pe-menu-link-desc">From hardware prototype to verified institutional record</div>
                  </a>
                  <Link to="/verify/demo-tag" className="pe-dropdown-link" onClick={() => setIsWorkflowOpen(false)}>
                    <div className="pe-menu-link-title">🏷️ Physical Tag Verification</div>
                    <div className="pe-menu-link-desc">Test laser-etched QR and cryptographic NFC resolution</div>
                  </Link>
                  <Link to="/submit-project" className="pe-dropdown-link" onClick={() => setIsWorkflowOpen(false)}>
                    <div className="pe-menu-link-title">📄 Thesis &amp; Schematics Submission</div>
                    <div className="pe-menu-link-desc">Submit KiCad/Altium archives and system flowcharts</div>
                  </Link>
                  <a href="#capabilities" className="pe-dropdown-link" onClick={() => setIsWorkflowOpen(false)}>
                    <div className="pe-menu-link-title">🛡️ Security &amp; Access Grants</div>
                    <div className="pe-menu-link-desc">Faculty-supervised technical asset permission control</div>
                  </a>
                </div>
              )}
            </div>

            {/* Service 3: Technical Documentation (Matching "Health Blogs") */}
            <a href="#capabilities" className="pe-subnav-item">
              <span>Technical Capabilities</span>
            </a>

            {/* Service 4: Institutional Governance (Matching "PLUS") */}
            <a href="#governance" className="pe-subnav-item">
              <span className="pe-plus-badge">PLUS</span>
              <span>Governance &amp; Tiers</span>
            </a>

            {/* Service 5: Value Store equivalent -> Laboratory Standards */}
            <a href="#workflow" className="pe-subnav-item">
              <span>Academic Standards</span>
            </a>
          </div>

          {/* Quick Submit Project Action Button */}
          <div className="pe-subnav-right-cta">
            <Link to="/submit-project" className="pe-btn-submit-quick">
              + Submit Project
            </Link>
          </div>
        </div>
      </nav>

      {/* =========================================================================
          MOBILE NAVIGATION DRAWER (Shown on viewports <= 768px when toggled)
          ========================================================================= */}
      {isMobileMenuOpen && (
        <div className="pe-mobile-drawer" role="dialog" aria-modal="true" aria-label="Mobile Navigation Menu">
          <div className="container-page pe-mobile-drawer-content">
            {/* Mobile Campus Selector */}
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

            {/* Mobile Navigation Links */}
            <div className="pe-mobile-drawer-section">
              <div className="pe-mobile-drawer-title">Explore Repository</div>
              <div className="pe-mobile-nav-links">
                <a href="#projects" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                  <span>📦 All Hardware Projects</span>
                </a>
                <Link to="/submit-project" className="pe-mobile-nav-item pe-mobile-highlight" onClick={closeMobileMenu}>
                  <span>📄 Submit Academic Project</span>
                </Link>
                <Link to="/verify/demo-tag" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                  <span>🏷️ Physical Tag Verification Demo</span>
                </Link>
                <a href="#workflow" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                  <span>⚡ End-to-End Lab Workflow</span>
                </a>
                <a href="#capabilities" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                  <span>🛡️ Technical Capabilities</span>
                </a>
                <a href="#governance" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                  <span>🏛️ Governance &amp; Standards</span>
                </a>
              </div>
            </div>

            {/* Mobile User & Session Links */}
            <div className="pe-mobile-drawer-section">
              <div className="pe-mobile-drawer-title">Account &amp; Management</div>
              <div className="pe-mobile-nav-links">
                {isAuthenticated && user ? (
                  <>
                    <Link to="/profile" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                      <span>👤 {user.name} ({user.role})</span>
                    </Link>
                    {user.role === 'faculty' ? (
                      <Link to="/review-dashboard" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                        <span>📋 Review Queue</span>
                      </Link>
                    ) : (
                      <Link to="/my-submissions" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                        <span>📂 My Submissions</span>
                      </Link>
                    )}
                    <Link to="/my-access-requests" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                      <span>🔑 Access Requests</span>
                    </Link>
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
                    <Link to="/login" className="pe-mobile-nav-item" onClick={closeMobileMenu}>
                      <span>🔑 Sign In</span>
                    </Link>
                    <Link to="/signup" className="pe-mobile-nav-item pe-mobile-highlight" onClick={closeMobileMenu}>
                      <span>📝 Register as Student</span>
                    </Link>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

import { useState } from 'react';
import { Link } from '../../routes/router';
import { useRouter } from '../../routes/useRouter';

const SHOWCASE_3D_CARDS = [
  {
    posClass: 'pos-far-left',
    chip: 'QR-042',
    title: 'QR Registry Check',
    meta: 'Instant Status Audit',
    to: '/verify/qr/SMARTLAB-QR-042',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
      </svg>
    ),
  },
  {
    posClass: 'pos-left',
    chip: 'ENERGY',
    title: 'Smart Energy Predictor',
    meta: 'Edge Telemetry Archive',
    to: '/projects/smart-energy-predictor',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    ),
  },
  {
    posClass: 'pos-center',
    chip: 'APPROVED',
    title: 'IoT Environmental Node',
    meta: 'ECE Lab 402 • LoRaWAN',
    to: '/projects/iot-environmental-node',
    icon: (
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <rect x="9" y="9" width="6" height="6" />
        <line x1="9" y1="1" x2="9" y2="4" />
        <line x1="15" y1="1" x2="15" y2="4" />
        <line x1="9" y1="20" x2="9" y2="23" />
        <line x1="15" y1="20" x2="15" y2="23" />
        <line x1="20" y1="9" x2="23" y2="9" />
        <line x1="20" y1="14" x2="23" y2="14" />
        <line x1="1" y1="9" x2="4" y2="9" />
        <line x1="1" y1="14" x2="4" y2="14" />
      </svg>
    ),
  },
  {
    posClass: 'pos-right',
    chip: 'SYSTEMS',
    title: 'Campus Event Portal',
    meta: 'Verified Lab Stack',
    to: '/projects/campus-event-portal',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
    ),
  },
  {
    posClass: 'pos-far-right',
    chip: 'DEMO',
    title: 'Physical Tag Sandbox',
    meta: 'Security Boundary Demo',
    to: '/verify/demo-tag',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <polyline points="9 12 11 14 15 10" />
      </svg>
    ),
  },
];

/**
 * HeroSection Component - React Bits Pro Aesthetic with 3D Curved Showcase
 * Matches the crisp white background, right-side halftone dot wave,
 * bold black + violet gradient headline, pill CTAs, and interactive 3D browser frame.
 */
export default function HeroSection() {
  const { navigate } = useRouter();
  const [searchKeyword, setSearchKeyword] = useState('');

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const query = searchKeyword.trim();
    const projectsSection = document.getElementById('projects');
    if (projectsSection) {
      const repoInput = projectsSection.querySelector('input[type="text"]');
      if (repoInput) {
        repoInput.value = query;
        repoInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      projectsSection.scrollIntoView({ behavior: 'smooth' });
    } else {
      navigate('/#projects');
    }
  };

  return (
    <section className="pe-hero-section" aria-labelledby="pe-hero-heading">
      {/* Right-Side Purple Radial Halftone Dot Mesh */}
      <div className="rb-hero-dots-bg" aria-hidden="true" />
      <div className="rb-hero-glow-bg" aria-hidden="true" />

      <div className="container-page rb-hero-inner">
        {/* Top Hero Copy Block */}
        <div className="rb-hero-copy-block">
          <Link to="/verify/demo-tag" className="rb-hero-pill">
            <span className="rb-hero-pill-badge">New</span>
            <span>QR Registry &amp; Lab Verification →</span>
          </Link>

          <h1 id="pe-hero-heading" className="pe-hero-main-title">
            Impactful Labs. Verified{' '}
            <span className="rb-hero-gradient-word">forever</span>.
          </h1>

          <p className="pe-hero-sub-title">
            Peer-reviewed hardware prototypes, verified schematics, and instant QR-authenticated
            archives, crafted for engineering students and faculty evaluators.
          </p>

          <div className="rb-hero-actions-row">
            <Link to="/submit-project" className="rb-hero-btn-primary">
              Submit Project
            </Link>
            <a href="#projects" className="rb-hero-btn-secondary">
              <span>Browse Everything</span>
              <span aria-hidden="true">→</span>
            </a>
            <span className="rb-trust-tag">
              Trusted by 120+ lab prototypes
            </span>
          </div>
        </div>

        {/* Bottom Elevated Browser Frame with Interactive 3D Curved Card Arc */}
        <div className="rb-browser-frame" role="region" aria-label="Interactive 3D Lab Repository Preview">
          {/* Browser Chrome Header */}
          <div className="rb-browser-topbar">
            <div className="rb-browser-dots" aria-hidden="true">
              <span className="rb-browser-dot" />
              <span className="rb-browser-dot" />
              <span className="rb-browser-dot" />
            </div>
            <div className="rb-browser-url">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <span>ec-lab-pydz.vercel.app</span>
            </div>
            <div className="rb-browser-spacer" aria-hidden="true" />
          </div>

          {/* Browser Inner Stage with Ambient Halftone Side Edges & 3D Curved Fan */}
          <div className="rb-browser-stage">
            <div className="rb-browser-side-dots left" aria-hidden="true" />
            <div className="rb-browser-side-dots right" aria-hidden="true" />

            <div className="rb-stage-header">
              <h2 className="rb-stage-title">
                Bring your hardware prototypes to life with instant QR verification.
              </h2>
              <p className="rb-stage-subtitle">
                No manual paperwork required, just verified schematics and public audit records.
              </p>
            </div>

            {/* Search Capsule inside Showcase */}
            <form className="pe-search-form" onSubmit={handleSearchSubmit}>
              <div className="pe-search-capsule">
                <svg className="pe-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  type="text"
                  className="pe-search-input"
                  placeholder="Search verified labs, QR tags, IoT nodes..."
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                  aria-label="Search institutional repository"
                />
                <button type="submit" className="pe-btn-search">
                  Search
                </button>
              </div>
            </form>

            {/* 3D Perspective Curved Arc of Cards */}
            <div className="rb-3d-viewport">
              <div className="rb-3d-arc-track">
                {SHOWCASE_3D_CARDS.map((card) => (
                  <Link
                    key={card.title}
                    to={card.to}
                    className={`rb-3d-card ${card.posClass}`}
                    title={`${card.title} — ${card.meta}`}
                  >
                    <div className="rb-3d-card-top">
                      <span className="rb-3d-chip">{card.chip}</span>
                      <span className="rb-3d-status-dot" aria-hidden="true" />
                    </div>
                    <div className="rb-3d-card-visual" aria-hidden="true">
                      {card.icon}
                    </div>
                    <div>
                      <div className="rb-3d-card-title">{card.title}</div>
                      <div className="rb-3d-card-meta">{card.meta}</div>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

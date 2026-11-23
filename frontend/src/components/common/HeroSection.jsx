import { useState } from 'react';
import { Link } from '../../routes/router';
import { useRouter } from '../../routes/useRouter';

/**
 * HeroSection Component - Exact PharmEasy Diagnostics Template
 * Based on https://pharmeasy.in/diagnostics:
 * 1. Sky blue gradient background
 * 2. Big bold heading: "Earliest Slot: 1:00 PM, Today"
 * 3. Central rounded search capsule with teal "Search" button
 * 4. 4 quick-action cards row (All Tests, Packages, Physical Tag, Submit Project)
 * 5. "Book Lab Test Online with PharmEasy" 3 colorful promotional showcase banners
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

  const handleQuickFilter = (category) => {
    const projectsSection = document.getElementById('projects');
    if (projectsSection) {
      projectsSection.scrollIntoView({ behavior: 'smooth' });
      const buttons = projectsSection.querySelectorAll('button');
      for (const btn of buttons) {
        if (btn.textContent.trim().toLowerCase().includes(category.toLowerCase())) {
          btn.click();
          break;
        }
      }
    } else {
      navigate('/#projects');
    }
  };

  return (
    <section className="pe-hero-section" aria-labelledby="pe-hero-heading">
      {/* Sky Blue Ambient Gradient Area */}
      <div className="pe-hero-sky-backdrop">
        <div className="container-page pe-hero-container">
          {/* Main Hero Heading (PharmEasy Diagnostics exact title style) */}
          <div className="pe-hero-heading-block">
            <h1 id="pe-hero-heading" className="pe-hero-main-title">
              Earliest Slot: 1:00 PM, Today
            </h1>
            <p className="pe-hero-sub-title">
              Academic Session 2025–2026 • Verified Departmental Hardware Projects &amp; Anti-Cloning Tags
            </p>
          </div>

          {/* Central Rounded Search Capsule (PharmEasy Signature Search) */}
          <form className="pe-search-form" onSubmit={handleSearchSubmit}>
            <div className="pe-search-capsule">
              <svg className="pe-search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="text"
                className="pe-search-input"
                placeholder="Search for Tests/Packages/Labs, Hardware Tags, Projects..."
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                aria-label="Search institutional repository"
              />
              <button type="submit" className="pe-btn-search">
                Search
              </button>
            </div>
          </form>

          {/* 4 Quick Action Cards Row (Exact PharmEasy 4-Card Navigation) */}
          <div className="pe-quick-cards-grid" role="navigation" aria-label="Quick Category Access">
            {/* Card 1: All Tests -> All Projects */}
            <button
              type="button"
              className="pe-quick-card"
              onClick={() => handleQuickFilter('All')}
              title="Explore all department projects"
            >
              <div className="pe-card-icon-box pe-icon-teal">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M10 2v7.31L4.14 19.34A2 2 0 0 0 5.86 22h12.28a2 2 0 0 0 1.72-2.66L14 9.31V2" />
                  <path d="M8.5 2h7" />
                  <path d="M7 16h10" />
                </svg>
              </div>
              <span className="pe-quick-card-text">All Projects</span>
            </button>

            {/* Card 2: Fever Package -> IoT & Embedded Package */}
            <button
              type="button"
              className="pe-quick-card"
              onClick={() => handleQuickFilter('Embedded')}
              title="Filter by IoT and Embedded packages"
            >
              <div className="pe-card-icon-box pe-icon-purple">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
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
              </div>
              <span className="pe-quick-card-text">IoT &amp; Embedded</span>
            </button>

            {/* Card 3: Order on Call -> Verify Physical Tag */}
            <Link
              to="/verify/demo-tag"
              className="pe-quick-card"
              title="Verify physical workbench QR / NFC tag"
            >
              <div className="pe-card-icon-box pe-icon-blue">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <rect x="3" y="3" width="7" height="7" />
                  <rect x="14" y="3" width="7" height="7" />
                  <rect x="3" y="14" width="7" height="7" />
                  <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
                </svg>
              </div>
              <span className="pe-quick-card-text">Verify Tag</span>
            </Link>

            {/* Card 4: Scan Prescription -> Submit Thesis Project */}
            <Link
              to="/submit-project"
              className="pe-quick-card"
              title="Submit thesis schematics and prototype"
            >
              <div className="pe-card-icon-box pe-icon-amber">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="12" y1="18" x2="12" y2="12" />
                  <line x1="9" y1="15" x2="15" y2="15" />
                </svg>
              </div>
              <span className="pe-quick-card-text">Submit Project</span>
            </Link>
          </div>
        </div>
      </div>

      {/* =========================================================================
          "Book Lab Test Online with PharmEasy" 3 Promotional Showcase Banners
          ========================================================================= */}
      <div className="pe-banners-wrapper">
        <div className="container-page">
          <h2 className="pe-section-title">
            Book Lab Test Online with SMART LAB
          </h2>

          <div className="pe-banners-grid">
            {/* Banner 1: Teal Photo Card (Lab Test Examination Style) */}
            <div className="pe-banner-card pe-banner-teal">
              <div className="pe-banner-content">
                <span className="pe-banner-badge">LAB TEST</span>
                <h3 className="pe-banner-heading">
                  Student Thesis Prototypes &amp; BOMs
                </h3>
                <p className="pe-banner-desc">
                  Explore verified undergraduate &amp; postgraduate engineering prototypes with KiCad/Altium fabrication archives.
                </p>
                <a href="#projects" className="pe-btn-banner pe-btn-teal-light">
                  BOOK NOW
                </a>
              </div>
              <div className="pe-banner-art pe-art-lab" aria-hidden="true">
                <div className="pe-art-circle">
                  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#10847e" strokeWidth="1.8">
                    <path d="M10 2v7.31L4.14 19.34A2 2 0 0 0 5.86 22h12.28a2 2 0 0 0 1.72-2.66L14 9.31V2" />
                    <line x1="8" y1="2" x2="16" y2="2" />
                  </svg>
                </div>
              </div>
            </div>

            {/* Banner 2: Festive Golden-Maroon Card (Buy 1 Get 1 Free Style) */}
            <div className="pe-banner-card pe-banner-maroon">
              <div className="pe-banner-content">
                <span className="pe-pocket-tag">POCKET EASY+ DAYS</span>
                <div className="pe-maroon-offer-text">
                  Get rewarded for prioritizing academic excellence
                </div>
                <h3 className="pe-maroon-big-title">
                  AICTE &amp; IEEE RECOGNIZED
                </h3>
                <div className="pe-maroon-sub">
                  Free student submission with instant laser-etched QR badge
                </div>
                <Link to="/submit-project" className="pe-btn-banner pe-btn-gold">
                  BOOK NOW
                </Link>
              </div>
              <div className="pe-banner-art pe-art-gold" aria-hidden="true">
                <div className="pe-gold-coin">
                  <svg width="44" height="44" viewBox="0 0 24 24" fill="#ffba00">
                    <circle cx="12" cy="12" r="10" />
                    <polygon points="12 6 15 11 20 11 16 15 18 20 12 17 6 20 8 15 4 11 9 11 12 6" fill="#7a1c28" />
                  </svg>
                </div>
              </div>
            </div>

            {/* Banner 3: Deep Blue Card (Fasting Tootegi On Time! Style) */}
            <div className="pe-banner-card pe-banner-navy">
              <div className="pe-banner-content">
                <h3 className="pe-navy-title">
                  Verification Tootegi On Time!
                </h3>
                <p className="pe-navy-sub">
                  With <strong>&lt;15ms On-Time</strong> Cryptographic Physical Tag Resolution Or <strong>FREE</strong> Access Test
                </p>
                <Link to="/verify/demo-tag" className="pe-btn-banner pe-btn-blue">
                  Book Now
                </Link>
              </div>
              <div className="pe-banner-art pe-art-radar" aria-hidden="true">
                <div className="pe-radar-circle">
                  <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" strokeWidth="2">
                    <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2z" />
                    <path d="M12 6a6 6 0 1 0 6 6 6 6 0 0 0-6-6z" />
                    <circle cx="12" cy="12" r="2" />
                  </svg>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

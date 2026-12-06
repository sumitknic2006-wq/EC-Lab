import { useState, useEffect, useRef } from 'react';
import { Link } from '../../routes/router';
import { useRouter } from '../../routes/useRouter';
import InteractiveDotField3D from './InteractiveDotField3D';

const SHOWCASE_3D_CARDS = [
  {
    chip: 'QR-042',
    title: 'QR Registry Check',
    meta: 'Live Audit',
    to: '/verify/qr/SMARTLAB-QR-042',
    icon: (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <path d="M14 14h3v3h-3zM17 17h4v4h-4zM14 20h3v1h-3z" />
      </svg>
    ),
  },
  {
    chip: 'ENERGY',
    title: 'Smart Energy Predictor',
    meta: 'Edge AI',
    to: '/projects/smart-energy-predictor',
    icon: (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    ),
  },
  {
    chip: 'APPROVED',
    title: 'IoT Environmental Node',
    meta: 'ECE Lab 402',
    to: '/projects/iot-environmental-node',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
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
    chip: 'SYSTEMS',
    title: 'Campus Event Portal',
    meta: 'Verified Stack',
    to: '/projects/campus-event-portal',
    icon: (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
    ),
  },
  {
    chip: 'DEMO',
    title: 'Physical Tag Sandbox',
    meta: 'QR Demo',
    to: '/verify/demo-tag',
    icon: (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <polyline points="9 12 11 14 15 10" />
      </svg>
    ),
  },
  {
    chip: 'BADGE',
    title: 'Printable QR Badge',
    meta: 'A4 Certificate',
    to: '/verify/qr/SMARTLAB-QR-042',
    icon: (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    ),
  },
];

const ORBIT_NODES = ['IoT', 'PCB', 'QR', 'VLSI', 'RF', 'ARM', 'FPGA', 'ESP', 'CAN', 'DSP'];

/**
 * HeroSection Component
 * Features a live continuous 3D dot-wave canvas that transforms on cursor movement,
 * 3D tilted showcase frame, rotating 3D cylindrical carousel, and concise minimal copy.
 */
export default function HeroSection() {
  const { navigate } = useRouter();
  const [searchKeyword, setSearchKeyword] = useState('');
  const [phaseAngle, setPhaseAngle] = useState(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState(true);
  const [isHoveringStage, setIsHoveringStage] = useState(false);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });

  const heroRef = useRef(null);
  const mousePosRef = useRef({ x: 0, y: 0, inside: false });
  const stageScrollRef = useRef(null);
  const scrollDirectionRef = useRef(1);

  const handleHeroMouseMove = (e) => {
    const el = heroRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    mousePosRef.current = { x, y, inside: true };

    const nx = (x / rect.width - 0.5) * 2;
    const ny = (y / rect.height - 0.5) * 2;
    setTilt({
      rx: Number((-ny * 3.2).toFixed(2)),
      ry: Number((nx * 4.0).toFixed(2)),
    });
  };

  const handleHeroMouseLeave = () => {
    mousePosRef.current = { ...mousePosRef.current, inside: false };
    setTilt({ rx: 0, ry: 0 });
  };

  // Continuous 3D cylindrical rotation + smooth showcase tour
  useEffect(() => {
    let animId;
    let lastTime = performance.now();
    const startTime = lastTime;

    const tick = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      if (isAutoPlaying && !isHoveringStage) {
        setPhaseAngle((prev) => (prev + dt * 20) % 360);

        const elapsed = now - startTime;
        const el = stageScrollRef.current;
        if (el && elapsed > 2000) {
          const maxScroll = el.scrollHeight - el.clientHeight;
          if (maxScroll > 20) {
            const nextTop = el.scrollTop + scrollDirectionRef.current * dt * 44;
            if (nextTop >= maxScroll) {
              el.scrollTop = maxScroll;
              scrollDirectionRef.current = -1;
            } else if (nextTop <= 0) {
              el.scrollTop = 0;
              scrollDirectionRef.current = 1;
            } else {
              el.scrollTop = nextTop;
            }
          }
        }
      }

      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [isAutoPlaying, isHoveringStage]);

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

  const count = SHOWCASE_3D_CARDS.length;

  return (
    <section
      ref={heroRef}
      className="pe-hero-section"
      aria-labelledby="pe-hero-heading"
      onMouseMove={handleHeroMouseMove}
      onMouseLeave={handleHeroMouseLeave}
    >
      {/* Continuous 3D Wave & Cursor-Reactive Dot Matrix Canvas */}
      <InteractiveDotField3D mousePosRef={mousePosRef} />
      <div className="rb-hero-glow-bg" aria-hidden="true" />

      <div className="container-page rb-hero-inner">
        {/* Minimal Hero Copy */}
        <div className="rb-hero-copy-block">
          <Link to="/verify/demo-tag" className="rb-hero-pill">
            <span className="rb-hero-pill-badge">New</span>
            <span>QR Verification →</span>
          </Link>

          <h1 id="pe-hero-heading" className="pe-hero-main-title">
            Impactful Labs. Verified{' '}
            <span className="rb-hero-gradient-word">forever</span>.
          </h1>

          <p className="pe-hero-sub-title">
            Verified academic hardware prototypes and QR archives.
          </p>

          <div className="rb-hero-actions-row">
            <Link to="/submit-project" className="rb-hero-btn-primary">
              Submit Project
            </Link>
            <a href="#projects" className="rb-hero-btn-secondary">
              <span>Browse Projects</span>
              <span aria-hidden="true">→</span>
            </a>
            <span className="rb-trust-tag">
              120+ Verified Projects
            </span>
          </div>
        </div>

        {/* 3D Tilted Interactive Browser Showcase Frame */}
        <div className="rb-browser-frame-3d">
          <div
            className="rb-browser-frame"
            role="region"
            aria-label="Interactive 3D Lab Repository Showcase"
            style={{
              transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
            }}
            onMouseEnter={() => setIsHoveringStage(true)}
            onMouseLeave={() => setIsHoveringStage(false)}
          >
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
              <div className="rb-browser-controls">
                <button
                  type="button"
                  className="rb-showcase-toggle"
                  onClick={() => setIsAutoPlaying((prev) => !prev)}
                  aria-label={isAutoPlaying ? 'Pause 3D showcase tour' : 'Play 3D showcase tour'}
                >
                  {isAutoPlaying ? 'Pause' : 'Play'}
                </button>
              </div>
            </div>

            {/* Scrollable Animated Stage */}
            <div className="rb-browser-stage" ref={stageScrollRef}>
              <div className="rb-browser-stage-inner">
                <div className="rb-browser-side-dots left" aria-hidden="true" />
                <div className="rb-browser-side-dots right" aria-hidden="true" />

                {/* Scene 1: 3D Liquid Orb + Search + 3D Cylindrical Carousel */}
                <div className="rb-3d-orb-wrap" aria-hidden="true">
                  <div
                    className="rb-3d-liquid-orb"
                    style={{
                      transform: `rotateX(${(tilt.rx * 2.5).toFixed(1)}deg) rotateY(${(tilt.ry * 2.5).toFixed(1)}deg)`,
                    }}
                  />
                </div>

                <div className="rb-stage-header">
                  <h2 className="rb-stage-title">
                    Transform Lab Ideas Into Verified Reality
                  </h2>
                </div>

                <form className="pe-search-form" onSubmit={handleSearchSubmit}>
                  <div className="pe-search-capsule">
                    <svg className="pe-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <input
                      type="text"
                      className="pe-search-input"
                      placeholder="Search labs, QR tags, IoT nodes..."
                      value={searchKeyword}
                      onChange={(e) => setSearchKeyword(e.target.value)}
                      aria-label="Search institutional repository"
                    />
                    <button type="submit" className="pe-btn-search">
                      Search
                    </button>
                  </div>
                </form>

                {/* Rotating 3D Curved Cylindrical Carousel */}
                <div className="rb-3d-viewport">
                  <div className="rb-3d-cylinder-stage">
                    {SHOWCASE_3D_CARDS.map((card, index) => {
                      const degOffset = ((index * (360 / count) + phaseAngle) % 360);
                      const normalized = degOffset > 180 ? degOffset - 360 : degOffset;
                      const rad = (normalized * Math.PI) / 180;

                      const radiusX = 340;
                      const depthZ = 140;
                      const tx = Math.sin(rad) * radiusX;
                      const tz = (Math.cos(rad) - 1) * depthZ;
                      const rotY = -normalized * 0.42;
                      const visibilityOpacity = Math.max(0, Math.cos(rad) * 0.85 + 0.2);
                      const scale = 0.84 + 0.2 * ((Math.cos(rad) + 1) / 2);
                      const zIndex = Math.round((Math.cos(rad) + 1) * 10);

                      return (
                        <Link
                          key={card.title}
                          to={card.to}
                          className="rb-3d-card"
                          style={{
                            transform: `translate3d(${tx.toFixed(1)}px, 0px, ${tz.toFixed(1)}px) rotateY(${rotY.toFixed(1)}deg) scale(${scale.toFixed(3)})`,
                            opacity: visibilityOpacity.toFixed(2),
                            zIndex,
                            pointerEvents: visibilityOpacity > 0.25 ? 'auto' : 'none',
                          }}
                          title={card.title}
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
                      );
                    })}
                  </div>
                </div>

                {/* Scene 2: Concise 3D Bento Grid */}
                <div className="rb-bento-grid">
                  <div className="rb-bento-card rb-bento-telemetry">
                    <div>
                      <span className="rb-3d-chip" style={{ marginBottom: '0.65rem', display: 'inline-block' }}>
                        LIVE TELEMETRY
                      </span>
                      <h3 className="rb-bento-title">Verified at Lab Speed</h3>
                    </div>
                    <div className="rb-bento-metrics">
                      <div className="rb-mini-metric">
                        <div className="rb-mini-metric-val">99.4%</div>
                        <div className="rb-mini-metric-lbl">Accuracy</div>
                      </div>
                      <div className="rb-mini-metric">
                        <div className="rb-mini-metric-val">&lt;15ms</div>
                        <div className="rb-mini-metric-lbl">QR Lookup</div>
                      </div>
                      <div className="rb-mini-metric">
                        <div className="rb-mini-metric-val">120+</div>
                        <div className="rb-mini-metric-lbl">Projects</div>
                      </div>
                      <div className="rb-mini-metric">
                        <div className="rb-mini-metric-val">100%</div>
                        <div className="rb-mini-metric-lbl">Isolated</div>
                      </div>
                    </div>
                  </div>

                  <div className="rb-bento-right-col">
                    <div className="rb-bento-card">
                      <div className="rb-orbit-dots-grid" aria-hidden="true">
                        {ORBIT_NODES.map((node) => (
                          <span key={node} className="rb-orbit-node">
                            {node}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="rb-bento-card">
                      <h3 className="rb-bento-title">Instant QR Verification</h3>
                      <Link
                        to="/verify/demo-tag"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          color: '#6d28d9',
                          textDecoration: 'none',
                        }}
                      >
                        Launch Demo →
                      </Link>
                    </div>
                  </div>
                </div>

                {/* Scene 3: Iridescent Mesh Gradient Banner */}
                <div className="rb-mesh-gradient-banner">
                  <h3 className="rb-mesh-banner-title">
                    Verify what matters, archive without limits.
                  </h3>
                  <Link to="/verify/qr/SMARTLAB-QR-042" className="rb-mesh-banner-cta">
                    <span>Inspect QR Record</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

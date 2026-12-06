import ScrollUnfold from './ScrollUnfold';

/**
 * TheWorkflowSection
 * Concise 2-column workflow overview from prototype submission to QR verification.
 */
export default function TheWorkflowSection() {
  return (
    <section id="workflow" className="workflow-section" aria-labelledby="workflow-title">
      <div className="container-page">
        <ScrollUnfold variant="section">
          <div className="workflow-layout-grid">
            {/* Left Column */}
            <div className="workflow-left">
              <div
                style={{
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: 'var(--accent-blue)',
                  letterSpacing: '0.04em',
                  marginBottom: '0.75rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
              >
                <span>•</span> Workflow
              </div>

              <h2 id="workflow-title" className="workflow-main-title">
                From prototype to{' '}
                <span className="gradient-text">verified archive.</span>
              </h2>

              <a
                href="#projects"
                className="btn-primary"
                style={{
                  padding: '0.65rem 1.4rem',
                  fontSize: '0.88rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  marginBottom: '2rem',
                }}
              >
                Explore Projects →
              </a>

              <ScrollUnfold variant="card" delay={90}>
                <div className="workflow-card-preview">
                  <div className="workflow-preview-node">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          background: 'rgba(16, 185, 129, 0.12)',
                          color: '#10b981',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                        }}
                      >
                        ✓
                      </div>
                      <div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          Schematics Indexed
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        color: '#6d28d9',
                        background: 'rgba(109, 40, 217, 0.08)',
                        padding: '0.2rem 0.5rem',
                        borderRadius: 'var(--radius-full)',
                      }}
                    >
                      SYNCED
                    </span>
                  </div>

                  <div className="workflow-preview-node">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          background: 'rgba(109, 40, 217, 0.12)',
                          color: '#6d28d9',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                        }}
                      >
                        ⚡
                      </div>
                      <div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          Faculty Approval
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        color: '#10b981',
                        background: 'rgba(16, 185, 129, 0.1)',
                        padding: '0.2rem 0.5rem',
                        borderRadius: 'var(--radius-full)',
                      }}
                    >
                      VERIFIED
                    </span>
                  </div>
                </div>
              </ScrollUnfold>
            </div>

            {/* Right Column: 3 Concise Feature Cards */}
            <div className="workflow-right-stack">
              <ScrollUnfold variant="card" delay={60}>
                <div className="workflow-feature-box">
                  <div className="feature-box-icon">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                    </svg>
                  </div>
                  <h3 className="feature-box-title">Discover Projects</h3>
                  <p className="feature-box-desc">
                    Search verified hardware projects across Embedded Systems, IoT, Robotics, and VLSI.
                  </p>
                </div>
              </ScrollUnfold>

              <ScrollUnfold variant="card" delay={140}>
                <div className="workflow-feature-box">
                  <div className="feature-box-icon">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <ellipse cx="12" cy="5" rx="9" ry="3" />
                      <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
                      <path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" />
                    </svg>
                  </div>
                  <h3 className="feature-box-title">Protected Schematics</h3>
                  <p className="feature-box-desc">
                    Private fabrication files remain isolated with faculty-approved access control.
                  </p>
                </div>
              </ScrollUnfold>

              <ScrollUnfold variant="card" delay={220}>
                <div className="workflow-feature-box">
                  <div className="feature-box-icon">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect width="18" height="18" x="3" y="3" rx="2" />
                      <path d="M7 7h.01M17 7h.01M7 17h.01M17 17h.01" />
                    </svg>
                  </div>
                  <h3 className="feature-box-title">Instant QR Verification</h3>
                  <p className="feature-box-desc">
                    Scan any physical lab badge to verify authentic project records in real time.
                  </p>
                </div>
              </ScrollUnfold>
            </div>
          </div>
        </ScrollUnfold>
      </div>
    </section>
  );
}

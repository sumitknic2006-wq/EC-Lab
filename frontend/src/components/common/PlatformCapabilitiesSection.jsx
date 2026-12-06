import ScrollUnfold from './ScrollUnfold';

/**
 * PlatformCapabilitiesSection
 * Concise platform capabilities grid without redundant marketing copy.
 */
export default function PlatformCapabilitiesSection() {
  return (
    <section id="capabilities" className="capabilities-section" aria-labelledby="capabilities-title">
      <div className="container-page" style={{ textAlign: 'center' }}>
        <ScrollUnfold variant="section">
          <div
            style={{
              fontSize: '0.82rem',
              fontWeight: 700,
              color: 'var(--accent-blue)',
              letterSpacing: '0.04em',
              marginBottom: '0.75rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
            }}
          >
            <span>•</span> Capabilities
          </div>

          <h2 id="capabilities-title" className="capabilities-main-title">
            One platform.{' '}
            <span className="gradient-text">Complete lab verification.</span>
          </h2>

          <div className="capabilities-grid-top">
            <ScrollUnfold variant="card" delay={60}>
              <div className="capability-card">
                <h3 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', margin: '0 0 0.45rem 0' }}>
                  Project Discovery
                </h3>
                <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                  Filter by department, hardware stack, and verified status.
                </p>

                <div className="capability-mockup-area">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Registry Status</span>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--accent-blue)', background: 'rgba(109, 40, 217, 0.09)', padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)' }}>
                      APPROVED &amp; INDEXED
                    </span>
                  </div>
                </div>
              </div>
            </ScrollUnfold>

            <ScrollUnfold variant="card" delay={140}>
              <div className="capability-card">
                <h3 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', margin: '0 0 0.45rem 0' }}>
                  Hardware &amp; Pinout Archive
                </h3>
                <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                  Structured BOM, flowcharts, and lab validation records.
                </p>

                <div className="capability-mockup-area">
                  <div style={{ background: '#ffffff', border: '1px solid var(--border-medium)', borderRadius: 'var(--radius-sm)', padding: '0.75rem', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: '#6d28d9' }}>
                    &gt; Node: ESP32-S3 + SX1262 LoRa <br />
                    &gt; Record: SMARTLAB-QR-042
                  </div>
                </div>
              </div>
            </ScrollUnfold>
          </div>
        </ScrollUnfold>
      </div>
    </section>
  );
}

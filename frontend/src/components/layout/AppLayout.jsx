import Header from './Header';
import Footer from './Footer';
import { useAuth } from '../../context/useAuth';

/**
 * Shared layout foundation providing top navigation, cold-start availability notice,
 * responsive main container, and academic institutional footer.
 */
export default function AppLayout({ children }) {
  const { authError, retryingAuth, retryConnection } = useAuth();

  return (
    <div className="app-layout-wrapper">
      <Header />
      {authError && (
        <div className="service-status-banner" role="status" aria-live="polite">
          <div className="service-status-inner">
            <span className="service-status-text">{authError}</span>
            <button
              type="button"
              className="service-status-retry-btn"
              onClick={retryConnection}
              disabled={retryingAuth}
            >
              {retryingAuth ? 'Retrying...' : 'Retry Connection'}
            </button>
          </div>
        </div>
      )}
      <main className="app-layout-main">
        {children}
      </main>
      <Footer />
    </div>
  );
}

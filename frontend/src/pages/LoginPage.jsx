import { useState } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';

export default function LoginPage() {
  const { login, isAuthenticated } = useAuth();
  const { navigate } = useRouter();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // If already authenticated, redirect to profile
  if (isAuthenticated) {
    navigate('/profile', { replace: true });
    return null;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage('');

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMessage('Please enter your academic email address.');
      return;
    }

    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setLoading(true);
    try {
      await login({
        email: cleanEmail,
        password,
      });
      navigate('/profile');
    } catch (err) {
      setErrorMessage(err.message || 'Authentication failed. Please verify your credentials.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ms-auth-wrapper">
      <div className="ms-auth-card">
        {/* Centered Brand Logo matching Front Page */}
        <div className="ms-brand-header">
          <span className="rb-brand-mark" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="12" cy="12" r="2.2" fill="currentColor" />
              <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(30 12 12)" />
              <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(-30 12 12)" />
              <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(90 12 12)" />
            </svg>
          </span>
          <span className="ms-brand-title">
            SMART <span className="ms-brand-accent">LAB</span>
          </span>
        </div>

        {/* Headings */}
        <h1 className="ms-card-title">Sign in</h1>
        <p className="ms-card-subtitle">
          to continue to SMART LAB Academic Repository
        </p>

        {errorMessage && (
          <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '1.25rem' }}>
            {errorMessage}
          </div>
        )}

        <form className="ms-form" onSubmit={handleSubmit} noValidate>
          {/* Microsoft Floating Label Email Field */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="login-email">
                Academic Email
              </label>
              <input
                id="login-email"
                type="email"
                className="ms-field-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex.rivera@eclab.edu"
                autoComplete="email"
                required
                disabled={loading}
              />
            </div>
          </div>

          {/* Microsoft Floating Label Password Field */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="login-password">
                Password
              </label>
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                className="ms-field-input ms-has-toggle"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                autoComplete="current-password"
                required
                disabled={loading}
              />
              <button
                type="button"
                className="ms-toggle-btn"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                tabIndex={0}
              >
                {showPassword ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="ms-primary-btn"
            disabled={loading}
          >
            {loading ? 'Authenticating...' : 'Sign in'}
          </button>
        </form>

        <div className="ms-helper-row">
          Don&apos;t have an account?{' '}
          <Link to="/signup" className="ms-link">
            Register as Student
          </Link>
        </div>
      </div>

      {/* Microsoft-style Page Footer */}
      <div className="ms-page-footer">
        <div className="ms-footer-links">
          <Link to="/#workflow" className="ms-footer-link">Institutional Access</Link>
          <span className="ms-footer-dot">•</span>
          <Link to="/#capabilities" className="ms-footer-link">Terms of Use</Link>
          <span className="ms-footer-dot">•</span>
          <Link to="/#projects" className="ms-footer-link">Privacy &amp; Security</Link>
        </div>
        <p className="ms-footer-disclaimer">
          Use private browsing if this is not your personal laboratory workstation.
        </p>
      </div>
    </div>
  );
}

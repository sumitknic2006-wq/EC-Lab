import { useState } from 'react';
import { Link } from '../routes/router';
import { useRouter } from '../routes/useRouter';
import { useAuth } from '../context/useAuth';

export default function SignupPage() {
  const { signup, isAuthenticated } = useAuth();
  const { navigate } = useRouter();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [department, setDepartment] = useState('Electronics & Communication Engineering');
  const [rollNumber, setRollNumber] = useState('');

  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // If already authenticated, redirect to profile
  if (isAuthenticated) {
    navigate('/profile', { replace: true });
    return null;
  }

  const validateForm = () => {
    if (!name.trim() || name.trim().length < 2 || name.trim().length > 100) {
      return 'Full Name must be between 2 and 100 characters.';
    }

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!email.trim() || !emailRegex.test(email.trim().toLowerCase())) {
      return 'Please provide a valid academic email address.';
    }

    if (!password || password.length < 8 || password.length > 128) {
      return 'Password must be between 8 and 128 characters long.';
    }

    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasNumber = /[0-9]/.test(password);

    if (!hasUpper || !hasLower || !hasNumber) {
      return 'Password must include at least one uppercase letter, one lowercase letter, and one number.';
    }

    if (password !== confirmPassword) {
      return 'Passwords do not match.';
    }

    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage('');

    const validationError = validateForm();
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    setLoading(true);
    try {
      await signup({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        password,
        department: department.trim(),
        rollNumber: rollNumber.trim() ? rollNumber.trim().toUpperCase() : undefined,
      });
      navigate('/profile');
    } catch (err) {
      setErrorMessage(err.message || 'Registration failed. Please check the provided information.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ms-auth-wrapper">
      <div className="ms-auth-card ms-signup-card">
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
        <h1 className="ms-card-title">Create your SMART LAB account</h1>
        <p className="ms-card-subtitle">
          Enter your student details to register.
        </p>

        {errorMessage && (
          <div className="auth-alert auth-alert-error" role="alert" style={{ marginBottom: '1.25rem' }}>
            {errorMessage}
          </div>
        )}

        <form className="ms-form" onSubmit={handleSubmit} noValidate>
          {/* Full Name */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-name">
                Full Name *
              </label>
              <input
                id="signup-name"
                type="text"
                className="ms-field-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex Rivera"
                autoComplete="name"
                required
                disabled={loading}
              />
            </div>
          </div>

          {/* Academic Email */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-email">
                Academic Email *
              </label>
              <input
                id="signup-email"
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

          {/* Department */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-department">
                Department
              </label>
              <input
                id="signup-department"
                type="text"
                className="ms-field-input"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                placeholder="Electronics & Communication Engineering"
                disabled={loading}
              />
            </div>
          </div>

          {/* Student Roll Number */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-roll">
                Student Roll / Enrollment (Optional)
              </label>
              <input
                id="signup-roll"
                type="text"
                className="ms-field-input"
                value={rollNumber}
                onChange={(e) => setRollNumber(e.target.value)}
                placeholder="ECE2026-042"
                autoComplete="off"
                disabled={loading}
              />
            </div>
          </div>

          {/* Password */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-password">
                Password *
              </label>
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                className="ms-field-input ms-has-toggle"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                autoComplete="new-password"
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
            <div className="ms-field-hint">
              8–128 characters, at least 1 uppercase, 1 lowercase, and 1 digit
            </div>
          </div>

          {/* Confirm Password */}
          <div className="ms-field-group">
            <div className="ms-field-wrap">
              <label className="ms-field-label" htmlFor="signup-confirm-password">
                Confirm Password *
              </label>
              <input
                id="signup-confirm-password"
                type={showPassword ? 'text' : 'password'}
                className="ms-field-input"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••••••"
                autoComplete="new-password"
                required
                disabled={loading}
              />
            </div>
          </div>

          <button
            type="submit"
            className="ms-primary-btn"
            disabled={loading}
          >
            {loading ? 'Registering Account...' : 'Create account'}
          </button>
        </form>

        <div className="ms-helper-row">
          Already have an account?{' '}
          <Link to="/login" className="ms-link">
            Sign in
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

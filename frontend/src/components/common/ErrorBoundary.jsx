import { Component } from 'react';

/**
 * Top-level / route-level React ErrorBoundary.
 * Catches unexpected rendering and lifecycle failures, logs sanitized non-sensitive summaries,
 * and presents a safe user-friendly fallback UI with recovery controls.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
    };
    this.handleRetry = this.handleRetry.bind(this);
    this.handleReload = this.handleReload.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    const errorName =
      error && typeof error.name === 'string' && error.name.trim() ? error.name.trim() : 'RenderError';
    const errorMessage =
      error && typeof error.message === 'string' && error.message.trim()
        ? error.message.trim().slice(0, 200)
        : 'Unexpected UI rendering failure';

    console.error('Application render error:', errorName, errorMessage);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
      this.resetBoundaryState();
    }
  }

  resetBoundaryState() {
    this.setState({ hasError: false });
  }

  handleRetry() {
    this.resetBoundaryState();
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
  }

  handleReload() {
    if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (typeof this.props.fallback === 'function') {
      return this.props.fallback({
        retry: this.handleRetry,
        reload: this.handleReload,
      });
    }

    return (
      <section className="error-boundary-shell" role="alert" aria-live="assertive">
        <div className="error-boundary-card">
          <div className="error-boundary-badge" aria-hidden="true">
            Service Notice
          </div>
          <h1 className="error-boundary-title">Something went wrong</h1>
          <p className="error-boundary-description">
            We encountered an unexpected display issue while loading this section. Your session and
            repository data remain safe.
          </p>
          <div className="error-boundary-actions">
            <button
              type="button"
              className="btn-primary error-boundary-retry-btn"
              onClick={this.handleRetry}
            >
              Try Again
            </button>
            <button
              type="button"
              className="btn-secondary error-boundary-reload-btn"
              onClick={this.handleReload}
            >
              Reload Page
            </button>
          </div>
        </div>
      </section>
    );
  }
}

/**
 * Layout-stable loading indicator displayed while lazy-loaded route bundles download.
 */
export default function RouteLoadingFallback() {
  return (
    <div className="route-loading-fallback" role="status" aria-live="polite" aria-label="Loading page">
      <div className="route-loading-spinner" aria-hidden="true" />
      <p className="route-loading-text">Loading view...</p>
    </div>
  );
}

import { lazy, Suspense } from 'react';
import { RouterProvider } from './routes/router';
import { useRouter } from './routes/useRouter';
import { AuthProvider } from './context/AuthProvider';
import AppLayout from './components/layout/AppLayout';
import ErrorBoundary from './components/common/ErrorBoundary';
import RouteLoadingFallback from './components/common/RouteLoadingFallback';
import HeroSection from './components/common/HeroSection';
import TheWorkflowSection from './components/common/TheWorkflowSection';
import PlatformCapabilitiesSection from './components/common/PlatformCapabilitiesSection';
import ProjectRepositorySection from './components/projects/ProjectRepositorySection';
import NotFoundPage from './pages/NotFoundPage';

// Route-level code splitting for secondary and heavy portal views
const ProjectOverviewPage = lazy(() => import('./pages/ProjectOverviewPage'));
const ProjectVerificationPage = lazy(() => import('./pages/ProjectVerificationPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const SignupPage = lazy(() => import('./pages/SignupPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const SubmitProjectPage = lazy(() => import('./pages/SubmitProjectPage'));
const MySubmissionsPage = lazy(() => import('./pages/MySubmissionsPage'));
const ReviewDashboardPage = lazy(() => import('./pages/ReviewDashboardPage'));
const MyAccessRequestsPage = lazy(() => import('./pages/MyAccessRequestsPage'));
const AccessManagementPage = lazy(() => import('./pages/AccessManagementPage'));
const AdminFacultyPage = lazy(() => import('./pages/AdminFacultyPage'));

/**
 * AppContent
 * Routes between the central repository landing page, dedicated
 * public project overview pages (/projects/:slug), physical tag verification
 * demonstration (/verify/demo-tag), authentication screens (/login, /signup),
 * authenticated student portal (/profile), student project submission form (/submit-project),
 * student submissions dashboard (/my-submissions), faculty review dashboard (/review-dashboard),
 * and fallback 404.
 */
function AppContent() {
  const { currentPath } = useRouter();

  // Authentication screens
  if (currentPath === '/login' || currentPath === '/login/') {
    return <LoginPage />;
  }

  if (currentPath === '/signup' || currentPath === '/signup/') {
    return <SignupPage />;
  }

  // Student project submission portal
  if (currentPath === '/submit-project' || currentPath === '/submit-project/') {
    return <SubmitProjectPage />;
  }

  // Student submissions dashboard
  if (currentPath === '/my-submissions' || currentPath === '/my-submissions/') {
    return <MySubmissionsPage />;
  }

  // Faculty and administrator review dashboard
  if (currentPath === '/review-dashboard' || currentPath === '/review-dashboard/') {
    return <ReviewDashboardPage />;
  }

  // Student private document access requests dashboard
  if (currentPath === '/my-access-requests' || currentPath === '/my-access-requests/') {
    return <MyAccessRequestsPage />;
  }

  // Faculty and administrator access requests review queue
  if (currentPath === '/access-requests' || currentPath === '/access-requests/') {
    return <AccessManagementPage />;
  }

  // Administrator Faculty Management portal
  if (currentPath === '/admin/faculty' || currentPath === '/admin/faculty/') {
    return <AdminFacultyPage />;
  }

  // Authenticated student profile view
  if (currentPath === '/profile' || currentPath === '/profile/') {
    return <ProfilePage />;
  }

  // Match /verify/qr/:identifier
  const qrMatch = currentPath.match(/^\/verify\/qr\/([^/]+)\/?$/);
  if (qrMatch) {
    const identifier = decodeURIComponent(qrMatch[1]);
    return <ProjectVerificationPage identifier={identifier} mode="qr" />;
  }

  // Match /verify or /verify/demo-tag
  if (currentPath === '/verify' || currentPath.startsWith('/verify/')) {
    return <ProjectVerificationPage mode="demo" />;
  }

  // Match /projects/:slug
  const projectMatch = currentPath.match(/^\/projects\/([^/]+)\/?$/);
  if (projectMatch) {
    const slug = projectMatch[1];
    return <ProjectOverviewPage slug={slug} />;
  }

  // Home / landing page
  if (currentPath === '/' || currentPath === '') {
    return (
      <>
        <HeroSection />
        <TheWorkflowSection />
        <PlatformCapabilitiesSection />
        <ProjectRepositorySection />
      </>
    );
  }

  // Unmatched route fallback
  return <NotFoundPage currentPath={currentPath} />;
}

function GuardedRoutes() {
  const { currentPath } = useRouter();
  return (
    <ErrorBoundary resetKey={currentPath}>
      <Suspense fallback={<RouteLoadingFallback />}>
        <AppContent />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * App
 * Top-level application with ErrorBoundary protection, lightweight client-side routing,
 * centralized session authentication, and shared layout.
 */
export default function App() {
  return (
    <ErrorBoundary>
      <RouterProvider>
        <AuthProvider>
          <AppLayout>
            <GuardedRoutes />
          </AppLayout>
        </AuthProvider>
      </RouterProvider>
    </ErrorBoundary>
  );
}

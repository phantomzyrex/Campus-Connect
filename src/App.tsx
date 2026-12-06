import React, { Component, useEffect } from 'react';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { AppLayout } from './components/Layout.tsx';
import { attemptSessionRefresh } from './lib/api.ts';
import { useAuthStore } from './store/authStore.ts';
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { TimetablePage } from './pages/TimetablePage.tsx';
import { AttendancePage } from './pages/AttendancePage.tsx';
import { ProjectorPage } from './pages/ProjectorPage.tsx';
import { ScanPage } from './pages/ScanPage.tsx';
import { NotesPage } from './pages/NotesPage.tsx';
import { EventsPage } from './pages/EventsPage.tsx';
import { VerifyCertificatePage } from './pages/VerifyCertificatePage.tsx';
import { AnnouncementsPage } from './pages/AnnouncementsPage.tsx';
import { LeavePage } from './pages/LeavePage.tsx';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { AdminPage } from './pages/AdminPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';

class ErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Unexpected application error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
          <div className="max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-3">
            <h1 className="text-lg font-bold text-slate-900 dark:text-white">Something went wrong</h1>
            <p className="text-xs text-slate-500">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              Reload Portal
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const ProtectedRoute: React.FC<{
  children: React.ReactNode;
  roles?: Array<'ADMIN' | 'FACULTY' | 'STUDENT'>;
}> = ({ children, roles }) => {
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm text-slate-500">
        Loading CampusConnect…
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (roles && !roles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
};

const NotFoundPage: React.FC = () => (
  <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
    <div className="max-w-md text-center space-y-3">
      <div className="font-mono text-4xl font-bold text-blue-700 dark:text-blue-400">404</div>
      <h1 className="text-xl font-bold text-slate-900 dark:text-white">Page not found</h1>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        The campus page you requested does not exist or has moved.
      </p>
      <Link
        to="/"
        className="inline-flex items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
      >
        Return to Dashboard
      </Link>
    </div>
  </div>
);

export default function App() {
  const initTheme = useAuthStore((s) => s.initTheme);
  const initialized = useAuthStore((s) => s.initialized);

  useEffect(() => {
    initTheme();
    if (!initialized) {
      void attemptSessionRefresh();
    }
  }, [initTheme, initialized]);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Toaster richColors position="top-right" closeButton />
        <Routes>
          {/* Public routes */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/verify/:certificateNo" element={<VerifyCertificatePage />} />
          <Route path="/verify" element={<VerifyCertificatePage />} />

          {/* Full-screen Classroom Projector View (Faculty/Admin) */}
          <Route
            path="/projector/:sessionId"
            element={
              <ProtectedRoute roles={['FACULTY', 'ADMIN']}>
                <ProjectorPage />
              </ProtectedRoute>
            }
          />

          {/* Main Authenticated Portal Shell */}
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <AppLayout>
                  <Outlet />
                </AppLayout>
              </ProtectedRoute>
            }
          >
            <Route index element={<DashboardPage />} />
            <Route path="timetable" element={<TimetablePage />} />
            <Route path="attendance" element={<AttendancePage />} />
            <Route path="scan" element={<ScanPage />} />
            <Route path="notes" element={<NotesPage />} />
            <Route path="events" element={<EventsPage />} />
            <Route path="announcements" element={<AnnouncementsPage />} />
            <Route path="leave" element={<LeavePage />} />
            <Route
              path="analytics"
              element={
                <ProtectedRoute roles={['FACULTY', 'ADMIN']}>
                  <AnalyticsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="admin"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <AdminPage />
                </ProtectedRoute>
              }
            />
            <Route path="profile" element={<ProfilePage />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

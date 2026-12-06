import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  CalendarCheck2,
  ClipboardCheck,
  FileCheck2,
  Home,
  LogOut,
  Megaphone,
  Menu,
  Moon,
  QrCode,
  Search,
  Settings,
  Shield,
  Sun,
  User,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api.ts';
import { connectSocket, disconnectSocket } from '../lib/socket.ts';
import { cn, formatDateTime } from '../lib/utils.ts';
import { useAuthStore } from '../store/authStore.ts';
import { OfflineBanner, PWAInstallButton } from './PWAControls.tsx';
import { Button, Input, Label, Modal } from './ui/Primitives.tsx';

interface SearchResults {
  courses: Array<{ id: string; code: string; name: string }>;
  notes: Array<{ id: string; title: string; course_code: string; status: string }>;
  events: Array<{ id: string; title: string; category: string; status: string }>;
  announcements: Array<{ id: string; title: string; priority: string }>;
  students: Array<{ id: string; name: string; roll_no: string; section_name: string }>;
}

interface NotificationItem {
  id: string;
  category: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/timetable': 'Timetable',
  '/attendance': 'Attendance',
  '/scan': 'QR Check-In',
  '/notes': 'Notes Library',
  '/events': 'Campus Events',
  '/announcements': 'Announcements',
  '/leave': 'Leave Requests',
  '/analytics': 'Analytics',
  '/admin': 'Administration',
  '/profile': 'Account & Privacy',
};

export const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, settings, accessToken, theme, toggleTheme, clearSession, unreadCount, setUnreadCount, incrementUnread, setUser } =
    useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  // Forced first-login password change
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);

  // Connect Socket.IO and listen for live notifications
  useEffect(() => {
    if (!accessToken || !user) return;
    const sock = connectSocket(accessToken);

    const onNotif = (payload: NotificationItem) => {
      incrementUnread();
      setNotifications((prev) => [payload, ...prev]);
      toast.info(payload.title, { description: payload.body });
    };

    sock.on('notification:new', onNotif);
    return () => {
      sock.off('notification:new', onNotif);
    };
  }, [accessToken, user, incrementUnread]);

  // Initial unread count load
  useEffect(() => {
    if (!accessToken) return;
    apiFetch<{ notifications: NotificationItem[]; unreadCount: number }>('/notifications')
      .then((d) => {
        setNotifications(d.notifications);
        setUnreadCount(d.unreadCount);
      })
      .catch(() => {});
  }, [accessToken, setUnreadCount]);

  // Global Ctrl+K / Cmd+K search shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!searchOpen || searchQuery.trim().length < 2) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(() => {
      apiFetch<SearchResults>(`/search?q=${encodeURIComponent(searchQuery.trim())}`)
        .then(setSearchResults)
        .catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  const handleLogout = async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    disconnectSocket();
    clearSession();
    navigate('/login');
  };

  const handleMarkAllRead = async () => {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
    setUnreadCount(0);
  };

  const handleMarkOneRead = async (n: NotificationItem) => {
    if (!n.read_at) {
      await apiFetch(`/notifications/${n.id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((item) => (item.id === n.id ? { ...item, read_at: new Date().toISOString() } : item)));
      setUnreadCount(Math.max(0, unreadCount - 1));
    }
    setNotifOpen(false);
    if (n.link) navigate(n.link);
  };

  const handleForcedPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdSaving(true);
    try {
      await apiFetch('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPwd, newPassword: newPwd }),
      });
      if (user) setUser({ ...user, mustChangePassword: false });
      toast.success('Password updated successfully');
      setCurrentPwd('');
      setNewPwd('');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setPwdSaving(false);
    }
  };

  if (!user) return null;

  const navItems = [
    { to: '/', label: 'Dashboard', icon: Home, show: true },
    { to: '/timetable', label: 'Timetable', icon: Calendar, show: true },
    { to: '/attendance', label: 'Attendance', icon: ClipboardCheck, show: true },
    { to: '/scan', label: 'QR Scan', icon: QrCode, show: user.role === 'STUDENT' },
    { to: '/notes', label: 'Notes Library', icon: BookOpen, show: true },
    { to: '/events', label: 'Events', icon: CalendarCheck2, show: true },
    { to: '/announcements', label: 'Announcements', icon: Megaphone, show: true },
    { to: '/leave', label: 'Leave', icon: FileCheck2, show: true },
    { to: '/analytics', label: 'Analytics', icon: BarChart3, show: user.role !== 'STUDENT' },
    { to: '/admin', label: 'Admin Console', icon: Shield, show: user.role === 'ADMIN' },
    { to: '/profile', label: 'Account', icon: User, show: true },
  ].filter((item) => item.show);

  const pageTitle = ROUTE_TITLES[location.pathname] || 'CampusConnect';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex overflow-x-clip">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'hidden lg:flex flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-all duration-200 shrink-0 sticky top-0 h-screen',
          sidebarCollapsed ? 'w-18' : 'w-60'
        )}
      >
        <div className="h-14 flex items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800">
          <Link
            to="/"
            className="flex items-center gap-2.5 font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap overflow-hidden"
          >
            <img src="/icon.svg" alt="CampusConnect" className="h-7 w-7 rounded-md shrink-0" />
            {!sidebarCollapsed && <span>CampusConnect</span>}
          </Link>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Main navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap',
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 dark:border-slate-800 p-3">
          {!sidebarCollapsed && (
            <div className="mb-2 px-2">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {user.name}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {user.role === 'STUDENT'
                  ? `${user.studentProfile?.rollNo || 'Student'} · ${user.studentProfile?.sectionName || ''}`
                  : user.role === 'FACULTY'
                  ? `${user.facultyProfile?.employeeId || 'Faculty'}`
                  : 'Administrator'}
                {user.isOrganizer && user.role === 'STUDENT' ? ' · Organizer' : ''}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Compact Top Header Bar */}
        <header className="sticky top-0 z-30 h-14 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden rounded-lg p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[40px] min-w-[40px] flex items-center justify-center"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-400 dark:text-slate-500 truncate">
                {settings?.name || 'CampusConnect'}
              </span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
                /
              </span>
              <span className="font-display font-semibold text-slate-900 dark:text-white truncate">
                {pageTitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Global search (Ctrl+K)"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 px-3 h-9 text-xs text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="hidden md:inline font-mono text-[10px] text-slate-400">Ctrl+K</kbd>
            </button>

            <div className="hidden sm:block">
              <PWAInstallButton />
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="rounded-lg p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[36px] min-w-[36px] flex items-center justify-center cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              aria-label={`Notifications (${unreadCount} unread)`}
              className="relative rounded-lg p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-[36px] min-w-[36px] flex items-center justify-center cursor-pointer"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono text-[10px] font-bold text-white tabular-nums">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Page Main Content */}
        <main className="flex-1 px-4 py-5 lg:px-8 lg:py-6 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Drawer Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full flex flex-col border-r border-slate-200 dark:border-slate-800">
            <div className="h-14 flex items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800">
              <span className="font-display font-bold text-slate-900 dark:text-white">CampusConnect</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className="rounded-lg p-2 text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/'}
                    onClick={() => setMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium',
                        isActive
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'text-slate-700 dark:text-slate-300'
                      )
                    }
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <PWAInstallButton />
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center gap-2 text-sm font-medium text-red-600 dark:text-red-400"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign out ({user.name})</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Tab Bar (Student mobile-first with prominent center Scan button) */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 pb-safe border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md grid grid-cols-5 items-center"
      >
        <NavLink
          to="/"
          end
          className={({ isActive }) =>
            cn(
              'flex flex-col items-center justify-center min-h-[44px] text-[10px] font-medium gap-1',
              isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            )
          }
        >
          <Home className="h-5 w-5" />
          <span>Home</span>
        </NavLink>
        <NavLink
          to="/timetable"
          className={({ isActive }) =>
            cn(
              'flex flex-col items-center justify-center min-h-[44px] text-[10px] font-medium gap-1',
              isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            )
          }
        >
          <Calendar className="h-5 w-5" />
          <span>Timetable</span>
        </NavLink>
        <div className="flex justify-center">
          <Link
            to={user.role === 'STUDENT' ? '/scan' : '/attendance'}
            aria-label={user.role === 'STUDENT' ? 'Scan attendance QR' : 'Manage attendance'}
            className="-mt-5 flex h-13 w-13 items-center justify-center rounded-2xl bg-blue-700 text-white shadow-lg shadow-blue-700/30 hover:bg-blue-800 transition-transform active:scale-95"
          >
            <QrCode className="h-6 w-6" />
          </Link>
        </div>
        <NavLink
          to="/notes"
          className={({ isActive }) =>
            cn(
              'flex flex-col items-center justify-center min-h-[44px] text-[10px] font-medium gap-1',
              isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            )
          }
        >
          <BookOpen className="h-5 w-5" />
          <span>Notes</span>
        </NavLink>
        <NavLink
          to="/events"
          className={({ isActive }) =>
            cn(
              'flex flex-col items-center justify-center min-h-[44px] text-[10px] font-medium gap-1',
              isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
            )
          }
        >
          <CalendarCheck2 className="h-5 w-5" />
          <span>Events</span>
        </NavLink>
      </nav>

      {/* Global Search Modal (Ctrl+K) */}
      <Modal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        title="Search CampusConnect"
        description="Search courses, notes, events, announcements, and (for staff) students — filtered by your access rights."
        maxWidth="max-w-xl"
      >
        <Input
          autoFocus
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Type at least 2 characters (e.g. CS301, hackathon, DP, Aarav)..."
          aria-label="Global search query"
        />
        {searchResults && (
          <div className="mt-4 space-y-4 max-h-80 overflow-y-auto">
            {searchResults.courses.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">Courses</div>
                {searchResults.courses.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate('/notes');
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="font-medium">{c.name}</span>
                    <span className="font-mono text-xs text-slate-500">{c.code}</span>
                  </button>
                ))}
              </div>
            )}
            {searchResults.notes.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">Notes</div>
                {searchResults.notes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate('/notes');
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="truncate">{n.title}</span>
                    <span className="font-mono text-xs text-slate-500">{n.course_code}</span>
                  </button>
                ))}
              </div>
            )}
            {searchResults.events.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">Events</div>
                {searchResults.events.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate('/events');
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="truncate">{ev.title}</span>
                    <span className="text-xs text-slate-500">{ev.status}</span>
                  </button>
                ))}
              </div>
            )}
            {searchResults.announcements.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">Announcements</div>
                {searchResults.announcements.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate('/announcements');
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="truncate">{a.title}</span>
                    <span className="text-xs text-slate-500">{a.priority}</span>
                  </button>
                ))}
              </div>
            )}
            {searchResults.students.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-500 mb-1.5">Students</div>
                {searchResults.students.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate(user.role === 'ADMIN' ? '/admin' : '/attendance');
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span>{st.name}</span>
                    <span className="font-mono text-xs text-slate-500">
                      {st.roll_no} · {st.section_name}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {searchResults.courses.length === 0 &&
              searchResults.notes.length === 0 &&
              searchResults.events.length === 0 &&
              searchResults.announcements.length === 0 &&
              searchResults.students.length === 0 && (
                <p className="text-center text-xs text-slate-500 py-6">
                  No matching results for &ldquo;{searchQuery}&rdquo;.
                </p>
              )}
          </div>
        )}
      </Modal>

      {/* Notifications Drawer */}
      {notifOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-slate-950/40" onClick={() => setNotifOpen(false)} />
          <div
            role="dialog"
            aria-label="Notification center"
            className="relative z-10 w-full max-w-md bg-white dark:bg-slate-900 h-full border-l border-slate-200 dark:border-slate-800 flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold">Notifications</h2>
                <p className="text-xs text-slate-500">{unreadCount} unread</p>
              </div>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <Button variant="ghost" size="sm" onClick={handleMarkAllRead}>
                    Mark all read
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => setNotifOpen(false)}
                  aria-label="Close notifications"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {notifications.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  You are all caught up. Live alerts for classes, attendance, and events appear here.
                </div>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleMarkOneRead(n)}
                    className={cn(
                      'w-full px-5 py-4 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer',
                      !n.read_at && 'bg-blue-50/40 dark:bg-blue-950/20'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-medium text-blue-700 dark:text-blue-400">{n.category}</span>
                      <span>{formatDateTime(n.created_at)}</span>
                    </div>
                    <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {n.title}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {n.body}
                    </p>
                  </button>
                ))
              )}
            </div>
            <div className="border-t border-slate-200 dark:border-slate-800 px-5 py-3 flex justify-between items-center">
              <Link
                to="/profile"
                onClick={() => setNotifOpen(false)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
              >
                <Settings className="h-3.5 w-3.5" />
                Notification preferences
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Forced password change modal on first login */}
      <Modal
        open={Boolean(user.mustChangePassword)}
        onClose={() => {}}
        title="Update your temporary password"
        description="Your administrator requires you to choose a new password before continuing."
      >
        <form onSubmit={handleForcedPasswordChange} className="space-y-4">
          <div>
            <Label htmlFor="force-cur-pwd">Current Password</Label>
            <Input
              id="force-cur-pwd"
              type="password"
              required
              value={currentPwd}
              onChange={(e) => setCurrentPwd(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="force-new-pwd">New Password (min 8 characters)</Label>
            <Input
              id="force-new-pwd"
              type="password"
              required
              minLength={8}
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={pwdSaving} className="w-full">
            {pwdSaving ? 'Updating...' : 'Save new password'}
          </Button>
        </form>
      </Modal>

      <OfflineBanner />
    </div>
  );
};

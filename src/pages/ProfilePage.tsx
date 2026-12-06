import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Download, KeyRound, Laptop, ShieldCheck, Smartphone, Trash2, UserX } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { disconnectSocket } from '../lib/socket.ts';
import { formatDateTime } from '../lib/utils.ts';
import { DEFAULT_NOTIFICATION_PREFS, type AuthUser, type NotificationCategory, type NotificationPrefs } from '../shared/types.ts';
import { useAuthStore } from '../store/authStore.ts';
import { Button, Input, Label } from '../components/ui/Primitives.tsx';

interface DeviceRow {
  id: string;
  label: string;
  is_primary: number;
  created_at: string;
  last_seen_at: string;
}

interface SessionRow {
  id: string;
  user_agent: string;
  ip: string | null;
  expires_at: string;
  created_at: string;
  isCurrent: boolean;
}

export const ProfilePage: React.FC = () => {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const clearSession = useAuthStore((s) => s.clearSession);

  const [name, setName] = useState(user?.name || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [prefs, setPrefs] = useState<NotificationPrefs>(user?.notificationPrefs || DEFAULT_NOTIFICATION_PREFS);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);

  const loadSecurity = useCallback(async () => {
    try {
      const [dRes, sRes] = await Promise.all([
        apiFetch<{ devices: DeviceRow[] }>('/me/devices'),
        apiFetch<{ sessions: SessionRow[] }>('/me/sessions'),
      ]);
      setDevices(dRes.devices);
      setSessions(sRes.sessions);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ user: AuthUser }>('/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name, phone: phone || null, notificationPrefs: prefs }),
      });
      if (res.user) setUser(res.user);
      toast.success('Profile and notification preferences saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save profile');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      toast.success('Password updated successfully');
      setCurrentPassword('');
      setNewPassword('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Password change failed');
    }
  };

  const handleRemoveDevice = async (id: string) => {
    try {
      await apiFetch(`/me/devices/${id}`, { method: 'DELETE' });
      toast.success('Device removed');
      await loadSecurity();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to remove device');
    }
  };

  const handleRevokeSession = async (id: string) => {
    try {
      await apiFetch(`/me/sessions/${id}`, { method: 'DELETE' });
      toast.success('Session revoked');
      await loadSecurity();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to revoke session');
    }
  };

  const handleExportData = async () => {
    try {
      const data = await apiFetch('/me/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `campusconnect-data-${user?.email || 'export'}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Personal data archive downloaded');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleDeactivate = async () => {
    try {
      await apiFetch('/me/deactivate', { method: 'POST' });
      disconnectSocket();
      clearSession();
      toast.success('Account deactivated');
      navigate('/login');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to deactivate account');
    }
  };

  const categories: NotificationCategory[] = ['ATTENDANCE', 'TIMETABLE', 'EVENTS', 'NOTES', 'ANNOUNCEMENTS', 'LEAVE'];

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Account, Security & Privacy
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Manage your profile, notification channels, bound attendance devices, active sessions, and personal data.
        </p>
      </div>

      {/* Profile & Notification Preferences */}
      <form
        onSubmit={handleSaveProfile}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5"
      >
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Profile & Notification Channels</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <Label>Full Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div>
            <Label>Phone Number</Label>
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 font-medium">Category</th>
                <th className="py-2 text-center font-medium">In-App</th>
                <th className="py-2 text-center font-medium">Email</th>
                <th className="py-2 text-center font-medium">Web Push</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {categories.map((cat) => (
                <tr key={cat}>
                  <td className="py-2.5 font-medium capitalize text-slate-900 dark:text-white">{cat.toLowerCase()}</td>
                  {(['inApp', 'email', 'push'] as const).map((channel) => (
                    <td key={channel} className="py-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={Boolean(prefs[channel]?.[cat])}
                        onChange={(e) =>
                          setPrefs((prev) => ({
                            ...prev,
                            [channel]: { ...prev[channel], [cat]: e.target.checked },
                          }))
                        }
                        aria-label={`${cat.toLowerCase()} ${channel}`}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Button type="submit">Save Profile & Preferences</Button>
      </form>

      {/* Change Password */}
      <form
        onSubmit={handleChangePassword}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
          <KeyRound className="h-4 w-4 text-blue-700 dark:text-blue-400" />
          Change Password
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <Label>Current Password</Label>
            <Input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div>
            <Label>New Password (min 8 characters)</Label>
            <Input
              type="password"
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>
        </div>
        <Button type="submit" variant="outline">
          Update Password
        </Button>
      </form>

      {/* Devices & Active Sessions */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Smartphone className="h-4 w-4 text-blue-700 dark:text-blue-400" />
            Bound Attendance Devices ({devices.length})
          </div>
          {devices.length === 0 ? (
            <p className="text-xs text-slate-500">
              No device bound yet. Your first successful QR attendance check-in will register your primary device.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {devices.map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">
                      {d.label} {d.is_primary ? '· Primary' : ''}
                    </div>
                    <div className="text-slate-500">Last seen {formatDateTime(d.last_seen_at)}</div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void handleRemoveDevice(d.id)}>
                    <Trash2 className="h-3.5 w-3.5 text-red-500" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Laptop className="h-4 w-4 text-blue-700 dark:text-blue-400" />
            Active Sign-In Sessions ({sessions.length})
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {sessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 dark:text-white truncate">
                    {s.isCurrent ? 'Current Browser Session' : s.user_agent.slice(0, 44)}
                  </div>
                  <div className="text-slate-500 font-mono">
                    {s.ip || 'local'} · {formatDateTime(s.created_at)}
                  </div>
                </div>
                {!s.isCurrent && (
                  <Button size="sm" variant="outline" onClick={() => void handleRevokeSession(s.id)}>
                    Revoke
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Privacy Notice, Data Export & Deactivation */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          Privacy & Data Governance
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          CampusConnect practices strict data minimization: classroom geofence coordinates are evaluated in-flight
          and discarded immediately—only pass/fail status and distance in meters are retained. Device fingerprints
          are stored strictly as salted SHA-256 hashes, and authentication tokens use short-lived in-memory JWTs with
          rotating HttpOnly refresh cookies.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button variant="outline" size="sm" onClick={() => void handleExportData()}>
            <Download className="h-4 w-4" />
            Export My Personal Data (JSON)
          </Button>
          {user?.role !== 'ADMIN' && (
            !confirmDeactivate ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDeactivate(true)}>
                <UserX className="h-4 w-4 text-red-600" />
                Deactivate Account
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                <Button variant="danger" size="sm" onClick={() => void handleDeactivate()}>
                  Confirm Deactivation
                </Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmDeactivate(false)}>
                  Cancel
                </Button>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
};

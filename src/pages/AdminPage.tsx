import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Plus, RefreshCw, Shield, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { cn, formatDateTime } from '../lib/utils.ts';
import type { InstitutionSettings } from '../shared/types.ts';
import {
  Button,
  Input,
  Label,
  Modal,
  Select,
  SkeletonRows,
  Textarea,
} from '../components/ui/Primitives.tsx';

interface CatalogResponse {
  departments: Array<{ id: string; code: string; name: string }>;
  programs: Array<{ id: string; code: string; name: string; department_code: string; semesters: number }>;
  terms: Array<{ id: string; name: string; start_date: string; end_date: string; is_active: number }>;
  sections: Array<{ id: string; name: string; semester: number; program_code: string }>;
  rooms: Array<{ id: string; name: string; building: string; capacity: number; radius_meters: number }>;
  courses: Array<{ id: string; code: string; name: string; credits: number; type: string; department_code: string }>;
  holidays: Array<{ id: string; date: string; name: string; is_working_day: number }>;
}

interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'FACULTY' | 'STUDENT';
  is_organizer: number;
  is_active: number;
  roll_no: string | null;
  section_name: string | null;
  employee_id: string | null;
  department_code: string | null;
  device_count: number;
}

interface AuditLogRow {
  id: string;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  entity: string;
  entity_id: string;
  ip: string | null;
  created_at: string;
}

const CSV_SAMPLES: Record<string, string> = {
  users:
    'name,email,role,rollNo,employeeId,sectionName\nRohan Verma,rohan.verma@campus.edu,STUDENT,CS2024099,,CS-5A\nDr. Kavita Rao,kavita.rao@campus.edu,FACULTY,,FAC-109,',
  courses:
    'code,name,credits,type\nCS310,Distributed Systems,4,CORE\nCS312,Human-Computer Interaction,3,ELECTIVE',
};

export const AdminPage: React.FC = () => {
  const [tab, setTab] = useState<'structure' | 'users' | 'import' | 'settings' | 'audit'>('structure');
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState('');
  const [settings, setSettings] = useState<InstitutionSettings | null>(null);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Quick Add Forms
  const [deptForm, setDeptForm] = useState({ code: '', name: '' });
  const [roomForm, setRoomForm] = useState({ name: '', building: '', capacity: 60, radiusMeters: 120 });
  const [holidayForm, setHolidayForm] = useState({ date: '', name: '', isWorkingDay: false });
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newUser, setNewUser] = useState({
    name: '',
    email: '',
    password: 'Welcome@123',
    role: 'STUDENT' as 'STUDENT' | 'FACULTY' | 'ADMIN',
    isOrganizer: false,
    rollNo: '',
    employeeId: '',
    programId: '',
    sectionId: '',
    departmentId: '',
  });

  // Bulk CSV Import
  const [importEntity, setImportEntity] = useState<'users' | 'courses'>('users');
  const [csvText, setCsvText] = useState(CSV_SAMPLES.users);
  const [importResult, setImportResult] = useState<{
    totalRows: number;
    importedCount: number;
    errors: Array<{ row: number; field: string; message: string }>;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cat, setRes] = await Promise.all([
        apiFetch<CatalogResponse>('/catalog'),
        apiFetch<{ settings: InstitutionSettings }>('/settings'),
      ]);
      setCatalog(cat);
      setSettings(setRes.settings);
      setNewUser((p) => ({
        ...p,
        programId: p.programId || cat.programs[0]?.id || '',
        sectionId: p.sectionId || cat.sections[0]?.id || '',
        departmentId: p.departmentId || cat.departments[0]?.id || '',
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load admin catalog');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadUsers = useCallback(async () => {
    const qs = new URLSearchParams();
    if (userQuery.trim()) qs.set('q', userQuery.trim());
    if (userRoleFilter) qs.set('role', userRoleFilter);
    qs.set('limit', '50');
    try {
      const res = await apiFetch<{ users: AdminUserRow[] }>(`/users?${qs.toString()}`);
      setUsers(res.users);
    } catch {
      // ignore
    }
  }, [userQuery, userRoleFilter]);

  const loadAudit = useCallback(async () => {
    try {
      const res = await apiFetch<{ logs: AuditLogRow[] }>('/audit-logs?limit=60');
      setLogs(res.logs);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'users') void loadUsers();
    if (tab === 'audit') void loadAudit();
  }, [tab, loadUsers, loadAudit]);

  const handleAddDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/departments', { method: 'POST', body: JSON.stringify(deptForm) });
      toast.success('Department added');
      setDeptForm({ code: '', name: '' });
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add department');
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/rooms', { method: 'POST', body: JSON.stringify(roomForm) });
      toast.success('Room added');
      setRoomForm({ name: '', building: '', capacity: 60, radiusMeters: 120 });
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add room');
    }
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/holidays', { method: 'POST', body: JSON.stringify(holidayForm) });
      toast.success('Academic holiday saved');
      setHolidayForm({ date: '', name: '', isWorkingDay: false });
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add holiday');
    }
  };

  const handleDeleteHoliday = async (id: string) => {
    try {
      await apiFetch(`/holidays/${id}`, { method: 'DELETE' });
      toast.success('Holiday removed');
      await loadAll();
    } catch {
      // ignore
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/users', { method: 'POST', body: JSON.stringify(newUser) });
      toast.success('User created (forced password change enabled on first login)');
      setCreateUserOpen(false);
      setNewUser((p) => ({ ...p, name: '', email: '', rollNo: '', employeeId: '' }));
      await loadUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const handleToggleUser = async (u: AdminUserRow, patch: { isOrganizer?: boolean; isActive?: boolean }) => {
    try {
      await apiFetch(`/users/${u.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      toast.success(`Updated ${u.name}`);
      await loadUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleResetDevice = async (userId: string, name: string) => {
    try {
      const res = await apiFetch<{ removedDevices: number }>(`/devices/${userId}/reset`, { method: 'POST' });
      toast.success(`Reset ${res.removedDevices} bound device(s) for ${name}`);
      await loadUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Reset failed');
    }
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<NonNullable<typeof importResult>>(`/import/${importEntity}`, {
        method: 'POST',
        body: JSON.stringify({ csv: csvText }),
      });
      setImportResult(res);
      toast.success(`Imported ${res.importedCount} of ${res.totalRows} rows`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    try {
      await apiFetch('/settings', { method: 'PUT', body: JSON.stringify(settings) });
      toast.success('Institution settings updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save settings');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Administration Console
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage academic structure, user accounts, device bindings, bulk CSV imports, policies, and audit logs.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-6 border-b border-slate-200 dark:border-slate-800 text-sm">
        {[
          { key: 'structure', label: 'Academic Structure' },
          { key: 'users', label: 'Users & Devices' },
          { key: 'import', label: 'Bulk CSV Import' },
          { key: 'settings', label: 'Institution Settings' },
          { key: 'audit', label: 'Audit Logs' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as typeof tab)}
            className={cn(
              'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
              tab === t.key
                ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : tab === 'structure' && catalog ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Departments */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Departments ({catalog.departments.length})
            </h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {catalog.departments.map((d) => (
                <div key={d.id} className="flex items-center justify-between py-2">
                  <span>
                    <strong className="font-mono text-xs text-blue-700 dark:text-blue-400 mr-2">{d.code}</strong>
                    {d.name}
                  </span>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddDepartment} className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Input
                value={deptForm.code}
                onChange={(e) => setDeptForm((p) => ({ ...p, code: e.target.value }))}
                placeholder="Code (e.g., ME)"
                className="w-28"
                required
              />
              <Input
                value={deptForm.name}
                onChange={(e) => setDeptForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Department Name"
                required
              />
              <Button type="submit" size="sm">
                Add
              </Button>
            </form>
          </div>

          {/* Rooms with Geofence Radius */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Rooms & Geofence Radii ({catalog.rooms.length})
            </h2>
            <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {catalog.rooms.map((r) => (
                <div key={r.id} className="flex items-center justify-between py-2">
                  <span className="font-medium text-slate-900 dark:text-white">
                    {r.name} <span className="text-slate-500">· {r.building}</span>
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    Cap {r.capacity} · Radius {r.radius_meters}m
                  </span>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddRoom} className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Input
                value={roomForm.name}
                onChange={(e) => setRoomForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Room"
                required
              />
              <Input
                value={roomForm.building}
                onChange={(e) => setRoomForm((p) => ({ ...p, building: e.target.value }))}
                placeholder="Building"
                required
              />
              <Input
                type="number"
                value={roomForm.capacity}
                onChange={(e) => setRoomForm((p) => ({ ...p, capacity: Number(e.target.value) }))}
                placeholder="Cap"
              />
              <Button type="submit" size="sm">
                Add Room
              </Button>
            </form>
          </div>

          {/* Courses Overview */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Active Term Courses ({catalog.courses.length})
            </h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {catalog.courses.map((c) => (
                <div key={c.id} className="flex items-center justify-between py-2">
                  <span>
                    <strong className="font-mono text-blue-700 dark:text-blue-400 mr-2">{c.code}</strong>
                    <span className="font-medium text-slate-900 dark:text-white">{c.name}</span>
                  </span>
                  <span className="font-mono text-slate-500">
                    {c.credits} cr · {c.type}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Academic Holidays */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Holidays & Non-Working Dates ({catalog.holidays.length})
            </h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {catalog.holidays.map((h) => (
                <div key={h.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 mr-2">{h.date}</span>
                    <span>{h.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteHoliday(h.id)}
                    className="text-red-500 hover:text-red-700 p-1"
                    aria-label="Delete holiday"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddHoliday} className="flex flex-wrap gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Input
                type="date"
                value={holidayForm.date}
                onChange={(e) => setHolidayForm((p) => ({ ...p, date: e.target.value }))}
                className="w-40"
                required
              />
              <Input
                value={holidayForm.name}
                onChange={(e) => setHolidayForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Holiday name"
                className="flex-1"
                required
              />
              <Button type="submit" size="sm">
                Add Holiday
              </Button>
            </form>
          </div>
        </div>
      ) : tab === 'users' ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder="Search name, email, roll no…"
                className="w-64"
              />
              <Select
                value={userRoleFilter}
                onChange={(e) => setUserRoleFilter(e.target.value)}
                className="w-36"
                aria-label="Filter role"
              >
                <option value="">All roles</option>
                <option value="ADMIN">ADMIN</option>
                <option value="FACULTY">FACULTY</option>
                <option value="STUDENT">STUDENT</option>
              </Select>
            </div>
            <Button size="sm" onClick={() => setCreateUserOpen(true)}>
              <Plus className="h-4 w-4" />
              Create User
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="px-5 py-3 font-medium">Name & Email</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium">ID / Section</th>
                  <th className="px-4 py-3 font-medium text-center">Devices</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-5 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{u.name}</div>
                      <div className="text-slate-500">{u.email}</div>
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-700 dark:text-slate-300">
                      {u.role}
                      {u.is_organizer ? ' · ORG' : ''}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500">
                      {u.roll_no || u.employee_id || '—'}
                      {u.section_name ? ` · ${u.section_name}` : ''}
                    </td>
                    <td className="px-4 py-3 text-center font-mono tabular-nums">{u.device_count}</td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {u.role === 'STUDENT' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleToggleUser(u, { isOrganizer: !u.is_organizer })}
                          >
                            {u.is_organizer ? 'Revoke Org' : 'Make Org'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleResetDevice(u.id, u.name)}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Reset Device
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'import' ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 max-w-3xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Bulk CSV Import</h2>
              <p className="text-xs text-slate-500">
                Server validates every row and returns a detailed row-level error report without aborting valid entries.
              </p>
            </div>
            <Select
              value={importEntity}
              onChange={(e) => {
                const next = e.target.value as 'users' | 'courses';
                setImportEntity(next);
                setCsvText(CSV_SAMPLES[next]);
                setImportResult(null);
              }}
              className="w-44"
              aria-label="Import entity"
            >
              <option value="users">Users (Students/Faculty)</option>
              <option value="courses">Courses</option>
            </Select>
          </div>

          <form onSubmit={handleBulkImport} className="space-y-4">
            <Textarea
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              className="font-mono text-xs"
              required
            />
            <Button type="submit">
              <Upload className="h-4 w-4" />
              Validate & Import CSV
            </Button>
          </form>

          {importResult && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-2 text-xs">
              <div className="font-semibold text-slate-900 dark:text-white tabular-nums">
                Imported {importResult.importedCount} of {importResult.totalRows} row(s) ·{' '}
                {importResult.errors.length} error(s)
              </div>
              {importResult.errors.map((err, i) => (
                <div key={i} className="text-red-600 dark:text-red-400 font-mono">
                  Row {err.row} ({err.field}): {err.message}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'settings' && settings ? (
        <form
          onSubmit={handleSaveSettings}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 max-w-2xl"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label>Institution Name</Label>
              <Input
                value={settings.name}
                onChange={(e) => setSettings({ ...settings, name: e.target.value })}
                required
              />
            </div>
            <div>
              <Label>Institution Timezone (IANA)</Label>
              <Input
                value={settings.timezone}
                onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <Label>Attendance Threshold (%)</Label>
              <Input
                type="number"
                min={50}
                max={95}
                value={settings.attendanceThreshold}
                onChange={(e) => setSettings({ ...settings, attendanceThreshold: Number(e.target.value) })}
              />
            </div>
            <div>
              <Label>QR Rotation (seconds)</Label>
              <Input
                type="number"
                min={10}
                max={60}
                value={settings.qrRotationSeconds}
                onChange={(e) => setSettings({ ...settings, qrRotationSeconds: Number(e.target.value) })}
              />
            </div>
            <div>
              <Label>Max Note Upload (MB)</Label>
              <Input
                type="number"
                min={1}
                max={50}
                value={settings.maxUploadSizeMb}
                onChange={(e) => setSettings({ ...settings, maxUploadSizeMb: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="space-y-2.5">
            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.excusedCountsAsPresent}
                onChange={(e) => setSettings({ ...settings, excusedCountsAsPresent: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300"
              />
              Count EXCUSED leave sessions as present in attendance percentage
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.studentNotesRequireApproval}
                onChange={(e) => setSettings({ ...settings, studentNotesRequireApproval: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300"
              />
              Require faculty moderation approval before student note uploads are published
            </label>
          </div>

          <Button type="submit">Save Institution Settings</Button>
        </form>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Shield className="h-4 w-4 text-blue-700 dark:text-blue-400" />
            Immutable Audit Log ({logs.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="px-5 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Entity</th>
                  <th className="px-5 py-3 font-medium">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-5 py-3 font-mono text-slate-500 tabular-nums">
                      {formatDateTime(l.created_at)}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">
                      {l.actor_name || 'System'} <span className="text-slate-400">· {l.actor_role || 'AUTO'}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-blue-700 dark:text-blue-400">{l.action}</td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      {l.entity} · <span className="font-mono text-slate-400">{l.entity_id}</span>
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-400">{l.ip || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create User Modal */}
      <Modal
        open={createUserOpen}
        onClose={() => setCreateUserOpen(false)}
        title="Create Campus User"
        description="New users are prompted to change their temporary password on first sign-in."
      >
        <form onSubmit={handleCreateUser} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Full Name</Label>
              <Input
                value={newUser.name}
                onChange={(e) => setNewUser((p) => ({ ...p, name: e.target.value }))}
                required
              />
            </div>
            <div>
              <Label>Email</Label>
              <Input
                type="email"
                value={newUser.email}
                onChange={(e) => setNewUser((p) => ({ ...p, email: e.target.value }))}
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Role</Label>
              <Select
                value={newUser.role}
                onChange={(e) => setNewUser((p) => ({ ...p, role: e.target.value as typeof newUser.role }))}
              >
                <option value="STUDENT">STUDENT</option>
                <option value="FACULTY">FACULTY</option>
                <option value="ADMIN">ADMIN</option>
              </Select>
            </div>
            <div>
              <Label>Temporary Password</Label>
              <Input
                value={newUser.password}
                onChange={(e) => setNewUser((p) => ({ ...p, password: e.target.value }))}
                required
              />
            </div>
          </div>

          {newUser.role === 'STUDENT' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Roll Number</Label>
                <Input
                  value={newUser.rollNo}
                  onChange={(e) => setNewUser((p) => ({ ...p, rollNo: e.target.value }))}
                  placeholder="CS2024120"
                  required
                />
              </div>
              <div>
                <Label>Section</Label>
                <Select
                  value={newUser.sectionId}
                  onChange={(e) => setNewUser((p) => ({ ...p, sectionId: e.target.value }))}
                >
                  {catalog?.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}

          {newUser.role === 'FACULTY' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Employee ID</Label>
                <Input
                  value={newUser.employeeId}
                  onChange={(e) => setNewUser((p) => ({ ...p, employeeId: e.target.value }))}
                  placeholder="FAC-201"
                  required
                />
              </div>
              <div>
                <Label>Department</Label>
                <Select
                  value={newUser.departmentId}
                  onChange={(e) => setNewUser((p) => ({ ...p, departmentId: e.target.value }))}
                >
                  {catalog?.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.code} — {d.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCreateUserOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Account</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

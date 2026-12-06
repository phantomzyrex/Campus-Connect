import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Monitor,
  Play,
  QrCode,
  ShieldAlert,
  Square,
  UserCheck,
  X,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { cn, formatDateTime, todayIsoDate } from '../lib/utils.ts';
import { useAuthStore } from '../store/authStore.ts';
import {
  Button,
  EmptyState,
  Input,
  Label,
  Modal,
  ProgressRing,
  Select,
  SkeletonRows,
} from '../components/ui/Primitives.tsx';

interface CourseAttendance {
  courseId: string;
  courseCode: string;
  courseName: string;
  credits: number;
  percentage: number;
  attendedEffective: number;
  denominatorEffective: number;
  canMiss: number;
  mustAttend: number;
  health: 'GOOD' | 'WARNING' | 'SHORTAGE';
}

interface StudentAttendanceResponse {
  threshold: number;
  excusedCountsAsPresent: boolean;
  overall: {
    percentage: number;
    attendedEffective: number;
    denominatorEffective: number;
    present: number;
    late: number;
    excused: number;
    absent: number;
    pending: number;
    canMiss: number;
    mustAttend: number;
    health: 'GOOD' | 'WARNING' | 'SHORTAGE';
  };
  courses: CourseAttendance[];
  heatmap: Array<{ date: string; present: number; absent: number; excused: number; total: number }>;
  records: Array<{
    id: string;
    date: string;
    course_code: string;
    course_name: string;
    room_name: string;
    status: string;
    method: string;
    checked_in_at: string | null;
    geo_passed: number | null;
    distance_meters: number | null;
    flags: string[];
  }>;
}

interface SessionSummary {
  id: string;
  course_id: string;
  course_code: string;
  course_name: string;
  section_id: string;
  section_name: string;
  faculty_name: string;
  room_name: string;
  building: string;
  date: string;
  started_at: string;
  closed_at: string | null;
  status: 'OPEN' | 'CLOSED' | 'EXPIRED';
  geofence_required: number;
  device_binding_required: number;
  rotation_seconds: number;
  counter: number;
  total_enrolled: number;
  checked_in_count: number;
  flagged_count: number;
}

interface SessionDetail {
  session: SessionSummary & { radius_meters: number };
  checkedIn: Array<{
    id: string;
    student_id: string;
    student_name: string;
    roll_no: string;
    status: string;
    method: string;
    checked_in_at: string | null;
    distance_meters: number | null;
    flags: string[];
  }>;
  notCheckedIn: Array<{ student_id: string; student_name: string; roll_no: string; email: string }>;
  flagged: Array<{
    id: string;
    student_id: string;
    student_name: string;
    roll_no: string;
    status: string;
    method: string;
    distance_meters: number | null;
    flags: string[];
  }>;
  summary: { totalEnrolled: number; checkedIn: number; flagged: number; notCheckedIn: number };
}

interface CatalogData {
  courses: Array<{ id: string; code: string; name: string }>;
  sections: Array<{ id: string; name: string }>;
  rooms: Array<{ id: string; name: string; building: string }>;
}

const STATUS_TEXT: Record<string, string> = {
  PRESENT: 'text-emerald-700 dark:text-emerald-400',
  LATE: 'text-amber-700 dark:text-amber-400',
  EXCUSED: 'text-blue-700 dark:text-blue-400',
  PENDING: 'text-amber-700 dark:text-amber-400',
  ABSENT: 'text-red-700 dark:text-red-400',
};

export const AttendancePage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  if (!user) return null;
  return user.role === 'STUDENT' ? <StudentAttendanceView /> : <FacultyAttendanceView />;
};

const StudentAttendanceView: React.FC = () => {
  const [data, setData] = useState<StudentAttendanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [courseFilter, setCourseFilter] = useState('ALL');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<StudentAttendanceResponse>('/attendance/me');
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load attendance');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-56 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <SkeletonRows rows={5} />
      </div>
    );
  }

  const filteredRecords =
    courseFilter === 'ALL'
      ? data.records
      : data.records.filter((r) => r.course_code === courseFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            My Attendance
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Institution threshold: <span className="font-mono font-semibold tabular-nums">{data.threshold}%</span> ·{' '}
            {data.excusedCountsAsPresent ? 'Approved leave counts toward present' : 'Approved leave excluded from denominator'}
          </p>
        </div>
        <Link to="/scan">
          <Button>
            <QrCode className="h-4 w-4" />
            Scan QR Check-In
          </Button>
        </Link>
      </div>

      {/* Overall summary + Heatmap */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex items-center gap-5">
          <ProgressRing percentage={data.overall.percentage} size={88} strokeWidth={8} health={data.overall.health} />
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Overall Standing</div>
            <div className="mt-0.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {data.overall.percentage.toFixed(1)}%
            </div>
            <div className="mt-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
              {data.overall.attendedEffective} of {data.overall.denominatorEffective} effective sessions
            </div>
            <div className="mt-2 text-xs font-medium">
              {data.overall.health === 'SHORTAGE' ? (
                <span className="text-red-600 dark:text-red-400">
                  Attend next <span className="font-mono tabular-nums">{data.overall.mustAttend}</span> classes to reach {data.threshold}%
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400">
                  Safe buffer: can miss up to <span className="font-mono tabular-nums">{data.overall.canMiss}</span> classes
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Daily Attendance Heatmap</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Green = full · Amber = partial · Red = missed
            </span>
          </div>
          {data.heatmap.length === 0 ? (
            <p className="text-xs text-slate-500">No attendance history yet.</p>
          ) : (
            <div className="grid grid-cols-7 sm:grid-cols-10 gap-1.5">
              {data.heatmap.slice(-30).map((day) => {
                const ratio = day.total > 0 ? (day.present + day.excused) / day.total : 0;
                const tone =
                  ratio >= 1
                    ? 'bg-emerald-500/85 text-white'
                    : ratio >= 0.5
                    ? 'bg-amber-400/90 text-slate-950'
                    : 'bg-red-500/85 text-white';
                return (
                  <div
                    key={day.date}
                    title={`${day.date}: ${day.present} present, ${day.excused} excused, ${day.absent} absent`}
                    className={cn(
                      'rounded-md px-1.5 py-2 text-center font-mono text-[10px] font-semibold tabular-nums',
                      tone
                    )}
                  >
                    <div>{day.date.slice(5)}</div>
                    <div className="opacity-90">
                      {day.present + day.excused}/{day.total}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Per-Course Breakdown */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.courses.map((c) => (
          <div
            key={c.courseId}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex items-start justify-between gap-4"
          >
            <div className="min-w-0">
              <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                {c.courseCode} · {c.credits} cr
              </div>
              <h3 className="mt-1 text-sm font-semibold text-slate-900 dark:text-white truncate">
                {c.courseName}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {c.attendedEffective}/{c.denominatorEffective} classes attended
              </p>
              <div className="mt-2.5 text-xs font-medium">
                {c.health === 'SHORTAGE' ? (
                  <span className="text-red-600 dark:text-red-400">
                    Shortage: attend next <span className="font-mono tabular-nums">{c.mustAttend}</span> straight
                  </span>
                ) : c.health === 'WARNING' ? (
                  <span className="text-amber-700 dark:text-amber-400">
                    Borderline · buffer: <span className="font-mono tabular-nums">{c.canMiss}</span> class(es)
                  </span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    Healthy · can miss <span className="font-mono tabular-nums">{c.canMiss}</span> class(es)
                  </span>
                )}
              </div>
            </div>
            <ProgressRing percentage={c.percentage} size={62} strokeWidth={6} health={c.health} />
          </div>
        ))}
      </div>

      {/* History Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Session History</h2>
          <div className="w-52">
            <Select value={courseFilter} onChange={(e) => setCourseFilter(e.target.value)} aria-label="Filter course">
              <option value="ALL">All courses</option>
              {data.courses.map((c) => (
                <option key={c.courseId} value={c.courseCode}>
                  {c.courseCode} — {c.courseName}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Course</th>
                <th className="px-5 py-3 font-medium">Room</th>
                <th className="px-5 py-3 font-medium">Method</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">Verification</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRecords.slice(0, 40).map((r) => (
                <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                    {r.date}
                  </td>
                  <td className="px-5 py-3">
                    <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                      {r.course_code}
                    </span>
                    <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">{r.course_name}</span>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600 dark:text-slate-300">{r.room_name}</td>
                  <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{r.method}</td>
                  <td className={cn('px-5 py-3 text-xs font-semibold', STATUS_TEXT[r.status] || '')}>
                    {r.status}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {r.flags.length > 0
                      ? r.flags.join(', ')
                      : r.distance_meters !== null
                      ? `${Math.round(r.distance_meters)}m · Verified`
                      : 'Verified'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

const FacultyAttendanceView: React.FC = () => {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'sessions' | 'report' | 'defaulters'>('sessions');
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(true);

  // Start Session modal
  const [startOpen, setStartOpen] = useState(false);
  const [startForm, setStartForm] = useState({
    courseId: '',
    sectionId: '',
    roomId: '',
    date: todayIsoDate(),
    geofenceRequired: false,
    deviceBindingRequired: true,
    rotationSeconds: 20,
    lateAfterMinutes: 10,
    durationMinutes: 45,
  });

  // Post-close manual edit modal
  const [editTarget, setEditTarget] = useState<{
    recordId?: string;
    studentId: string;
    studentName: string;
    currentStatus: string;
  } | null>(null);
  const [editStatus, setEditStatus] = useState<'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED'>('PRESENT');
  const [editReason, setEditReason] = useState('');

  // Report & Defaulters state
  const [reportCourseId, setReportCourseId] = useState('');
  const [reportData, setReportData] = useState<{
    course: { code: string; name: string };
    threshold: number;
    rows: Array<{
      studentId: string;
      rollNo: string;
      studentName: string;
      sectionName: string;
      attended: number;
      total: number;
      percentage: number;
      health: string;
    }>;
  } | null>(null);
  const [defaulters, setDefaulters] = useState<
    Array<{
      courseCode: string;
      rollNo: string;
      studentName: string;
      sectionName: string;
      attended: number;
      total: number;
      percentage: number;
      mustAttend: number;
    }>
  >([]);

  const loadSessions = useCallback(async () => {
    try {
      const [sessRes, catRes] = await Promise.all([
        apiFetch<{ sessions: SessionSummary[] }>('/attendance/sessions'),
        apiFetch<CatalogData>('/catalog'),
      ]);
      setSessions(sessRes.sessions);
      setCatalog(catRes);
      if (!selectedId && sessRes.sessions.length > 0) {
        setSelectedId(sessRes.sessions[0].id);
      }
      if (!startForm.courseId && catRes.courses.length > 0) {
        setStartForm((prev) => ({
          ...prev,
          courseId: catRes.courses[0].id,
          sectionId: catRes.sections[0]?.id || '',
          roomId: catRes.rooms[0]?.id || '',
        }));
      }
      if (!reportCourseId && catRes.courses.length > 0) {
        setReportCourseId(catRes.courses[0].id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load sessions');
    } finally {
      setLoading(false);
    }
  }, [selectedId, startForm.courseId, reportCourseId]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const d = await apiFetch<SessionDetail>(`/attendance/sessions/${id}`);
      setDetail(d);
    } catch {
      // ignore transient
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (!selectedId) return;
    void loadDetail(selectedId);

    const socket = getSocket();
    if (!socket) return;
    socket.emit('attendance:subscribe', selectedId);

    const onUpdate = (payload: { sessionId?: string }) => {
      if (!payload.sessionId || payload.sessionId === selectedId) {
        void loadDetail(selectedId);
        void loadSessions();
      }
    };
    socket.on('attendance:checkin', onUpdate);
    socket.on('attendance:flagged', onUpdate);
    socket.on('attendance:closed', onUpdate);

    return () => {
      socket.emit('attendance:unsubscribe', selectedId);
      socket.off('attendance:checkin', onUpdate);
      socket.off('attendance:flagged', onUpdate);
      socket.off('attendance:closed', onUpdate);
    };
  }, [selectedId, loadDetail, loadSessions]);

  useEffect(() => {
    if (tab === 'report' && reportCourseId) {
      apiFetch<typeof reportData>(`/attendance/courses/${reportCourseId}/report`)
        .then(setReportData)
        .catch(() => setReportData(null));
    } else if (tab === 'defaulters') {
      apiFetch<{ defaulters: typeof defaulters }>('/attendance/defaulters')
        .then((r) => setDefaulters(r.defaulters))
        .catch(() => setDefaulters([]));
    }
  }, [tab, reportCourseId]);

  const handleStartSession = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ sessionId: string }>('/attendance/sessions', {
        method: 'POST',
        body: JSON.stringify({
          ...startForm,
          mode: 'QR_MANUAL',
          rotationSeconds: Number(startForm.rotationSeconds),
          lateAfterMinutes: Number(startForm.lateAfterMinutes),
          durationMinutes: Number(startForm.durationMinutes),
        }),
      });
      toast.success('QR attendance session started');
      setStartOpen(false);
      setSelectedId(res.sessionId);
      await loadSessions();
      await loadDetail(res.sessionId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to start session');
    }
  };

  const handleCloseSession = async (id: string) => {
    try {
      await apiFetch(`/attendance/sessions/${id}/close`, { method: 'POST' });
      toast.success('Session closed. Unchecked students marked ABSENT.');
      await loadSessions();
      await loadDetail(id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to close session');
    }
  };

  const handleReviewPending = async (recordId: string, decision: 'APPROVE' | 'REJECT') => {
    try {
      await apiFetch(`/attendance/records/${recordId}/approve-pending`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      toast.success(decision === 'APPROVE' ? 'Check-in approved' : 'Check-in rejected');
      if (selectedId) await loadDetail(selectedId);
      await loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    }
  };

  const handleMarkAll = async (status: 'PRESENT' | 'ABSENT') => {
    if (!selectedId) return;
    try {
      await apiFetch(`/attendance/sessions/${selectedId}/mark-all`, {
        method: 'POST',
        body: JSON.stringify({ status, reason: `Faculty bulk mark ${status}` }),
      });
      toast.success(`All enrolled students marked ${status}`);
      await loadDetail(selectedId);
      await loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bulk mark failed');
    }
  };

  const handleManualSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || !selectedId) return;
    try {
      if (editTarget.recordId) {
        await apiFetch(`/attendance/records/${editTarget.recordId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: editStatus, reason: editReason }),
        });
      } else {
        await apiFetch(`/attendance/sessions/${selectedId}/manual`, {
          method: 'POST',
          body: JSON.stringify({
            studentId: editTarget.studentId,
            status: editStatus,
            reason: editReason || 'Manual faculty mark',
          }),
        });
      }
      toast.success(`Updated ${editTarget.studentName} to ${editStatus}`);
      setEditTarget(null);
      setEditReason('');
      await loadDetail(selectedId);
      await loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update attendance');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            QR Attendance Console
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Start rotating signed QR sessions, review live anti-proxy flags, and export verified attendance sheets.
          </p>
        </div>
        <Button onClick={() => setStartOpen(true)}>
          <Play className="h-4 w-4" />
          Start QR Session
        </Button>
      </div>

      {/* Mode Tabs */}
      <div className="flex items-center gap-6 border-b border-slate-200 dark:border-slate-800 text-sm">
        {[
          { key: 'sessions', label: 'Live & Recent Sessions' },
          { key: 'report', label: 'Course Sheet Report' },
          { key: 'defaulters', label: 'Shortage Defaulters' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as typeof tab)}
            className={cn(
              'pb-3 font-medium transition-colors border-b-2 -mb-px cursor-pointer',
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
      ) : tab === 'sessions' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left rail: Sessions */}
          <div className="lg:col-span-4 space-y-2.5">
            {sessions.length === 0 ? (
              <EmptyState
                title="No attendance sessions yet"
                description="Start your first rotating QR session to begin capturing live attendance."
              />
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedId(s.id)}
                  className={cn(
                    'w-full text-left rounded-xl border p-4 transition-colors cursor-pointer',
                    selectedId === s.id
                      ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/30 dark:border-blue-500'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                      {s.course_code} · {s.section_name}
                    </span>
                    <span
                      className={cn(
                        'text-xs font-semibold',
                        s.status === 'OPEN'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      )}
                    >
                      {s.status}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {s.course_name}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>
                      {s.date} · {s.room_name}
                    </span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {s.checked_in_count}/{s.total_enrolled}
                    </span>
                  </div>
                  {s.flagged_count > 0 && (
                    <div className="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 tabular-nums">
                      {s.flagged_count} flagged / pending review
                    </div>
                  )}
                </button>
              ))
            )}
          </div>

          {/* Right pane: Live Session Roster */}
          <div className="lg:col-span-8 space-y-4">
            {!detail ? (
              <EmptyState title="Select a session" description="Choose an attendance session from the left panel." />
            ) : (
              <>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                        {detail.session.course_code} · {detail.session.section_name} · {detail.session.date}
                      </div>
                      <h2 className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                        {detail.session.course_name}
                      </h2>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {detail.session.room_name} ({detail.session.building}) · Rotation {detail.session.rotation_seconds}s ·{' '}
                        {detail.session.geofence_required ? `Geofence ${detail.session.radius_meters}m` : 'Geofence optional'} ·{' '}
                        {detail.session.device_binding_required ? 'Device binding ON' : 'Device binding OFF'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {detail.session.status === 'OPEN' && (
                        <>
                          <Button onClick={() => navigate(`/projector/${detail.session.id}`)}>
                            <Monitor className="h-4 w-4" />
                            Projector View
                          </Button>
                          <Button variant="danger" onClick={() => handleCloseSession(detail.session.id)}>
                            <Square className="h-4 w-4" />
                            Close Session
                          </Button>
                        </>
                      )}
                      <Button variant="outline" size="sm" onClick={() => handleMarkAll('PRESENT')}>
                        <UserCheck className="h-4 w-4" />
                        Mark All Present
                      </Button>
                    </div>
                  </div>

                  <div className="mt-5 grid grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Checked In</div>
                      <div className="mt-0.5 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {detail.summary.checkedIn} / {detail.summary.totalEnrolled}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Flagged / Pending</div>
                      <div className="mt-0.5 text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
                        {detail.summary.flagged}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Not Checked In</div>
                      <div className="mt-0.5 text-xl font-bold font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {detail.summary.notCheckedIn}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Flagged / Pending Review */}
                {detail.flagged.length > 0 && (
                  <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-5">
                    <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-300">
                      <ShieldAlert className="h-4 w-4" />
                      Flagged & Pending Verification ({detail.flagged.length})
                    </div>
                    <div className="mt-3 divide-y divide-amber-200/70 dark:divide-amber-900/40">
                      {detail.flagged.map((rec) => (
                        <div key={rec.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                          <div>
                            <div className="text-sm font-medium text-slate-900 dark:text-white">
                              {rec.student_name}{' '}
                              <span className="font-mono text-xs text-slate-500">{rec.roll_no}</span>
                            </div>
                            <div className="text-xs text-amber-800 dark:text-amber-400">
                              Flags: {rec.flags.join(', ') || 'Pending review'}
                              {rec.distance_meters !== null ? ` · Distance: ${Math.round(rec.distance_meters)}m` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button size="sm" onClick={() => handleReviewPending(rec.id, 'APPROVE')}>
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => handleReviewPending(rec.id, 'REJECT')}>
                              <X className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Checked-in & Not Checked-in Lists */}
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="border-b border-slate-200 dark:border-slate-800 px-4 py-3 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Checked In ({detail.checkedIn.length})
                    </div>
                    <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {detail.checkedIn.map((rec) => (
                        <div key={rec.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                              {rec.student_name}
                            </div>
                            <div className="text-xs font-mono text-slate-500 tabular-nums">
                              {rec.roll_no} · {rec.method}
                              {rec.checked_in_at ? ` · ${formatDateTime(rec.checked_in_at)}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={cn('text-xs font-semibold', STATUS_TEXT[rec.status] || '')}>
                              {rec.status}
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setEditTarget({
                                  recordId: rec.id,
                                  studentId: rec.student_id,
                                  studentName: rec.student_name,
                                  currentStatus: rec.status,
                                });
                                setEditStatus(rec.status as 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED');
                              }}
                            >
                              Edit
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="border-b border-slate-200 dark:border-slate-800 px-4 py-3 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Not Checked In / Absent ({detail.notCheckedIn.length})
                    </div>
                    <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {detail.notCheckedIn.map((st) => (
                        <div key={st.student_id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                              {st.student_name}
                            </div>
                            <div className="text-xs font-mono text-slate-500 tabular-nums">{st.roll_no}</div>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditTarget({
                                studentId: st.student_id,
                                studentName: st.student_name,
                                currentStatus: 'ABSENT',
                              });
                              setEditStatus('PRESENT');
                            }}
                          >
                            Mark
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      ) : tab === 'report' ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
            <div className="w-72">
              <Select
                value={reportCourseId}
                onChange={(e) => setReportCourseId(e.target.value)}
                aria-label="Select course for attendance sheet"
              >
                {catalog?.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  apiDownloadBlob(
                    `/attendance/export.csv?courseId=${encodeURIComponent(reportCourseId)}`,
                    `attendance-${reportData?.course.code || 'report'}.csv`
                  )
                }
              >
                <Download className="h-4 w-4" />
                Export CSV
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  apiDownloadBlob(
                    `/attendance/export.pdf?courseId=${encodeURIComponent(reportCourseId)}`,
                    `attendance-${reportData?.course.code || 'report'}.pdf`
                  )
                }
              >
                <FileText className="h-4 w-4" />
                Export PDF
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="px-5 py-3 font-medium">Roll No</th>
                  <th className="px-5 py-3 font-medium">Student</th>
                  <th className="px-5 py-3 font-medium">Section</th>
                  <th className="px-5 py-3 font-medium text-right">Attended</th>
                  <th className="px-5 py-3 font-medium text-right">Percentage</th>
                  <th className="px-5 py-3 font-medium">Standing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {reportData?.rows.map((r) => (
                  <tr key={r.studentId}>
                    <td className="px-5 py-3 font-mono text-xs tabular-nums">{r.rollNo}</td>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">{r.studentName}</td>
                    <td className="px-5 py-3 text-xs text-slate-500">{r.sectionName}</td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      {r.attended}/{r.total}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                      {r.percentage.toFixed(1)}%
                    </td>
                    <td
                      className={cn(
                        'px-5 py-3 text-xs font-semibold',
                        r.health === 'SHORTAGE'
                          ? 'text-red-600 dark:text-red-400'
                          : r.health === 'WARNING'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      )}
                    >
                      {r.health}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Students Below Threshold ({defaulters.length})
            </h2>
          </div>
          {defaulters.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No defaulters found" description="All enrolled students meet the attendance threshold." />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                    <th className="px-5 py-3 font-medium">Course</th>
                    <th className="px-5 py-3 font-medium">Roll No</th>
                    <th className="px-5 py-3 font-medium">Student</th>
                    <th className="px-5 py-3 font-medium text-right">Attended</th>
                    <th className="px-5 py-3 font-medium text-right">Rate</th>
                    <th className="px-5 py-3 font-medium text-right">Must Attend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {defaulters.map((d, i) => (
                    <tr key={`${d.courseCode}-${d.rollNo}-${i}`}>
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                        {d.courseCode}
                      </td>
                      <td className="px-5 py-3 font-mono text-xs tabular-nums">{d.rollNo}</td>
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">
                        {d.studentName} <span className="text-xs text-slate-500">· {d.sectionName}</span>
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                        {d.attended}/{d.total}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-xs font-semibold text-red-600 dark:text-red-400 tabular-nums">
                        {d.percentage.toFixed(1)}%
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                        {d.mustAttend} classes
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Start QR Session Modal */}
      <Modal
        open={startOpen}
        onClose={() => setStartOpen(false)}
        title="Start Rotating QR Attendance Session"
        description="Generates a cryptographically signed rotating QR code and 6-digit fallback code."
      >
        <form onSubmit={handleStartSession} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Course</Label>
              <Select
                value={startForm.courseId}
                onChange={(e) => setStartForm((p) => ({ ...p, courseId: e.target.value }))}
                required
              >
                {catalog?.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Section</Label>
              <Select
                value={startForm.sectionId}
                onChange={(e) => setStartForm((p) => ({ ...p, sectionId: e.target.value }))}
                required
              >
                {catalog?.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Classroom</Label>
              <Select
                value={startForm.roomId}
                onChange={(e) => setStartForm((p) => ({ ...p, roomId: e.target.value }))}
                required
              >
                {catalog?.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.building})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Date</Label>
              <Input
                type="date"
                value={startForm.date}
                onChange={(e) => setStartForm((p) => ({ ...p, date: e.target.value }))}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>Rotation (sec)</Label>
              <Input
                type="number"
                min={10}
                max={60}
                value={startForm.rotationSeconds}
                onChange={(e) => setStartForm((p) => ({ ...p, rotationSeconds: Number(e.target.value) }))}
              />
            </div>
            <div>
              <Label>Late after (min)</Label>
              <Input
                type="number"
                min={0}
                max={60}
                value={startForm.lateAfterMinutes}
                onChange={(e) => setStartForm((p) => ({ ...p, lateAfterMinutes: Number(e.target.value) }))}
              />
            </div>
            <div>
              <Label>Auto-close (min)</Label>
              <Input
                type="number"
                min={5}
                max={180}
                value={startForm.durationMinutes}
                onChange={(e) => setStartForm((p) => ({ ...p, durationMinutes: Number(e.target.value) }))}
              />
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={startForm.geofenceRequired}
                onChange={(e) => setStartForm((p) => ({ ...p, geofenceRequired: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300"
              />
              Require classroom geofence verification (raw GPS is never stored)
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={startForm.deviceBindingRequired}
                onChange={(e) => setStartForm((p) => ({ ...p, deviceBindingRequired: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300"
              />
              Hold unregistered secondary devices as PENDING for review
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setStartOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Start Session</Button>
          </div>
        </form>
      </Modal>

      {/* Manual Edit Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Update Attendance — ${editTarget?.studentName || ''}`}
        description={
          detail?.session.status === 'CLOSED'
            ? 'Session is closed: a reason is mandatory and recorded in the audit log.'
            : 'Update this student’s status for the selected session.'
        }
      >
        <form onSubmit={handleManualSave} className="space-y-4">
          <div>
            <Label>Status</Label>
            <Select
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED')}
            >
              <option value="PRESENT">PRESENT</option>
              <option value="LATE">LATE</option>
              <option value="EXCUSED">EXCUSED</option>
              <option value="ABSENT">ABSENT</option>
            </Select>
          </div>
          <div>
            <Label>
              Audit Reason {detail?.session.status === 'CLOSED' ? '(Required)' : '(Optional)'}
            </Label>
            <Input
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              placeholder="e.g., Medical note verified or scanner hardware issue"
              required={detail?.session.status === 'CLOSED'}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit">Save Attendance</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

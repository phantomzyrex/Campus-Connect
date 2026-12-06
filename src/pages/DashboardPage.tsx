import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  CalendarCheck2,
  ClipboardCheck,
  Clock,
  Megaphone,
  Play,
  QrCode,
  Shield,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatBytes, formatDateTime, formatShortDate } from '../lib/utils.ts';
import { formatMinutes, WEEKDAYS } from '../shared/types.ts';
import { useAuthStore } from '../store/authStore.ts';
import { Button, ProgressRing, SkeletonRows } from '../components/ui/Primitives.tsx';

export const DashboardPage: React.FC = () => {
  const { user, settings } = useAuthStore();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);

  const [timetable, setTimetable] = useState<{
    slots: Array<Record<string, unknown>>;
    now: { dateStr: string; weekday: number; minutesOfDay: number };
  } | null>(null);
  const [studentAtt, setStudentAtt] = useState<{
    overall: { percentage: number; health: 'GOOD' | 'WARNING' | 'SHORTAGE'; attendedEffective: number; denominatorEffective: number };
    courses: Array<{
      courseId: string;
      courseCode: string;
      courseName: string;
      percentage: number;
      canMiss: number;
      mustAttend: number;
      health: 'GOOD' | 'WARNING' | 'SHORTAGE';
    }>;
  } | null>(null);
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [notes, setNotes] = useState<Array<Record<string, unknown>>>([]);
  const [announcements, setAnnouncements] = useState<Array<Record<string, unknown>>>([]);
  const [facultySessions, setFacultySessions] = useState<Array<Record<string, unknown>>>([]);
  const [defaulters, setDefaulters] = useState<Array<Record<string, unknown>>>([]);
  const [pendingLeave, setPendingLeave] = useState<Array<Record<string, unknown>>>([]);
  const [adminOverview, setAdminOverview] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    setLoading(true);

    const load = async () => {
      try {
        const [ttRes, annRes] = await Promise.all([
          apiFetch<{ slots: Array<Record<string, unknown>>; now: { dateStr: string; weekday: number; minutesOfDay: number } }>('/timetable/me'),
          apiFetch<{ announcements: Array<Record<string, unknown>> }>('/announcements'),
        ]);
        if (!active) return;
        setTimetable(ttRes);
        setAnnouncements(annRes.announcements.slice(0, 4));

        if (user.role === 'STUDENT') {
          const [attRes, tktRes, notesRes] = await Promise.all([
            apiFetch<typeof studentAtt>('/attendance/me'),
            apiFetch<{ tickets: Array<Record<string, unknown>> }>('/my/tickets'),
            apiFetch<{ notes: Array<Record<string, unknown>> }>('/courses/all/notes'),
          ]);
          if (!active) return;
          setStudentAtt(attRes);
          setTickets(tktRes.tickets.slice(0, 4));
          setNotes(notesRes.notes.slice(0, 4));
        } else if (user.role === 'FACULTY') {
          const [sessRes, defRes, lvRes] = await Promise.all([
            apiFetch<{ sessions: Array<Record<string, unknown>> }>('/attendance/sessions'),
            apiFetch<{ defaulters: Array<Record<string, unknown>> }>('/attendance/defaulters'),
            apiFetch<{ requests: Array<Record<string, unknown>> }>('/leave/pending?status=PENDING'),
          ]);
          if (!active) return;
          setFacultySessions(sessRes.sessions.slice(0, 5));
          setDefaulters(defRes.defaulters.slice(0, 6));
          setPendingLeave(lvRes.requests);
        } else if (user.role === 'ADMIN') {
          const [ovRes, sessRes] = await Promise.all([
            apiFetch<Record<string, unknown>>('/analytics/overview'),
            apiFetch<{ sessions: Array<Record<string, unknown>> }>('/attendance/sessions'),
          ]);
          if (!active) return;
          setAdminOverview(ovRes);
          setFacultySessions(sessRes.sessions.slice(0, 6));
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    load();
    return () => {
      active = false;
    };
  }, [user]);

  if (!user) return null;
  if (loading) return <SkeletonRows rows={6} />;

  // Resolve today's classes (fallback to Monday if Sunday so users always see an upcoming schedule preview)
  const effectiveDay = timetable?.now.weekday === 0 ? 1 : timetable?.now.weekday || 1;
  const isShowingNextMonday = timetable?.now.weekday === 0;
  const todaysSlots = (timetable?.slots || []).filter((s) => Number(s.weekday) === effectiveDay);
  const nowMinutes = timetable?.now.minutesOfDay || 600;

  return (
    <div className="space-y-6">
      {/* Greeting & Single Primary Action */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {WEEKDAYS[timetable?.now.weekday ?? 1]} · {timetable?.now.dateStr} · {settings?.name || 'CampusConnect'}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Welcome back, {user.name.split(' ')[0]}
          </h1>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {user.role === 'STUDENT' && (
            <Button onClick={() => navigate('/scan')}>
              <QrCode className="h-4 w-4" />
              Scan Attendance QR
            </Button>
          )}
          {user.role === 'FACULTY' && (
            <Button onClick={() => navigate('/attendance')}>
              <Play className="h-4 w-4" />
              Start Attendance Session
            </Button>
          )}
          {user.role === 'ADMIN' && (
            <Button onClick={() => navigate('/admin')}>
              <Shield className="h-4 w-4" />
              Open Admin Console
            </Button>
          )}
        </div>
      </div>

      {/* ADMIN OVERVIEW KPI STRIP */}
      {user.role === 'ADMIN' && adminOverview && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Users</div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {Object.values((adminOverview.users as Record<string, number>) || {}).reduce((a, b) => a + b, 0)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {(adminOverview.users as Record<string, number>)?.STUDENT || 0} students ·{' '}
              {(adminOverview.users as Record<string, number>)?.FACULTY || 0} faculty
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Campus Attendance Rate</div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              {String(adminOverview.overallAttendanceRate)}%
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {String(adminOverview.activeSessions)} live session(s) running
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending Approvals</div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
              {Number((adminOverview.pendingApprovals as Record<string, number>)?.events || 0) +
                Number((adminOverview.pendingApprovals as Record<string, number>)?.notes || 0) +
                Number((adminOverview.pendingApprovals as Record<string, number>)?.leave || 0)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {(adminOverview.pendingApprovals as Record<string, number>)?.events || 0} events ·{' '}
              {(adminOverview.pendingApprovals as Record<string, number>)?.notes || 0} notes ·{' '}
              {(adminOverview.pendingApprovals as Record<string, number>)?.leave || 0} leave
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Notes Storage Used</div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {formatBytes(Number(adminOverview.storageBytes || 0))}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {(adminOverview.systemHealth as Record<string, number>)?.onlineUsers || 1} connected right now
            </div>
          </div>
        </div>
      )}

      {/* STUDENT DASHBOARD */}
      {user.role === 'STUDENT' && studentAtt && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left 2 cols: Today's Schedule + Course Attendance */}
          <div className="lg:col-span-2 space-y-6 min-w-0">
            {/* Today's Classes Widget */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {isShowingNextMonday ? "Monday's Upcoming Schedule" : "Today's Classes"}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {todaysSlots.length} scheduled sessions · {user.studentProfile?.sectionName}
                  </p>
                </div>
                <Link
                  to="/timetable"
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                >
                  Full timetable <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              {todaysSlots.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">No classes scheduled today.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {todaysSlots.map((slot) => {
                    const start = Number(slot.start_minutes);
                    const end = Number(slot.end_minutes);
                    const isNow = !isShowingNextMonday && nowMinutes >= start && nowMinutes < end;
                    const isNext = !isShowingNextMonday && start > nowMinutes && start - nowMinutes <= 90;

                    return (
                      <div key={String(slot.id)} className="py-3 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs text-slate-500">
                            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                              {formatMinutes(start)} – {formatMinutes(end)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{String(slot.room_name)}</span>
                            {isNow && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                  In progress now
                                </span>
                              </>
                            )}
                            {isNext && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-blue-700 dark:text-blue-400">Up next</span>
                              </>
                            )}
                          </div>
                          <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {String(slot.course_code)} — {String(slot.course_name)}
                          </div>
                          <div className="text-xs text-slate-500">{String(slot.faculty_name)}</div>
                        </div>
                        <Link
                          to="/scan"
                          className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                        >
                          Check in
                        </Link>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Course Attendance Rings */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Attendance by Course
                  </h2>
                  <p className="text-xs text-slate-500">
                    Overall {studentAtt.overall.percentage}% ({studentAtt.overall.attendedEffective}/
                    {studentAtt.overall.denominatorEffective} sessions) · Minimum required{' '}
                    {settings?.attendanceThreshold ?? 75}%
                  </p>
                </div>
                <Link
                  to="/attendance"
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                >
                  Details & heatmap <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {studentAtt.courses.map((c) => (
                  <div
                    key={c.courseId}
                    className="flex items-center gap-4 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5"
                  >
                    <ProgressRing percentage={c.percentage} health={c.health} size={58} strokeWidth={5} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {c.courseCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            c.health === 'SHORTAGE'
                              ? 'font-semibold text-red-600 dark:text-red-400'
                              : c.health === 'WARNING'
                              ? 'font-semibold text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {c.health === 'SHORTAGE'
                            ? `Need ${c.mustAttend} more`
                            : c.health === 'WARNING'
                            ? 'Near cutoff'
                            : `Can miss ${c.canMiss}`}
                        </span>
                      </div>
                      <div className="mt-0.5 text-sm font-medium text-slate-900 dark:text-white truncate">
                        {c.courseName}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Right column: Tickets, New Notes, Notices */}
          <div className="space-y-6 min-w-0">
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">My Event Tickets</h2>
                <Link to="/events" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                  All events
                </Link>
              </div>
              {tickets.length === 0 ? (
                <p className="text-xs text-slate-500">No upcoming event registrations yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {tickets.map((t) => (
                    <div key={String(t.id)} className="py-2.5">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {String(t.title)}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono">{String(t.ticket_code)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{String(t.status)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Course Notes</h2>
                <Link to="/notes" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                  Library
                </Link>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {notes.map((n) => (
                  <Link key={String(n.id)} to="/notes" className="block py-2.5 hover:opacity-80">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {String(n.title)}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {String(n.course_code)} · {String(n.uploader_name)} · {Number(n.downloads)} downloads
                    </div>
                  </Link>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Notices</h2>
                <Link to="/announcements" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                  View all
                </Link>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {announcements.map((a) => (
                  <Link key={String(a.id)} to="/announcements" className="block py-2.5 hover:opacity-80">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 line-clamp-1">
                      {String(a.title)}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {String(a.priority) === 'URGENT' ? 'Urgent · ' : ''}
                      {String(a.author_name)} · {formatShortDate(String(a.created_at))}
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* FACULTY & ADMIN OPERATIONAL PANELS */}
      {user.role !== 'STUDENT' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6 min-w-0">
            {/* Today's Classes with Start Attendance CTA */}
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {user.role === 'FACULTY'
                      ? isShowingNextMonday
                        ? "Monday's Teaching Schedule"
                        : "Today's Teaching Schedule"
                      : 'Recent & Active Attendance Sessions'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    One-click launch into rotating QR projector view and live check-in feed
                  </p>
                </div>
                <Link to="/attendance" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                  Manage all
                </Link>
              </div>

              {user.role === 'FACULTY' ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {todaysSlots.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">No scheduled slots for this day.</p>
                  ) : (
                    todaysSlots.map((slot) => (
                      <div key={String(slot.id)} className="py-3 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-xs text-slate-500 font-mono tabular-nums">
                            {formatMinutes(Number(slot.start_minutes))} – {formatMinutes(Number(slot.end_minutes))} ·{' '}
                            {String(slot.room_name)} · {String(slot.section_name)}
                          </div>
                          <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {String(slot.course_code)} — {String(slot.course_name)}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          onClick={() =>
                            navigate('/attendance', {
                              state: {
                                startSlot: {
                                  slotId: slot.id,
                                  courseId: slot.course_id,
                                  sectionId: slot.section_id,
                                  roomId: slot.room_id,
                                },
                              },
                            })
                          }
                        >
                          <Play className="h-3.5 w-3.5" />
                          Start QR
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {facultySessions.map((sess) => (
                    <div key={String(sess.id)} className="py-3 flex items-center justify-between gap-4">
                      <div>
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          {String(sess.course_code)} · {String(sess.section_name)}
                        </div>
                        <div className="text-xs text-slate-500">
                          {String(sess.faculty_name)} · {String(sess.date)} · {String(sess.status)}
                        </div>
                      </div>
                      <div className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                        {Number(sess.checked_in_count)}/{Number(sess.total_enrolled)} present
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Students below threshold (Faculty) OR Department Attendance (Admin) */}
            {user.role === 'FACULTY' ? (
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Students Below {settings?.attendanceThreshold ?? 75}% Threshold
                    </h2>
                    <p className="text-xs text-slate-500">Early intervention alerts across your courses</p>
                  </div>
                  <Link to="/attendance" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                    Full defaulter sheet
                  </Link>
                </div>
                {defaulters.length === 0 ? (
                  <p className="text-xs text-slate-500">All students are currently above threshold.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                          <th className="pb-2 font-medium">Roll No</th>
                          <th className="pb-2 font-medium">Student</th>
                          <th className="pb-2 font-medium">Course</th>
                          <th className="pb-2 font-medium text-right">Attendance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {defaulters.map((d, idx) => (
                          <tr key={`${String(d.studentId)}-${String(d.courseId)}-${idx}`}>
                            <td className="py-2.5 font-mono text-xs text-slate-600 dark:text-slate-400">
                              {String(d.rollNo)}
                            </td>
                            <td className="py-2.5 font-medium text-slate-900 dark:text-slate-100">
                              {String(d.studentName)}
                            </td>
                            <td className="py-2.5 text-xs text-slate-600 dark:text-slate-400">
                              {String(d.courseCode)} · {String(d.sectionName)}
                            </td>
                            <td className="py-2.5 text-right font-mono text-xs font-semibold text-red-600 dark:text-red-400 tabular-nums">
                              {Number(d.percentage).toFixed(1)}% ({Number(d.attended)}/{Number(d.total)})
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            ) : (
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Attendance Rate by Department
                  </h2>
                  <Link to="/analytics" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                    Full analytics
                  </Link>
                </div>
                <div className="space-y-3">
                  {((adminOverview?.departmentAttendance as Array<{ code: string; name: string; rate: number; records: number }>) || []).map(
                    (dept) => (
                      <div key={dept.code} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            {dept.code} — {dept.name}
                          </span>
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {dept.rate}% ({dept.records} records)
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-700 dark:bg-blue-500"
                            style={{ width: `${Math.min(100, dept.rate)}%` }}
                          />
                        </div>
                      </div>
                    )
                  )}
                </div>
              </section>
            )}
          </div>

          {/* Right Action Queue Column */}
          <div className="space-y-6 min-w-0">
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
                Quick Links & Queues
              </h2>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                <Link to="/leave" className="flex items-center justify-between py-2.5 hover:text-blue-700 dark:hover:text-blue-400">
                  <span className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-slate-400" />
                    Pending Leave Requests
                  </span>
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {user.role === 'ADMIN'
                      ? Number((adminOverview?.pendingApprovals as Record<string, number>)?.leave || 0)
                      : pendingLeave.length}
                  </span>
                </Link>
                <Link to="/notes" className="flex items-center justify-between py-2.5 hover:text-blue-700 dark:hover:text-blue-400">
                  <span className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-slate-400" />
                    Notes Moderation Queue
                  </span>
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {user.role === 'ADMIN'
                      ? Number((adminOverview?.pendingApprovals as Record<string, number>)?.notes || 0)
                      : 'Open'}
                  </span>
                </Link>
                <Link to="/events" className="flex items-center justify-between py-2.5 hover:text-blue-700 dark:hover:text-blue-400">
                  <span className="flex items-center gap-2">
                    <CalendarCheck2 className="h-4 w-4 text-slate-400" />
                    Event Approvals & Live Ops
                  </span>
                  <span className="font-mono text-xs font-semibold tabular-nums">
                    {user.role === 'ADMIN'
                      ? Number((adminOverview?.pendingApprovals as Record<string, number>)?.events || 0)
                      : 'View'}
                  </span>
                </Link>
                <Link to="/analytics" className="flex items-center justify-between py-2.5 hover:text-blue-700 dark:hover:text-blue-400">
                  <span className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-slate-400" />
                    Trends & Reports
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Latest Notices</h2>
                <Link to="/announcements" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
                  Post / View
                </Link>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {announcements.map((a) => (
                  <div key={String(a.id)} className="py-2.5">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 line-clamp-1">
                      {String(a.title)}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {String(a.author_name)} · {formatDateTime(String(a.created_at))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};

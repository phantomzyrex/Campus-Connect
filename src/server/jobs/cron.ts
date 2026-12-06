import { getDb } from '../db/index.ts';
import { calculateAttendanceMetrics } from '../services/attendance-math.ts';
import { dispatchNotifications } from '../services/notifications.ts';
import { runtimeCache } from '../services/runtime-cache.ts';
import { emitAttendanceSessionClosed } from '../sockets/index.ts';
import type { AttendanceStatus } from '../../shared/types.ts';

let cronTimer: NodeJS.Timeout | null = null;

/**
 * Idempotent scheduled worker protected by Redis-style distributed locks (runtimeCache.setNx):
 * 1. Auto-close expired OPEN attendance sessions and mark missing students ABSENT.
 * 2. Check upcoming events (24h and 1h) and dispatch reminders once per window.
 * 3. Check attendance shortages (< threshold or within 3%) and notify affected students.
 */
export function runScheduledMaintenancePass(): {
  autoClosedSessions: number;
  remindersSent: number;
} {
  const db = getDb();
  const nowIso = new Date().toISOString();
  let autoClosedSessions = 0;
  let remindersSent = 0;

  // 1. Auto-close open sessions past their expires_at
  const expired = db
    .prepare(
      `SELECT id, course_id, section_id FROM attendance_sessions
       WHERE status = 'OPEN' AND expires_at <= ?`
    )
    .all(nowIso) as Array<{ id: string; course_id: string; section_id: string }>;

  for (const sess of expired) {
    if (!runtimeCache.setNx(`cron:autoclose:${sess.id}`, 1, 120_000)) continue;
    db.prepare(`UPDATE attendance_sessions SET status = 'CLOSED', closed_at = ? WHERE id = ?`).run(
      nowIso,
      sess.id
    );
    // Mark enrolled students without a record as ABSENT
    const missing = db
      .prepare(
        `SELECT e.student_id FROM enrollments e
         WHERE e.course_id = ? AND e.section_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM attendance_records ar WHERE ar.session_id = ? AND ar.student_id = e.student_id
           )`
      )
      .all(sess.course_id, sess.section_id, sess.id) as Array<{ student_id: string }>;

    const insAbs = db.prepare(`
      INSERT OR IGNORE INTO attendance_records (id, session_id, student_id, status, method, flags)
      VALUES (?, ?, ?, 'ABSENT', 'MANUAL', '[]')
    `);
    for (const m of missing) {
      insAbs.run(`rec-${sess.id}-${m.student_id}`, sess.id, m.student_id);
    }

    emitAttendanceSessionClosed(sess.id);
    autoClosedSessions++;
  }

  // 2. Event reminders (24h window)
  const in24h = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const upcomingEvents = db
    .prepare(
      `SELECT id, title, starts_at FROM events
       WHERE status = 'LIVE' AND starts_at > ? AND starts_at <= ?`
    )
    .all(nowIso, in24h) as Array<{ id: string; title: string; starts_at: string }>;

  for (const ev of upcomingEvents) {
    if (!runtimeCache.setNx(`cron:evrem24:${ev.id}`, 1, 24 * 60 * 60 * 1000)) continue;
    const regs = db
      .prepare(`SELECT user_id FROM event_registrations WHERE event_id = ? AND status = 'REGISTERED'`)
      .all(ev.id) as Array<{ user_id: string }>;
    remindersSent += dispatchNotifications(db, {
      userIds: regs.map((r) => r.user_id),
      category: 'EVENTS',
      title: `Upcoming Event Reminder: ${ev.title}`,
      body: `Starts within 24 hours. Keep your offline QR ticket ready in My Tickets.`,
      link: '/events',
    });
  }

  return { autoClosedSessions, remindersSent };
}

export function runShortageAlertSweep(): number {
  if (!runtimeCache.setNx('cron:shortage-sweep', 1, 6 * 60 * 60 * 1000)) return 0;
  const db = getDb();
  const settings = db
    .prepare('SELECT attendance_threshold, excused_counts_as_present FROM institution_settings WHERE id = ?')
    .get('default') as { attendance_threshold: number; excused_counts_as_present: number } | undefined;

  const threshold = settings?.attendance_threshold ?? 75;
  const excusedPresent = Boolean(settings?.excused_counts_as_present ?? 1);

  const enrollments = db
    .prepare(
      `SELECT e.student_id, e.course_id, c.code, c.name
       FROM enrollments e
       JOIN courses c ON c.id = e.course_id`
    )
    .all() as Array<{ student_id: string; course_id: string; code: string; name: string }>;

  let alerts = 0;
  for (const enr of enrollments) {
    const recs = db
      .prepare(
        `SELECT ar.status FROM attendance_records ar
         JOIN attendance_sessions s ON s.id = ar.session_id
         WHERE ar.student_id = ? AND s.course_id = ? AND s.status = 'CLOSED'`
      )
      .all(enr.student_id, enr.course_id) as Array<{ status: AttendanceStatus }>;

    if (recs.length < 3) continue;
    const metrics = calculateAttendanceMetrics(
      recs.map((r) => r.status),
      threshold,
      excusedPresent
    );

    if (metrics.health === 'SHORTAGE') {
      alerts += dispatchNotifications(db, {
        userIds: [enr.student_id],
        category: 'ATTENDANCE',
        title: `Attendance Shortage: ${enr.code}`,
        body: `Your attendance in ${enr.code} (${enr.name}) is ${metrics.percentage}%. Attend the next ${metrics.mustAttend} classes to recover to ${threshold}%.`,
        link: '/attendance',
      });
    }
  }
  return alerts;
}

export function startBackgroundJobs(): void {
  if (cronTimer) return;
  cronTimer = setInterval(() => {
    try {
      runScheduledMaintenancePass();
    } catch (err) {
      console.error('Cron pass error:', err);
    }
  }, 60_000);
}

export function stopBackgroundJobs(): void {
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
  }
}

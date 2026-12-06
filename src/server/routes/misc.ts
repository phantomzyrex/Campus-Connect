import { Router } from 'express';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can } from '../policy/index.ts';
import { getOnlineUserCount } from '../sockets/index.ts';

export const miscRouter = Router();

// ---- Health Check ----
miscRouter.get('/health', (_req, res) => {
  const db = getDb();
  const usersCount = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    database: 'connected',
    usersCount,
    onlineUsers: getOnlineUserCount(),
  });
});

// ---- Notifications ----
miscRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const items = db
    .prepare(
      `SELECT * FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 60`
    )
    .all(req.actor!.id);
  const unreadCount = (
    db
      .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(req.actor!.id) as { c: number }
  ).c;
  res.json({ notifications: items, unreadCount });
});

miscRouter.patch('/notifications/:id/read', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?').run(
    new Date().toISOString(),
    req.params.id,
    req.actor!.id
  );
  res.json({ ok: true });
});

miscRouter.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(
    new Date().toISOString(),
    req.actor!.id
  );
  res.json({ ok: true });
});

// Web Push subscription endpoints
miscRouter.post('/push/subscribe', requireAuth, (req: AuthedRequest, res) => {
  const { endpoint, keys } = req.body as { endpoint?: string; keys?: Record<string, unknown> };
  if (!endpoint) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Push subscription endpoint is required');
    return;
  }
  const db = getDb();
  db.prepare(`
    INSERT INTO push_subscriptions (id, user_id, endpoint, keys, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys
  `).run(createId('push'), req.actor!.id, endpoint, JSON.stringify(keys || {}), new Date().toISOString());
  res.status(201).json({ ok: true });
});

miscRouter.delete('/push/subscribe', requireAuth, (req: AuthedRequest, res) => {
  const endpoint = String(req.body?.endpoint || '');
  const db = getDb();
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(req.actor!.id, endpoint);
  res.json({ ok: true });
});

// ---- Global Search (Ctrl+K) — strictly filtered by RBAC/ABAC access rights ----
miscRouter.get('/search', requireAuth, (req: AuthedRequest, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) {
    res.json({ query: q, courses: [], notes: [], events: [], announcements: [], students: [] });
    return;
  }

  const db = getDb();
  const actor = req.actor!;
  const like = `%${q}%`;

  const courses = db
    .prepare(
      `SELECT id, code, name, credits, type FROM courses
       WHERE LOWER(code) LIKE ? OR LOWER(name) LIKE ?
       LIMIT 8`
    )
    .all(like, like);

  // Notes filtered by enrolled courses & PUBLISHED status for students
  let notes: Array<Record<string, unknown>> = [];
  if (actor.role === 'STUDENT') {
    const enrolled = actor.enrolledCourseIds || [];
    const inClause = enrolled.length > 0 ? `n.course_id IN (${enrolled.map(() => '?').join(',')})` : '0';
    notes = db
      .prepare(
        `SELECT n.id, n.title, n.course_id, c.code AS course_code, n.status, n.downloads
         FROM notes n JOIN courses c ON c.id = n.course_id
         WHERE (${inClause} OR n.is_public_department = 1)
           AND (n.status = 'PUBLISHED' OR n.uploader_id = ?)
           AND (LOWER(n.title) LIKE ? OR LOWER(n.description) LIKE ? OR LOWER(n.tags) LIKE ?)
         LIMIT 8`
      )
      .all(...enrolled, actor.id, like, like, like) as Array<Record<string, unknown>>;
  } else {
    notes = db
      .prepare(
        `SELECT n.id, n.title, n.course_id, c.code AS course_code, n.status, n.downloads
         FROM notes n JOIN courses c ON c.id = n.course_id
         WHERE LOWER(n.title) LIKE ? OR LOWER(n.description) LIKE ? OR LOWER(n.tags) LIKE ?
         LIMIT 8`
      )
      .all(like, like, like) as Array<Record<string, unknown>>;
  }

  const events = db
    .prepare(
      `SELECT id, title, category, status, starts_at, venue_text
       FROM events
       WHERE (status IN ('LIVE','APPROVED','COMPLETED') OR ? = 'ADMIN' OR creator_id = ?)
         AND (LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(category) LIKE ?)
       LIMIT 8`
    )
    .all(actor.role, actor.id, like, like, like);

  const announcements = db
    .prepare(
      `SELECT id, title, priority, created_at
       FROM announcements
       WHERE LOWER(title) LIKE ? OR LOWER(body) LIKE ?
       LIMIT 8`
    )
    .all(like, like);

  // Students searchable ONLY by faculty and admin
  const students = can(actor, 'search:students')
    ? db
        .prepare(
          `SELECT u.id, u.name, u.email, sp.roll_no, s.name AS section_name
           FROM users u
           JOIN student_profiles sp ON sp.user_id = u.id
           JOIN sections s ON s.id = sp.section_id
           WHERE u.role = 'STUDENT' AND (LOWER(u.name) LIKE ? OR LOWER(sp.roll_no) LIKE ? OR LOWER(u.email) LIKE ?)
           LIMIT 8`
        )
        .all(like, like, like)
    : [];

  res.json({ query: q, courses, notes, events, announcements, students });
});

// ---- Analytics Endpoints ----
miscRouter.get('/analytics/overview', requireAuth, authorize('analytics:view-admin'), (_req, res) => {
  const db = getDb();
  const userCounts = db
    .prepare('SELECT role, COUNT(*) AS count FROM users WHERE is_active = 1 GROUP BY role')
    .all() as Array<{ role: string; count: number }>;

  const activeSessions = (
    db.prepare(`SELECT COUNT(*) AS c FROM attendance_sessions WHERE status = 'OPEN'`).get() as { c: number }
  ).c;
  const pendingEvents = (
    db.prepare(`SELECT COUNT(*) AS c FROM events WHERE status = 'PENDING_APPROVAL'`).get() as { c: number }
  ).c;
  const pendingNotes = (
    db.prepare(`SELECT COUNT(*) AS c FROM notes WHERE status = 'PENDING'`).get() as { c: number }
  ).c;
  const pendingLeave = (
    db.prepare(`SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'PENDING'`).get() as { c: number }
  ).c;
  const storageBytes = (
    db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS s FROM notes').get() as { s: number }
  ).s;

  const overallAtt = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status IN ('PRESENT','LATE','EXCUSED') THEN 1 ELSE 0 END) AS attended
       FROM attendance_records`
    )
    .get() as { total: number; attended: number };

  const deptAttendance = db
    .prepare(
      `SELECT d.code, d.name,
              COUNT(ar.id) AS total,
              SUM(CASE WHEN ar.status IN ('PRESENT','LATE','EXCUSED') THEN 1 ELSE 0 END) AS attended
       FROM departments d
       LEFT JOIN courses c ON c.department_id = d.id
       LEFT JOIN attendance_sessions s ON s.course_id = c.id
       LEFT JOIN attendance_records ar ON ar.session_id = s.id
       GROUP BY d.id`
    )
    .all() as Array<{ code: string; name: string; total: number; attended: number }>;

  res.json({
    users: Object.fromEntries(userCounts.map((u) => [u.role, u.count])),
    activeSessions,
    pendingApprovals: { events: pendingEvents, notes: pendingNotes, leave: pendingLeave },
    storageBytes,
    overallAttendanceRate:
      overallAtt.total > 0 ? Number(((overallAtt.attended / overallAtt.total) * 100).toFixed(1)) : 100,
    departmentAttendance: deptAttendance.map((d) => ({
      code: d.code,
      name: d.name,
      rate: d.total > 0 ? Number(((d.attended / d.total) * 100).toFixed(1)) : 0,
      records: d.total,
    })),
    systemHealth: {
      uptimeSeconds: Math.round(process.uptime()),
      onlineUsers: getOnlineUserCount(),
    },
  });
});

miscRouter.get('/analytics/attendance', requireAuth, authorize('analytics:view-faculty'), (req, res) => {
  const db = getDb();
  const from = req.query.from ? String(req.query.from) : '';
  const to = req.query.to ? String(req.query.to) : '';

  const where: string[] = ['1=1'];
  const params: string[] = [];
  if (from) {
    where.push('s.date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('s.date <= ?');
    params.push(to);
  }
  const whereSql = where.join(' AND ');

  const dailyTrend = db
    .prepare(
      `SELECT s.date,
              COUNT(ar.id) AS total,
              SUM(CASE WHEN ar.status IN ('PRESENT','LATE','EXCUSED') THEN 1 ELSE 0 END) AS attended
       FROM attendance_sessions s
       JOIN attendance_records ar ON ar.session_id = s.id
       WHERE ${whereSql}
       GROUP BY s.date
       ORDER BY s.date ASC`
    )
    .all(...params) as Array<{ date: string; total: number; attended: number }>;

  const courseComparison = db
    .prepare(
      `SELECT c.code, c.name,
              COUNT(ar.id) AS total,
              SUM(CASE WHEN ar.status IN ('PRESENT','LATE','EXCUSED') THEN 1 ELSE 0 END) AS attended,
              SUM(CASE WHEN ar.flags != '[]' OR ar.status = 'PENDING' THEN 1 ELSE 0 END) AS flagged
       FROM courses c
       JOIN attendance_sessions s ON s.course_id = c.id
       JOIN attendance_records ar ON ar.session_id = s.id
       WHERE ${whereSql}
       GROUP BY c.id
       ORDER BY c.code ASC`
    )
    .all(...params) as Array<{ code: string; name: string; total: number; attended: number; flagged: number }>;

  const flagRows = db
    .prepare(
      `SELECT ar.flags FROM attendance_records ar
       JOIN attendance_sessions s ON s.id = ar.session_id
       WHERE ${whereSql} AND ar.flags != '[]'`
    )
    .all(...params) as Array<{ flags: string }>;

  const flagStats: Record<string, number> = {};
  for (const r of flagRows) {
    const arr = JSON.parse(r.flags || '[]') as string[];
    for (const f of arr) {
      flagStats[f] = (flagStats[f] || 0) + 1;
    }
  }

  const weekdayHeatmap = db
    .prepare(
      `SELECT strftime('%w', s.date) AS dow,
              COUNT(ar.id) AS total,
              SUM(CASE WHEN ar.status IN ('PRESENT','LATE','EXCUSED') THEN 1 ELSE 0 END) AS attended
       FROM attendance_sessions s
       JOIN attendance_records ar ON ar.session_id = s.id
       WHERE ${whereSql}
       GROUP BY dow`
    )
    .all(...params) as Array<{ dow: string; total: number; attended: number }>;

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  res.json({
    dailyTrend: dailyTrend.map((d) => ({
      date: d.date,
      rate: d.total > 0 ? Number(((d.attended / d.total) * 100).toFixed(1)) : 0,
      total: d.total,
    })),
    courseComparison: courseComparison.map((c) => ({
      code: c.code,
      name: c.name,
      rate: c.total > 0 ? Number(((c.attended / c.total) * 100).toFixed(1)) : 0,
      flagged: c.flagged,
    })),
    proxyFlags: Object.entries(flagStats).map(([flag, count]) => ({ flag, count })),
    weekdayHeatmap: weekdayHeatmap.map((w) => ({
      day: dayNames[Number(w.dow)] || 'Day',
      rate: w.total > 0 ? Number(((w.attended / w.total) * 100).toFixed(1)) : 0,
      total: w.total,
    })),
  });
});

miscRouter.get('/analytics/notes', requireAuth, authorize('analytics:view-faculty'), (_req, res) => {
  const db = getDb();
  const byCourse = db
    .prepare(
      `SELECT c.code, c.name, COUNT(n.id) AS uploads, COALESCE(SUM(n.downloads), 0) AS downloads
       FROM courses c LEFT JOIN notes n ON n.course_id = c.id
       GROUP BY c.id ORDER BY downloads DESC`
    )
    .all();

  const topContributors = db
    .prepare(
      `SELECT u.name, u.role, COUNT(n.id) AS uploads, COALESCE(SUM(n.downloads), 0) AS downloads
       FROM notes n JOIN users u ON u.id = n.uploader_id
       GROUP BY u.id ORDER BY downloads DESC, uploads DESC LIMIT 8`
    )
    .all();

  res.json({ byCourse, topContributors });
});

miscRouter.get('/analytics/events', requireAuth, authorize('analytics:view-faculty'), (_req, res) => {
  const db = getDb();
  const events = db
    .prepare(
      `SELECT e.id, e.title, e.category, e.status, e.capacity,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status IN ('REGISTERED','CHECKED_IN')) AS registered,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'CHECKED_IN') AS checked_in,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'WAITLISTED') AS waitlisted
       FROM events e ORDER BY e.starts_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const byCategory = db
    .prepare(
      `SELECT e.category, COUNT(DISTINCT e.id) AS events_count,
              COUNT(er.id) AS total_registrations
       FROM events e
       LEFT JOIN event_registrations er ON er.event_id = e.id AND er.status IN ('REGISTERED','CHECKED_IN')
       GROUP BY e.category`
    )
    .all();

  const notifDelivery = db
    .prepare(
      `SELECT category, COUNT(*) AS sent, SUM(CASE WHEN read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_count
       FROM notifications GROUP BY category`
    )
    .all();

  res.json({
    events: events.map((e) => {
      const reg = Number(e.registered || 0);
      const chk = Number(e.checked_in || 0);
      return {
        ...e,
        conversionRate: reg > 0 ? Number(((chk / reg) * 100).toFixed(1)) : 0,
        noShowRate: reg > 0 ? Number((((reg - chk) / reg) * 100).toFixed(1)) : 0,
      };
    }),
    byCategory,
    notifDelivery,
  });
});

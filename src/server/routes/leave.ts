import { Router } from 'express';
import { createLeaveSchema, reviewLeaveSchema } from '../../shared/schemas.ts';
import { getDb, withTransaction } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  getClientIp,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { dispatchNotifications, writeAuditLog } from '../services/notifications.ts';

export const leaveRouter = Router();

// Student applies for leave
leaveRouter.post('/leave', requireAuth, authorize('leave:apply'), (req: AuthedRequest, res) => {
  const parsed = createLeaveSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid leave request', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  const db = getDb();
  const id = createId('lv');
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO leave_requests (id, student_id, from_date, to_date, reason, attachment_name, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
  `).run(id, req.actor!.id, d.fromDate, d.toDate, d.reason, d.attachmentName || null, now);

  // Notify faculty assigned to student's section + admins
  const facultyRows = db
    .prepare(
      `SELECT DISTINCT ca.faculty_id AS uid
       FROM course_assignments ca
       WHERE ca.section_id = ?
       UNION
       SELECT id AS uid FROM users WHERE role = 'ADMIN'`
    )
    .all(req.actor!.sectionId || '') as Array<{ uid: string }>;

  dispatchNotifications(db, {
    userIds: facultyRows.map((f) => f.uid),
    category: 'LEAVE',
    title: `Leave Request: ${req.authUser?.name}`,
    body: `${req.authUser?.name} (${req.authUser?.studentProfile?.rollNo || ''}) requested leave from ${d.fromDate} to ${d.toDate}.`,
    link: '/leave',
  });

  res.status(201).json({ id, status: 'PENDING' });
});

// Student views own leave requests
leaveRouter.get('/leave/me', requireAuth, authorize('leave:apply'), (req: AuthedRequest, res) => {
  const db = getDb();
  const requests = db
    .prepare(
      `SELECT lr.*, u.name AS reviewer_name
       FROM leave_requests lr
       LEFT JOIN users u ON u.id = lr.reviewer_id
       WHERE lr.student_id = ?
       ORDER BY lr.created_at DESC`
    )
    .all(req.actor!.id);
  res.json({ requests });
});

// Faculty/Admin views pending & recent leave requests
leaveRouter.get('/leave/pending', requireAuth, authorize('leave:review'), (req: AuthedRequest, res) => {
  const db = getDb();
  const statusFilter = req.query.status ? String(req.query.status) : '';
  const where = statusFilter && ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)
    ? 'WHERE lr.status = ?'
    : '';
  const params = where ? [statusFilter] : [];

  const requests = db
    .prepare(
      `SELECT lr.*, stu.name AS student_name, sp.roll_no, sec.name AS section_name,
              rev.name AS reviewer_name
       FROM leave_requests lr
       JOIN users stu ON stu.id = lr.student_id
       LEFT JOIN student_profiles sp ON sp.user_id = stu.id
       LEFT JOIN sections sec ON sec.id = sp.section_id
       LEFT JOIN users rev ON rev.id = lr.reviewer_id
       ${where}
       ORDER BY CASE WHEN lr.status = 'PENDING' THEN 0 ELSE 1 END, lr.created_at DESC`
    )
    .all(...params);
  res.json({ requests });
});

// Faculty/Admin approves or rejects a leave request
// When APPROVED, automatically marks all affected attendance sessions in [fromDate, toDate] as EXCUSED!
leaveRouter.patch('/leave/:id', requireAuth, authorize('leave:review'), (req: AuthedRequest, res) => {
  const parsed = reviewLeaveSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid leave review payload', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM leave_requests WHERE id = ?')
    .get(req.params.id) as
    | { id: string; student_id: string; from_date: string; to_date: string; status: string }
    | undefined;

  if (!existing) {
    sendError(res, 404, 'NOT_FOUND', 'Leave request not found');
    return;
  }

  const d = parsed.data;
  const now = new Date().toISOString();
  let excusedSessionsCount = 0;

  withTransaction(db, () => {
    db.prepare(`
      UPDATE leave_requests
      SET status = ?, reviewer_id = ?, review_comment = ?, reviewed_at = ?
      WHERE id = ?
    `).run(d.status, req.actor!.id, d.reviewComment || null, now, existing.id);

    if (d.status === 'APPROVED') {
      // Find all attendance sessions for courses the student is enrolled in within [from_date, to_date]
      const sessions = db
        .prepare(
          `SELECT s.id
           FROM attendance_sessions s
           JOIN enrollments e ON e.course_id = s.course_id AND e.section_id = s.section_id
           WHERE e.student_id = ? AND s.date >= ? AND s.date <= ?`
        )
        .all(existing.student_id, existing.from_date, existing.to_date) as Array<{ id: string }>;

      for (const s of sessions) {
        const rec = db
          .prepare('SELECT id, status FROM attendance_records WHERE session_id = ? AND student_id = ?')
          .get(s.id, existing.student_id) as { id: string; status: string } | undefined;

        if (rec) {
          if (rec.status === 'ABSENT' || rec.status === 'PENDING') {
            db.prepare(`
              UPDATE attendance_records
              SET status = 'EXCUSED', edited_by_id = ?, edit_reason = ?
              WHERE id = ?
            `).run(req.actor!.id, `Approved leave (${existing.from_date} to ${existing.to_date})`, rec.id);
            excusedSessionsCount++;
          }
        } else {
          db.prepare(`
            INSERT INTO attendance_records (id, session_id, student_id, status, method, flags, edited_by_id, edit_reason)
            VALUES (?, ?, ?, 'EXCUSED', 'MANUAL', '[]', ?, ?)
          `).run(
            createId('rec'),
            s.id,
            existing.student_id,
            req.actor!.id,
            `Approved leave (${existing.from_date} to ${existing.to_date})`
          );
          excusedSessionsCount++;
        }
      }
    }

    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: `LEAVE_${d.status}`,
      entity: 'LeaveRequest',
      entityId: existing.id,
      before: { status: existing.status },
      after: { status: d.status, reviewComment: d.reviewComment, excusedSessionsCount },
      ip: getClientIp(req),
    });
  });

  dispatchNotifications(db, {
    userIds: [existing.student_id],
    category: 'LEAVE',
    title: `Leave Request ${d.status === 'APPROVED' ? 'Approved' : 'Rejected'}`,
    body:
      d.status === 'APPROVED'
        ? `Your leave (${existing.from_date} to ${existing.to_date}) was approved. ${excusedSessionsCount} affected class session(s) marked EXCUSED.`
        : `Your leave (${existing.from_date} to ${existing.to_date}) was rejected.${d.reviewComment ? ` Note: ${d.reviewComment}` : ''}`,
    link: '/leave',
  });

  res.json({ ok: true, status: d.status, excusedSessionsCount });
});

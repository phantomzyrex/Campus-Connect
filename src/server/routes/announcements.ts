import { Router } from 'express';
import { createAnnouncementSchema } from '../../shared/schemas.ts';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can, type PolicyActor } from '../policy/index.ts';
import { dispatchNotifications } from '../services/notifications.ts';
import { emitAnnouncementNew } from '../sockets/index.ts';

export const announcementsRouter = Router();

interface TargetSpec {
  scope: 'ALL' | 'DEPARTMENT' | 'PROGRAM' | 'SECTION' | 'COURSE';
  targetId?: string;
  targetLabel?: string;
}

function getTargetedUserIds(target: TargetSpec): string[] {
  const db = getDb();
  if (target.scope === 'ALL') {
    return (db.prepare('SELECT id FROM users WHERE is_active = 1').all() as Array<{ id: string }>).map((u) => u.id);
  }
  if (target.scope === 'COURSE' && target.targetId) {
    return (
      db
        .prepare(
          `SELECT DISTINCT student_id AS id FROM enrollments WHERE course_id = ?
           UNION
           SELECT DISTINCT faculty_id AS id FROM course_assignments WHERE course_id = ?`
        )
        .all(target.targetId, target.targetId) as Array<{ id: string }>
    ).map((u) => u.id);
  }
  if (target.scope === 'SECTION' && target.targetId) {
    return (
      db.prepare('SELECT user_id AS id FROM student_profiles WHERE section_id = ?').all(target.targetId) as Array<{
        id: string;
      }>
    ).map((u) => u.id);
  }
  if (target.scope === 'DEPARTMENT' && target.targetId) {
    return (
      db
        .prepare(
          `SELECT sp.user_id AS id FROM student_profiles sp JOIN programs p ON p.id = sp.program_id WHERE p.department_id = ?
           UNION
           SELECT fp.user_id AS id FROM faculty_profiles fp WHERE fp.department_id = ?`
        )
        .all(target.targetId, target.targetId) as Array<{ id: string }>
    ).map((u) => u.id);
  }
  if (target.scope === 'PROGRAM' && target.targetId) {
    return (
      db.prepare('SELECT user_id AS id FROM student_profiles WHERE program_id = ?').all(target.targetId) as Array<{
        id: string;
      }>
    ).map((u) => u.id);
  }
  return [];
}

function isAnnouncementVisibleToActor(actor: PolicyActor, authorId: string, target: TargetSpec): boolean {
  if (actor.role === 'ADMIN' || authorId === actor.id) return true;
  if (target.scope === 'ALL') return true;
  if (target.scope === 'DEPARTMENT') return actor.departmentId === target.targetId;
  if (target.scope === 'SECTION') return actor.sectionId === target.targetId || Boolean(actor.teachingSectionIds?.includes(target.targetId || ''));
  if (target.scope === 'COURSE') {
    return Boolean(
      actor.enrolledCourseIds?.includes(target.targetId || '') ||
        actor.teachingCourseIds?.includes(target.targetId || '')
    );
  }
  return true;
}

announcementsRouter.get('/announcements', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const actor = req.actor!;
  const nowIso = new Date().toISOString();

  const rows = db
    .prepare(
      `SELECT a.*, u.name AS author_name, u.role AS author_role,
              (SELECT COUNT(*) FROM announcement_reads ar WHERE ar.announcement_id = a.id) AS read_count,
              EXISTS(SELECT 1 FROM announcement_reads ar WHERE ar.announcement_id = a.id AND ar.user_id = ?) AS is_read
       FROM announcements a
       JOIN users u ON u.id = a.author_id
       WHERE a.expires_at IS NULL OR a.expires_at > ?
       ORDER BY a.pinned DESC, CASE a.priority WHEN 'URGENT' THEN 0 ELSE 1 END, a.created_at DESC`
    )
    .all(actor.id, nowIso) as Array<Record<string, unknown>>;

  const visible = rows
    .map((r) => {
      const target = JSON.parse(String(r.target || '{"scope":"ALL"}')) as TargetSpec;
      return {
        ...r,
        author_id: String(r.author_id),
        target,
        pinned: Boolean(r.pinned),
        isRead: Boolean(r.is_read),
        attachments: JSON.parse(String(r.attachments || '[]')),
        canViewReaders: can(actor, 'announcements:read-readers', { authorId: String(r.author_id) }),
      };
    })
    .filter((a) => isAnnouncementVisibleToActor(actor, a.author_id, a.target));

  res.json({ announcements: visible });
});

announcementsRouter.post(
  '/announcements',
  requireAuth,
  authorize('announcements:create'),
  (req: AuthedRequest, res) => {
    const parsed = createAnnouncementSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid announcement fields', parsed.error.flatten());
      return;
    }

    const d = parsed.data;
    const db = getDb();
    const id = createId('ann');
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO announcements (id, author_id, title, body, target, priority, pinned, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      req.actor!.id,
      d.title,
      d.body,
      JSON.stringify(d.target),
      d.priority,
      d.pinned ? 1 : 0,
      d.expiresAt || null,
      now
    );

    const targets = getTargetedUserIds(d.target).filter((uid) => uid !== req.actor!.id);
    dispatchNotifications(db, {
      userIds: targets,
      category: 'ANNOUNCEMENTS',
      title: d.priority === 'URGENT' ? `[Urgent] ${d.title}` : d.title,
      body: d.body.slice(0, 160),
      link: '/announcements',
    });

    emitAnnouncementNew({ id, title: d.title, priority: d.priority, authorName: req.authUser?.name });
    res.status(201).json({ id, targetedCount: targets.length });
  }
);

announcementsRouter.post('/announcements/:id/read', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const id = String(req.params.id);
  db.prepare(`
    INSERT OR IGNORE INTO announcement_reads (id, announcement_id, user_id, read_at)
    VALUES (?, ?, ?, ?)
  `).run(createId('aread'), id, req.actor!.id, new Date().toISOString());
  res.json({ ok: true });
});

// Read receipts breakdown (visible to author and admins ONLY)
announcementsRouter.get('/announcements/:id/readers', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ann = db
    .prepare('SELECT id, author_id, target, title FROM announcements WHERE id = ?')
    .get(req.params.id) as { id: string; author_id: string; target: string; title: string } | undefined;

  if (!ann) {
    sendError(res, 404, 'NOT_FOUND', 'Announcement not found');
    return;
  }
  if (!can(req.actor, 'announcements:read-readers', { authorId: ann.author_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Only the author or an administrator can view read receipts');
    return;
  }

  const target = JSON.parse(ann.target) as TargetSpec;
  const targetedIds = getTargetedUserIds(target);

  const readers = db
    .prepare(
      `SELECT ar.user_id, ar.read_at, u.name, u.email, u.role, sp.roll_no
       FROM announcement_reads ar
       JOIN users u ON u.id = ar.user_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       WHERE ar.announcement_id = ?
       ORDER BY ar.read_at DESC`
    )
    .all(ann.id) as Array<{ user_id: string; read_at: string; name: string; email: string; role: string; roll_no: string | null }>;

  const readSet = new Set(readers.map((r) => r.user_id));
  const unreadIds = targetedIds.filter((uid) => !readSet.has(uid)).slice(0, 60);

  let unreadUsers: Array<Record<string, unknown>> = [];
  if (unreadIds.length > 0) {
    unreadUsers = db
      .prepare(
        `SELECT u.id AS user_id, u.name, u.email, u.role, sp.roll_no
         FROM users u LEFT JOIN student_profiles sp ON sp.user_id = u.id
         WHERE u.id IN (${unreadIds.map(() => '?').join(',')})
         ORDER BY u.name ASC`
      )
      .all(...unreadIds) as Array<Record<string, unknown>>;
  }

  res.json({
    announcementId: ann.id,
    title: ann.title,
    targetedTotal: targetedIds.length,
    readCount: readers.length,
    unreadCount: Math.max(0, targetedIds.length - readers.length),
    readers,
    unreadUsers,
  });
});

announcementsRouter.delete('/announcements/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ann = db.prepare('SELECT id, author_id FROM announcements WHERE id = ?').get(req.params.id) as
    | { id: string; author_id: string }
    | undefined;
  if (!ann) {
    sendError(res, 404, 'NOT_FOUND', 'Announcement not found');
    return;
  }
  if (!can(req.actor, 'announcements:read-readers', { authorId: ann.author_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }
  db.prepare('DELETE FROM announcements WHERE id = ?').run(ann.id);
  res.json({ ok: true });
});

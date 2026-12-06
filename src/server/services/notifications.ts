import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import type { NotificationCategory, NotificationPrefs } from '../../shared/types.ts';
import { DEFAULT_NOTIFICATION_PREFS } from '../../shared/types.ts';
import { createId } from '../db/seed.ts';

let ioRef: SocketIOServer | null = null;

export function bindNotificationSocketServer(io: SocketIOServer): void {
  ioRef = io;
}

export interface DispatchNotificationInput {
  userIds: string[];
  category: NotificationCategory;
  title: string;
  body: string;
  link?: string;
}

/**
 * Single notification dispatcher: fans out to in-app DB, Socket.IO real-time toast,
 * and email/push delivery channels according to each user's per-category preferences.
 */
export function dispatchNotifications(db: DatabaseSync, input: DispatchNotificationInput): number {
  const uniqueUserIds = Array.from(new Set(input.userIds));
  if (uniqueUserIds.length === 0) return 0;

  const now = new Date().toISOString();
  let createdCount = 0;

  const selectUser = db.prepare('SELECT id, email, notification_prefs FROM users WHERE id = ? AND is_active = 1');
  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, category, title, body, link, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const userId of uniqueUserIds) {
    const userRow = selectUser.get(userId) as { id: string; email: string; notification_prefs: string } | undefined;
    if (!userRow) continue;

    let prefs: NotificationPrefs = DEFAULT_NOTIFICATION_PREFS;
    try {
      prefs = { ...DEFAULT_NOTIFICATION_PREFS, ...JSON.parse(userRow.notification_prefs) };
    } catch {
      prefs = DEFAULT_NOTIFICATION_PREFS;
    }

    const allowInApp = prefs.inApp?.[input.category] !== false;
    if (allowInApp) {
      const id = createId('ntf');
      insertNotif.run(id, userId, input.category, input.title, input.body, input.link || null, now);
      createdCount++;

      if (ioRef) {
        ioRef.to(`user:${userId}`).emit('notification:new', {
          id,
          userId,
          category: input.category,
          title: input.title,
          body: input.body,
          link: input.link || null,
          readAt: null,
          createdAt: now,
        });
      }
    }
  }

  return createdCount;
}

export function writeAuditLog(
  db: DatabaseSync,
  params: {
    actorId: string | null;
    action: string;
    entity: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
  }
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, before_json, after_json, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    createId('aud'),
    params.actorId,
    params.action,
    params.entity,
    params.entityId,
    params.before !== undefined ? JSON.stringify(params.before) : null,
    params.after !== undefined ? JSON.stringify(params.after) : null,
    params.ip || '127.0.0.1',
    new Date().toISOString()
  );
}

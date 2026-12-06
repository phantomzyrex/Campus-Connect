import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { getDb } from '../db/index.ts';
import { loadActorAndUser, verifyAccessToken } from '../middleware/auth.ts';
import { can, type PolicyActor } from '../policy/index.ts';
import { bindNotificationSocketServer } from '../services/notifications.ts';
import { buildQrPayload } from '../services/qr.ts';

let ioInstance: SocketIOServer | null = null;
const activeQrTimers = new Map<string, NodeJS.Timeout>();
const onlinePresence = new Map<string, number>();

export function getIO(): SocketIOServer | null {
  return ioInstance;
}

export function getOnlineUserCount(): number {
  const cutoff = Date.now() - 60_000;
  let count = 0;
  for (const [uid, ts] of onlinePresence.entries()) {
    if (ts >= cutoff) count++;
    else onlinePresence.delete(uid);
  }
  return count;
}

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    cors: {
      origin: true,
      credentials: true,
    },
  });

  ioInstance = io;
  bindNotificationSocketServer(io);

  // Authenticate every Socket.IO handshake via JWT
  io.use((socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      (socket.handshake.headers.authorization?.replace('Bearer ', '') ?? '');

    if (!token) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const decoded = verifyAccessToken(token);
      const db = getDb();
      const loaded = loadActorAndUser(db, decoded.sub);
      if (!loaded) {
        next(new Error('UNAUTHORIZED'));
        return;
      }
      socket.data.actor = loaded.actor;
      socket.data.userId = loaded.user.id;
      next();
    } catch {
      next(new Error('INVALID_TOKEN'));
    }
  });

  io.on('connection', (socket) => {
    const actor = socket.data.actor as PolicyActor;
    socket.join(`user:${actor.id}`);
    onlinePresence.set(actor.id, Date.now());

    // Heartbeat presence
    socket.on('presence:heartbeat', () => {
      onlinePresence.set(actor.id, Date.now());
    });

    // Faculty subscribes to live attendance session (authorized via central policy layer)
    socket.on('attendance:subscribe', (payload: string | { sessionId?: string }, ack?: (res: unknown) => void) => {
      const sessionId = typeof payload === 'string' ? payload : payload?.sessionId;
      if (!sessionId) {
        ack?.({ ok: false, error: 'Missing sessionId' });
        return;
      }

      const db = getDb();
      const session = db
        .prepare('SELECT id, faculty_id, status, secret, rotation_seconds FROM attendance_sessions WHERE id = ?')
        .get(sessionId) as
        | { id: string; faculty_id: string; status: string; secret: string; rotation_seconds: number }
        | undefined;

      if (!session || !can(actor, 'socket:subscribe-attendance', { facultyId: session.faculty_id })) {
        ack?.({ ok: false, error: 'FORBIDDEN' });
        return;
      }

      socket.join(`attendance:${sessionId}`);
      ensureQrRotationBroadcaster(session.id);

      const qr = buildQrPayload(session.id, session.secret, session.rotation_seconds);
      socket.emit('qr:rotate', { ...qr, qr });
      ack?.({ ok: true, qr });
    });

    socket.on('attendance:unsubscribe', (payload: string | { sessionId?: string }) => {
      const sessionId = typeof payload === 'string' ? payload : payload?.sessionId;
      if (sessionId) {
        socket.leave(`attendance:${sessionId}`);
      }
    });

    // Event organizer subscribes to live registration/check-in dashboard
    socket.on('event:subscribe', (payload: string | { eventId?: string }, ack?: (res: unknown) => void) => {
      const eventId = typeof payload === 'string' ? payload : payload?.eventId;
      if (!eventId) {
        ack?.({ ok: false, error: 'Missing eventId' });
        return;
      }

      const db = getDb();
      const ev = db.prepare('SELECT id, creator_id FROM events WHERE id = ?').get(eventId) as
        | { id: string; creator_id: string }
        | undefined;

      if (!ev || !can(actor, 'socket:subscribe-event', { creatorId: ev.creator_id, eventId: ev.id })) {
        ack?.({ ok: false, error: 'FORBIDDEN' });
        return;
      }

      socket.join(`event:${eventId}`);
      ack?.({ ok: true });
    });

    socket.on('event:unsubscribe', (payload: string | { eventId?: string }) => {
      const eventId = typeof payload === 'string' ? payload : payload?.eventId;
      if (eventId) {
        socket.leave(`event:${eventId}`);
      }
    });

    socket.on('disconnect', () => {
      // Keep presence TTL cleanup natural
    });
  });

  return io;
}

export function ensureQrRotationBroadcaster(sessionId: string): void {
  if (activeQrTimers.has(sessionId)) return;

  let lastEmittedStep = -1;
  const timer = setInterval(() => {
    if (!ioInstance) return;
    const db = getDb();
    const session = db
      .prepare('SELECT id, status, secret, rotation_seconds FROM attendance_sessions WHERE id = ?')
      .get(sessionId) as
      | { id: string; status: string; secret: string; rotation_seconds: number }
      | undefined;

    if (!session || session.status !== 'OPEN') {
      clearInterval(timer);
      activeQrTimers.delete(sessionId);
      return;
    }

    const payload = buildQrPayload(session.id, session.secret, session.rotation_seconds);
    if (payload.step !== lastEmittedStep) {
      lastEmittedStep = payload.step;
      ioInstance.to(`attendance:${sessionId}`).emit('qr:rotate', { ...payload, qr: payload });
    }
  }, 1000);
  timer.unref();

  activeQrTimers.set(sessionId, timer);
}

export function stopQrRotationBroadcaster(sessionId: string): void {
  const timer = activeQrTimers.get(sessionId);
  if (timer) {
    clearInterval(timer);
    activeQrTimers.delete(sessionId);
  }
}

export function emitAttendanceCheckin(sessionId: string, payload: Record<string, unknown>): void {
  ioInstance?.to(`attendance:${sessionId}`).emit('attendance:checkin', payload);
}

export function emitAttendanceFlagged(sessionId: string, payload: Record<string, unknown>): void {
  ioInstance?.to(`attendance:${sessionId}`).emit('attendance:flagged', payload);
}

export function emitAttendanceSessionClosed(sessionId: string): void {
  stopQrRotationBroadcaster(sessionId);
  const closedPayload = { sessionId, closedAt: new Date().toISOString() };
  ioInstance?.to(`attendance:${sessionId}`).emit('attendance:closed', closedPayload);
  ioInstance?.to(`attendance:${sessionId}`).emit('attendance:session-closed', closedPayload);
}

export function emitTimetableChanged(sectionId: string, payload: Record<string, unknown>): void {
  ioInstance?.emit('timetable:changed', { sectionId, ...payload });
}

export function emitEventRegistrationUpdate(eventId: string, payload: Record<string, unknown>): void {
  ioInstance?.to(`event:${eventId}`).emit('event:registration', { eventId, ...payload });
  ioInstance?.to(`event:${eventId}`).emit('event:registration-update', { eventId, ...payload });
}

export function emitEventCheckinUpdate(eventId: string, payload: Record<string, unknown>): void {
  ioInstance?.to(`event:${eventId}`).emit('event:checkin', { eventId, ...payload });
  ioInstance?.to(`event:${eventId}`).emit('event:checkin-update', { eventId, ...payload });
}

export function emitAnnouncementNew(payload: Record<string, unknown>): void {
  ioInstance?.emit('announcement:new', payload);
}

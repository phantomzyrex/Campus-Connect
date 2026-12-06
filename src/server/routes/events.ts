import crypto from 'node:crypto';
import { Router } from 'express';
import { createEventSchema, eventFeedbackSchema } from '../../shared/schemas.ts';
import { getDb, withTransaction } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  getClientIp,
  QR_MASTER_KEY,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can } from '../policy/index.ts';
import { dispatchNotifications, writeAuditLog } from '../services/notifications.ts';
import { generateCertificatePdf } from '../services/pdf-generator.ts';
import { generateEventTicketCode, verifyEventTicketSignature } from '../services/qr.ts';
import { generateSingleEventIcs, getInstitutionNow } from '../services/timetable-logic.ts';
import { emitEventCheckinUpdate, emitEventRegistrationUpdate } from '../sockets/index.ts';

export const eventsRouter = Router();

function checkVenueClash(roomId: string, startsAt: string, endsAt: string, excludeEventId?: string): string | null {
  const db = getDb();
  // 1. Check against other APPROVED/LIVE events
  const evClash = db
    .prepare(
      `SELECT id, title, starts_at, ends_at FROM events
       WHERE venue_room_id = ? AND status IN ('APPROVED', 'LIVE')
         AND (? IS NULL OR id != ?)
         AND starts_at < ? AND ends_at > ?
       LIMIT 1`
    )
    .get(roomId, excludeEventId || null, excludeEventId || null, endsAt, startsAt) as
    | { title: string; starts_at: string }
    | undefined;
  if (evClash) {
    return `Venue clash with approved event "${evClash.title}" (${evClash.starts_at.slice(0, 16).replace('T', ' ')}).`;
  }

  // 2. Check against weekly recurring timetable slots on that weekday/time
  const settings = db.prepare('SELECT timezone FROM institution_settings WHERE id = ?').get('default') as {
    timezone: string;
  };
  const tz = settings?.timezone || 'Asia/Kolkata';
  const startInfo = getInstitutionNow(tz, new Date(startsAt));
  const endInfo = getInstitutionNow(tz, new Date(endsAt));

  if (startInfo.dateStr === endInfo.dateStr) {
    const slotClash = db
      .prepare(
        `SELECT ts.start_minutes, ts.end_minutes, c.code, s.name AS section_name
         FROM timetable_slots ts
         JOIN courses c ON c.id = ts.course_id
         JOIN sections s ON s.id = ts.section_id
         WHERE ts.room_id = ? AND ts.weekday = ?
           AND ts.start_minutes < ? AND ts.end_minutes > ?
         LIMIT 1`
      )
      .get(roomId, startInfo.weekday, endInfo.minutesOfDay, startInfo.minutesOfDay) as
      | { code: string; section_name: string }
      | undefined;

    if (slotClash) {
      return `Venue clash with scheduled class ${slotClash.code} (${slotClash.section_name}) in this room.`;
    }
  }
  return null;
}

// List events (students see APPROVED/LIVE/COMPLETED + their own created events; admin sees all)
eventsRouter.get('/events', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const actor = req.actor!;
  const category = req.query.category ? String(req.query.category) : '';
  const status = req.query.status ? String(req.query.status) : '';
  const registeredOnly = req.query.registered === '1';

  const where: string[] = ['1=1'];
  const params: Array<string> = [];

  if (actor.role === 'STUDENT' && !actor.isOrganizer) {
    where.push(`e.status IN ('LIVE', 'APPROVED', 'COMPLETED')`);
  } else if (actor.role !== 'ADMIN') {
    where.push(`(e.status IN ('LIVE', 'APPROVED', 'COMPLETED') OR e.creator_id = ?)`);
    params.push(actor.id);
  }

  if (category) {
    where.push('e.category = ?');
    params.push(category);
  }
  if (status) {
    where.push('e.status = ?');
    params.push(status);
  }
  if (registeredOnly) {
    where.push(`EXISTS (SELECT 1 FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ? AND er.status != 'CANCELLED')`);
    params.push(actor.id);
  }

  const rows = db
    .prepare(
      `SELECT e.*, u.name AS creator_name, r.name AS room_name, r.building AS room_building,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status IN ('REGISTERED','CHECKED_IN')) AS active_registered,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'WAITLISTED') AS waitlist_count,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'CHECKED_IN') AS checked_in_count,
              (SELECT er.status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS my_registration_status,
              (SELECT er.ticket_code FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS my_ticket_code,
              (SELECT c.certificate_no FROM certificates c WHERE c.event_id = e.id AND c.user_id = ?) AS my_certificate_no,
              EXISTS(SELECT 1 FROM event_volunteers ev WHERE ev.event_id = e.id AND ev.user_id = ?) AS is_volunteer
       FROM events e
       JOIN users u ON u.id = e.creator_id
       LEFT JOIN rooms r ON r.id = e.venue_room_id
       WHERE ${where.join(' AND ')}
       ORDER BY CASE WHEN e.status = 'PENDING_APPROVAL' THEN 0 WHEN e.status = 'LIVE' THEN 1 ELSE 2 END, e.starts_at ASC`
    )
    .all(actor.id, actor.id, actor.id, actor.id, ...params) as Array<Record<string, unknown>>;

  res.json({
    events: rows.map((e) => ({
      ...e,
      isPaid: Boolean(e.is_paid),
      isVolunteer: Boolean(e.is_volunteer),
      eligibility: JSON.parse(String(e.eligibility || '{}')),
      customQuestions: JSON.parse(String(e.custom_questions || '[]')),
    })),
  });
});

// Event detail
eventsRouter.get('/events/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db
    .prepare(
      `SELECT e.*, u.name AS creator_name, r.name AS room_name, r.building AS room_building,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status IN ('REGISTERED','CHECKED_IN')) AS active_registered,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'WAITLISTED') AS waitlist_count,
              (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'CHECKED_IN') AS checked_in_count
       FROM events e
       JOIN users u ON u.id = e.creator_id
       LEFT JOIN rooms r ON r.id = e.venue_room_id
       WHERE e.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }

  const myReg = db
    .prepare('SELECT * FROM event_registrations WHERE event_id = ? AND user_id = ?')
    .get(String(ev.id), req.actor!.id);
  const myCert = db
    .prepare('SELECT * FROM certificates WHERE event_id = ? AND user_id = ?')
    .get(String(ev.id), req.actor!.id);
  const volunteers = db
    .prepare(
      `SELECT ev.id, ev.user_id, u.name, u.email
       FROM event_volunteers ev JOIN users u ON u.id = ev.user_id
       WHERE ev.event_id = ?`
    )
    .all(String(ev.id));
  const feedbackStats = db
    .prepare('SELECT COUNT(*) AS count, AVG(rating) AS avg_rating FROM event_feedback WHERE event_id = ?')
    .get(String(ev.id));

  res.json({
    event: {
      ...ev,
      isPaid: Boolean(ev.is_paid),
      eligibility: JSON.parse(String(ev.eligibility || '{}')),
      customQuestions: JSON.parse(String(ev.custom_questions || '[]')),
    },
    myRegistration: myReg || null,
    myCertificate: myCert || null,
    volunteers,
    feedbackStats,
  });
});

// Create event (with venue clash detection)
eventsRouter.post('/events', requireAuth, authorize('events:create'), (req: AuthedRequest, res) => {
  const parsed = createEventSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid event fields', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  if (d.venueRoomId) {
    const clash = checkVenueClash(d.venueRoomId, d.startsAt, d.endsAt);
    if (clash) {
      sendError(res, 409, 'VENUE_CLASH', clash);
      return;
    }
  }

  const db = getDb();
  const id = createId('evt');
  const now = new Date().toISOString();
  const initialStatus = req.actor!.role === 'ADMIN' ? 'LIVE' : 'PENDING_APPROVAL';

  db.prepare(`
    INSERT INTO events (
      id, creator_id, title, description, category, poster_url, venue_room_id, venue_text,
      starts_at, ends_at, reg_opens_at, reg_closes_at, capacity, registered_count, is_paid,
      eligibility, custom_questions, status, approver_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    req.actor!.id,
    d.title,
    d.description,
    d.category,
    d.posterUrl || '/src/assets/images/event_hackathon_1796550401398.jpg',
    d.venueRoomId || null,
    d.venueText || null,
    d.startsAt,
    d.endsAt,
    d.regOpensAt || now,
    d.regClosesAt || d.startsAt,
    d.capacity,
    d.isPaid ? 1 : 0,
    JSON.stringify(d.eligibility || {}),
    JSON.stringify(d.customQuestions || []),
    initialStatus,
    req.actor!.role === 'ADMIN' ? req.actor!.id : null,
    now
  );

  if (initialStatus === 'PENDING_APPROVAL') {
    const admins = db.prepare(`SELECT id FROM users WHERE role = 'ADMIN'`).all() as Array<{ id: string }>;
    dispatchNotifications(db, {
      userIds: admins.map((a) => a.id),
      category: 'EVENTS',
      title: `Event Approval Requested: ${d.title}`,
      body: `${req.authUser?.name} submitted "${d.title}" for administrative approval.`,
      link: '/events',
    });
  }

  res.status(201).json({ id, status: initialStatus });
});

// Submit a draft event for approval
eventsRouter.post('/events/:id/submit', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id, status, title FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string; status: string; title: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  if (!can(req.actor, 'events:manage', { creatorId: ev.creator_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }
  db.prepare(`UPDATE events SET status = 'PENDING_APPROVAL' WHERE id = ?`).run(ev.id);
  res.json({ ok: true, status: 'PENDING_APPROVAL' });
});

// Admin approval workflow (APPROVED / LIVE / REJECTED / CANCELLED)
eventsRouter.patch('/events/:id/approval', requireAuth, authorize('events:approve'), (req: AuthedRequest, res) => {
  const decision = String(req.body?.status || '').toUpperCase();
  const comment = String(req.body?.comment || '').trim();
  if (!['APPROVED', 'LIVE', 'REJECTED', 'CANCELLED'].includes(decision)) {
    sendError(res, 400, 'INVALID_DECISION', 'Status must be APPROVED, LIVE, REJECTED, or CANCELLED');
    return;
  }

  const db = getDb();
  const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }

  if ((decision === 'APPROVED' || decision === 'LIVE') && ev.venue_room_id) {
    const clash = checkVenueClash(
      String(ev.venue_room_id),
      String(ev.starts_at),
      String(ev.ends_at),
      String(ev.id)
    );
    if (clash) {
      sendError(res, 409, 'VENUE_CLASH', clash);
      return;
    }
  }

  db.prepare('UPDATE events SET status = ?, approver_id = ?, approval_comment = ? WHERE id = ?').run(
    decision,
    req.actor!.id,
    comment || null,
    String(ev.id)
  );

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: `EVENT_${decision}`,
    entity: 'Event',
    entityId: String(ev.id),
    before: { status: ev.status },
    after: { status: decision, comment },
    ip: getClientIp(req),
  });

  dispatchNotifications(db, {
    userIds: [String(ev.creator_id)],
    category: 'EVENTS',
    title: `Event ${decision}: ${String(ev.title)}`,
    body: `Your event "${String(ev.title)}" has been marked ${decision}.${comment ? ` Admin note: ${comment}` : ''}`,
    link: '/events',
  });

  res.json({ ok: true, status: decision });
});

/**
 * Atomic, transaction-safe registration with capacity enforcement & automatic WAITLIST.
 * Impossible to oversell under concurrent requests thanks to BEGIN IMMEDIATE lock in SQLite.
 */
export function registerUserForEventAtomic(
  eventId: string,
  userId: string,
  answers: Record<string, unknown> = {}
): {
  status: 'REGISTERED' | 'WAITLISTED';
  ticketCode: string;
  waitlistPosition: number | null;
  registeredCount: number;
  capacity: number;
} {
  const db = getDb();
  return withTransaction(db, () => {
    const ev = db
      .prepare('SELECT id, title, status, capacity, registered_count FROM events WHERE id = ?')
      .get(eventId) as
      | { id: string; title: string; status: string; capacity: number; registered_count: number }
      | undefined;

    if (!ev) throw new Error('EVENT_NOT_FOUND');
    if (!['LIVE', 'APPROVED'].includes(ev.status)) throw new Error('EVENT_NOT_OPEN');

    const existing = db
      .prepare('SELECT id, status, ticket_code FROM event_registrations WHERE event_id = ? AND user_id = ?')
      .get(eventId, userId) as { id: string; status: string; ticket_code: string } | undefined;

    if (existing && existing.status !== 'CANCELLED') {
      throw new Error('ALREADY_REGISTERED');
    }

    const activeCount = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM event_registrations WHERE event_id = ? AND status IN ('REGISTERED','CHECKED_IN')`)
        .get(eventId) as { c: number }
    ).c;

    const ticketCode = existing?.ticket_code || generateEventTicketCode(eventId, userId, QR_MASTER_KEY);
    const now = new Date().toISOString();

    let nextStatus: 'REGISTERED' | 'WAITLISTED' = 'REGISTERED';
    let waitlistPosition: number | null = null;

    if (activeCount < ev.capacity) {
      nextStatus = 'REGISTERED';
    } else {
      nextStatus = 'WAITLISTED';
      const maxPos = (
        db
          .prepare(`SELECT COALESCE(MAX(waitlist_position), 0) AS m FROM event_registrations WHERE event_id = ? AND status = 'WAITLISTED'`)
          .get(eventId) as { m: number }
      ).m;
      waitlistPosition = maxPos + 1;
    }

    if (existing) {
      db.prepare(`
        UPDATE event_registrations
        SET status = ?, answers = ?, waitlist_position = ?, created_at = ?
        WHERE id = ?
      `).run(nextStatus, JSON.stringify(answers), waitlistPosition, now, existing.id);
    } else {
      db.prepare(`
        INSERT INTO event_registrations (id, event_id, user_id, status, answers, ticket_code, waitlist_position, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(createId('ereg'), eventId, userId, nextStatus, JSON.stringify(answers), ticketCode, waitlistPosition, now);
    }

    const updatedActive =
      nextStatus === 'REGISTERED' ? activeCount + 1 : activeCount;
    db.prepare('UPDATE events SET registered_count = ? WHERE id = ?').run(updatedActive, eventId);

    return {
      status: nextStatus,
      ticketCode,
      waitlistPosition,
      registeredCount: updatedActive,
      capacity: ev.capacity,
    };
  });
}

/**
 * Atomic cancellation + automatic FIFO waitlist promotion.
 */
export function cancelEventRegistrationAtomic(
  eventId: string,
  userId: string
): { cancelled: boolean; promotedUserId: string | null; registeredCount: number } {
  const db = getDb();
  return withTransaction(db, () => {
    const reg = db
      .prepare('SELECT id, status FROM event_registrations WHERE event_id = ? AND user_id = ?')
      .get(eventId, userId) as { id: string; status: string } | undefined;

    if (!reg || reg.status === 'CANCELLED') {
      throw new Error('NOT_REGISTERED');
    }
    if (reg.status === 'CHECKED_IN') {
      throw new Error('ALREADY_CHECKED_IN');
    }

    const wasRegistered = reg.status === 'REGISTERED';
    db.prepare(`UPDATE event_registrations SET status = 'CANCELLED', waitlist_position = NULL WHERE id = ?`).run(
      reg.id
    );

    let promotedUserId: string | null = null;
    if (wasRegistered) {
      const nextInLine = db
        .prepare(
          `SELECT id, user_id FROM event_registrations
           WHERE event_id = ? AND status = 'WAITLISTED'
           ORDER BY waitlist_position ASC, created_at ASC
           LIMIT 1`
        )
        .get(eventId) as { id: string; user_id: string } | undefined;

      if (nextInLine) {
        db.prepare(`UPDATE event_registrations SET status = 'REGISTERED', waitlist_position = NULL WHERE id = ?`).run(
          nextInLine.id
        );
        promotedUserId = nextInLine.user_id;
      }
    }

    const activeCount = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM event_registrations WHERE event_id = ? AND status IN ('REGISTERED','CHECKED_IN')`)
        .get(eventId) as { c: number }
    ).c;
    db.prepare('UPDATE events SET registered_count = ? WHERE id = ?').run(activeCount, eventId);

    return { cancelled: true, promotedUserId, registeredCount: activeCount };
  });
}

eventsRouter.post('/events/:id/register', requireAuth, authorize('events:register'), (req: AuthedRequest, res) => {
  const eventId = String(req.params.id);
  try {
    const result = registerUserForEventAtomic(eventId, req.actor!.id, req.body?.answers || {});
    const db = getDb();
    const ev = db.prepare('SELECT title FROM events WHERE id = ?').get(eventId) as { title: string } | undefined;

    dispatchNotifications(db, {
      userIds: [req.actor!.id],
      category: 'EVENTS',
      title: result.status === 'REGISTERED' ? `Ticket Confirmed: ${ev?.title}` : `Waitlisted: ${ev?.title}`,
      body:
        result.status === 'REGISTERED'
          ? `Your QR ticket (${result.ticketCode}) is ready in My Tickets.`
          : `Event is at capacity. You are #${result.waitlistPosition} on the waitlist and will be promoted automatically if a spot opens.`,
      link: '/events',
    });

    emitEventRegistrationUpdate(eventId, {
      registeredCount: result.registeredCount,
      status: result.status,
      userId: req.actor!.id,
    });

    res.status(201).json(result);
  } catch (err: unknown) {
    const code = err instanceof Error ? err.message : 'REGISTRATION_FAILED';
    if (code === 'EVENT_NOT_FOUND') sendError(res, 404, code, 'Event not found');
    else if (code === 'EVENT_NOT_OPEN') sendError(res, 400, code, 'Registrations are not currently open for this event');
    else if (code === 'ALREADY_REGISTERED') sendError(res, 409, code, 'You are already registered or waitlisted for this event');
    else sendError(res, 500, 'INTERNAL_ERROR', 'Registration failed');
  }
});

eventsRouter.delete('/events/:id/register', requireAuth, (req: AuthedRequest, res) => {
  const eventId = String(req.params.id);
  try {
    const result = cancelEventRegistrationAtomic(eventId, req.actor!.id);
    const db = getDb();
    if (result.promotedUserId) {
      const ev = db.prepare('SELECT title FROM events WHERE id = ?').get(eventId) as { title: string } | undefined;
      dispatchNotifications(db, {
        userIds: [result.promotedUserId],
        category: 'EVENTS',
        title: `Seat Confirmed from Waitlist: ${ev?.title}`,
        body: `A seat opened up and you have been automatically promoted to REGISTERED. Your QR ticket is now active!`,
        link: '/events',
      });
    }

    emitEventRegistrationUpdate(eventId, {
      registeredCount: result.registeredCount,
      promotedUserId: result.promotedUserId,
    });

    res.json(result);
  } catch (err: unknown) {
    const code = err instanceof Error ? err.message : 'CANCEL_FAILED';
    if (code === 'NOT_REGISTERED') sendError(res, 404, code, 'No active registration found');
    else if (code === 'ALREADY_CHECKED_IN') sendError(res, 400, code, 'Cannot cancel after check-in');
    else sendError(res, 500, 'INTERNAL_ERROR', 'Failed to cancel registration');
  }
});

// Organizer / Volunteer views registration roster
eventsRouter.get('/events/:id/registrations', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  const vols = (
    db.prepare('SELECT user_id FROM event_volunteers WHERE event_id = ?').all(ev.id) as Array<{ user_id: string }>
  ).map((v) => v.user_id);

  if (!can(req.actor, 'events:checkin', { creatorId: ev.creator_id, eventId: ev.id, volunteerUserIds: vols })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to view event registrations');
    return;
  }

  const registrations = db
    .prepare(
      `SELECT er.*, u.name AS user_name, u.email, sp.roll_no
       FROM event_registrations er
       JOIN users u ON u.id = er.user_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       WHERE er.event_id = ?
       ORDER BY CASE er.status WHEN 'CHECKED_IN' THEN 0 WHEN 'REGISTERED' THEN 1 WHEN 'WAITLISTED' THEN 2 ELSE 3 END, er.created_at ASC`
    )
    .all(ev.id);

  res.json({ registrations });
});

// My Tickets (for offline PWA ticket wallet; strictly scoped to req.actor.id)
eventsRouter.get('/my/tickets', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const tickets = db
    .prepare(
      `SELECT er.id, er.event_id, er.status, er.ticket_code, er.waitlist_position, er.checked_in_at, er.created_at,
              e.title, e.category, e.poster_url, e.starts_at, e.ends_at, e.venue_text, e.status AS event_status,
              r.name AS room_name,
              c.certificate_no
       FROM event_registrations er
       JOIN events e ON e.id = er.event_id
       LEFT JOIN rooms r ON r.id = e.venue_room_id
       LEFT JOIN certificates c ON c.event_id = er.event_id AND c.user_id = er.user_id
       WHERE er.user_id = ? AND er.status != 'CANCELLED'
       ORDER BY e.starts_at DESC`
    )
    .all(req.actor!.id);
  res.json({ tickets });
});

// IDOR-protected single ticket read endpoint
eventsRouter.get('/tickets/:registrationId', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const reg = db
    .prepare(
      `SELECT er.*, e.creator_id, e.title FROM event_registrations er
       JOIN events e ON e.id = er.event_id
       WHERE er.id = ?`
    )
    .get(req.params.registrationId) as Record<string, unknown> | undefined;

  if (!reg) {
    sendError(res, 404, 'NOT_FOUND', 'Ticket not found');
    return;
  }
  if (!can(req.actor, 'events:read-ticket', { ownerId: String(reg.user_id), creatorId: String(reg.creator_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'You cannot view another user’s event ticket');
    return;
  }
  res.json({ ticket: reg });
});

// Assign volunteer
eventsRouter.post('/events/:id/volunteers', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  if (!can(req.actor, 'events:manage', { creatorId: ev.creator_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Only event organizer or admin can assign volunteers');
    return;
  }

  const emailOrId = String(req.body?.email || req.body?.userId || '').trim().toLowerCase();
  const user = db
    .prepare('SELECT id, name, email FROM users WHERE id = ? OR LOWER(email) = ?')
    .get(emailOrId, emailOrId) as { id: string; name: string; email: string } | undefined;
  if (!user) {
    sendError(res, 404, 'USER_NOT_FOUND', 'Volunteer user not found');
    return;
  }

  db.prepare(`
    INSERT OR IGNORE INTO event_volunteers (id, event_id, user_id, created_at)
    VALUES (?, ?, ?, ?)
  `).run(createId('evvol'), ev.id, user.id, new Date().toISOString());

  res.status(201).json({ ok: true, volunteer: user });
});

// Single ticket check-in (QR ticket code OR manual rollNo/userId)
function processTicketCheckIn(
  eventId: string,
  actorId: string,
  input: { ticketCode?: string; userId?: string; scannedAt?: string }
): {
  result: 'VALID' | 'ALREADY_USED' | 'INVALID' | 'NOT_REGISTERED' | 'WAITLISTED';
  message: string;
  attendee?: { name: string; rollNo?: string | null; checkedInAt?: string | null };
} {
  const db = getDb();
  let reg: Record<string, unknown> | undefined;

  if (input.ticketCode) {
    reg = db
      .prepare(
        `SELECT er.*, u.name AS user_name, sp.roll_no
         FROM event_registrations er
         JOIN users u ON u.id = er.user_id
         LEFT JOIN student_profiles sp ON sp.user_id = u.id
         WHERE er.event_id = ? AND er.ticket_code = ?`
      )
      .get(eventId, input.ticketCode.trim().toUpperCase()) as Record<string, unknown> | undefined;

    if (!reg) {
      return { result: 'INVALID', message: 'Ticket code is invalid or does not belong to this event.' };
    }
    if (!verifyEventTicketSignature(String(reg.ticket_code), eventId, String(reg.user_id), QR_MASTER_KEY)) {
      return { result: 'INVALID', message: 'Ticket HMAC signature verification failed.' };
    }
  } else if (input.userId) {
    reg = db
      .prepare(
        `SELECT er.*, u.name AS user_name, sp.roll_no
         FROM event_registrations er
         JOIN users u ON u.id = er.user_id
         LEFT JOIN student_profiles sp ON sp.user_id = u.id
         WHERE er.event_id = ? AND er.user_id = ?`
      )
      .get(eventId, input.userId) as Record<string, unknown> | undefined;
    if (!reg) {
      return { result: 'NOT_REGISTERED', message: 'Student is not registered for this event.' };
    }
  } else {
    return { result: 'INVALID', message: 'Provide a ticket code or select a registered attendee.' };
  }

  if (reg.status === 'CANCELLED') {
    return { result: 'NOT_REGISTERED', message: 'This registration was cancelled.' };
  }
  if (reg.status === 'WAITLISTED') {
    return {
      result: 'WAITLISTED',
      message: `${String(reg.user_name)} is still on the waitlist (#${String(reg.waitlist_position || '')}).`,
      attendee: { name: String(reg.user_name), rollNo: reg.roll_no ? String(reg.roll_no) : null },
    };
  }
  if (reg.status === 'CHECKED_IN') {
    return {
      result: 'ALREADY_USED',
      message: `Ticket already used by ${String(reg.user_name)} at ${new Date(String(reg.checked_in_at)).toLocaleTimeString()}.`,
      attendee: {
        name: String(reg.user_name),
        rollNo: reg.roll_no ? String(reg.roll_no) : null,
        checkedInAt: String(reg.checked_in_at),
      },
    };
  }

  const checkedInAt = input.scannedAt || new Date().toISOString();
  db.prepare(`
    UPDATE event_registrations
    SET status = 'CHECKED_IN', checked_in_at = ?, checked_in_by_id = ?
    WHERE id = ?
  `).run(checkedInAt, actorId, String(reg.id));

  const checkedCount = (
    db
      .prepare(`SELECT COUNT(*) AS c FROM event_registrations WHERE event_id = ? AND status = 'CHECKED_IN'`)
      .get(eventId) as { c: number }
  ).c;

  emitEventCheckinUpdate(eventId, {
    checkedInCount: checkedCount,
    userName: reg.user_name,
    rollNo: reg.roll_no,
    checkedInAt,
  });

  return {
    result: 'VALID',
    message: `Valid ticket! ${String(reg.user_name)} checked in.`,
    attendee: {
      name: String(reg.user_name),
      rollNo: reg.roll_no ? String(reg.roll_no) : null,
      checkedInAt,
    },
  };
}

eventsRouter.post('/events/:id/check-in', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  const vols = (
    db.prepare('SELECT user_id FROM event_volunteers WHERE event_id = ?').all(ev.id) as Array<{ user_id: string }>
  ).map((v) => v.user_id);

  if (!can(req.actor, 'events:checkin', { creatorId: ev.creator_id, eventId: ev.id, volunteerUserIds: vols })) {
    sendError(res, 403, 'FORBIDDEN', 'Only event organizers, assigned volunteers, or admins can check in tickets');
    return;
  }

  const outcome = processTicketCheckIn(ev.id, req.actor!.id, {
    ticketCode: req.body?.ticketCode,
    userId: req.body?.userId,
  });

  const httpStatus = outcome.result === 'VALID' ? 200 : outcome.result === 'ALREADY_USED' ? 409 : 400;
  res.status(httpStatus).json(outcome);
});

// Offline queue batch sync for volunteer scanner
eventsRouter.post('/events/:id/check-in/batch', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  const vols = (
    db.prepare('SELECT user_id FROM event_volunteers WHERE event_id = ?').all(ev.id) as Array<{ user_id: string }>
  ).map((v) => v.user_id);

  if (!can(req.actor, 'events:checkin', { creatorId: ev.creator_id, eventId: ev.id, volunteerUserIds: vols })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }

  const items = Array.isArray(req.body?.scans)
    ? (req.body.scans as Array<{ ticketCode: string; scannedAt?: string }>)
    : [];

  const results = items.map((item) => ({
    ticketCode: item.ticketCode,
    ...processTicketCheckIn(ev.id, req.actor!.id, {
      ticketCode: item.ticketCode,
      scannedAt: item.scannedAt,
    }),
  }));

  res.json({ synced: results.length, results });
});

// Mark event COMPLETED
eventsRouter.post('/events/:id/complete', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id, title FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string; title: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  if (!can(req.actor, 'events:manage', { creatorId: ev.creator_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Only event organizer or admin can complete this event');
    return;
  }
  db.prepare(`UPDATE events SET status = 'COMPLETED' WHERE id = ?`).run(ev.id);
  res.json({ ok: true, status: 'COMPLETED' });
});

// Issue verifiable participation certificates ONLY for CHECKED_IN attendees
eventsRouter.post('/events/:id/certificates', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id, title, status FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string; title: string; status: string }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  if (!can(req.actor, 'events:manage', { creatorId: ev.creator_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to issue certificates');
    return;
  }
  if (ev.status !== 'COMPLETED') {
    sendError(res, 400, 'EVENT_NOT_COMPLETED', 'Mark the event COMPLETED before generating certificates.');
    return;
  }

  const checkedInUsers = db
    .prepare(`SELECT user_id FROM event_registrations WHERE event_id = ? AND status = 'CHECKED_IN'`)
    .all(ev.id) as Array<{ user_id: string }>;

  const now = new Date().toISOString();
  let issuedCount = 0;
  const issued: Array<{ userId: string; certificateNo: string }> = [];

  for (const row of checkedInUsers) {
    const existing = db
      .prepare('SELECT certificate_no FROM certificates WHERE event_id = ? AND user_id = ?')
      .get(ev.id, row.user_id) as { certificate_no: string } | undefined;
    if (existing) {
      issued.push({ userId: row.user_id, certificateNo: existing.certificate_no });
      continue;
    }
    const certNo = `CC-2026-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    db.prepare('INSERT INTO certificates (id, event_id, user_id, certificate_no, issued_at) VALUES (?, ?, ?, ?, ?)').run(
      createId('cert'),
      ev.id,
      row.user_id,
      certNo,
      now
    );
    issuedCount++;
    issued.push({ userId: row.user_id, certificateNo: certNo });
  }

  dispatchNotifications(db, {
    userIds: checkedInUsers.map((u) => u.user_id),
    category: 'EVENTS',
    title: `Certificate Ready: ${ev.title}`,
    body: `Your verified participation certificate for ${ev.title} is now available to download in My Tickets.`,
    link: '/events',
  });

  res.status(201).json({ ok: true, issuedCount, totalCertificates: issued.length, certificates: issued });
});

// Download PDF certificate
eventsRouter.get('/certificates/:certificateNo/pdf', async (req, res) => {
  const db = getDb();
  const cert = db
    .prepare(
      `SELECT c.certificate_no, c.issued_at, u.name AS student_name, sp.roll_no,
              e.title AS event_title, e.starts_at
       FROM certificates c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       JOIN events e ON e.id = c.event_id
       WHERE c.certificate_no = ?`
    )
    .get(req.params.certificateNo) as Record<string, unknown> | undefined;

  if (!cert) {
    sendError(res, 404, 'CERTIFICATE_NOT_FOUND', 'Certificate not found');
    return;
  }

  const settings = db.prepare('SELECT name FROM institution_settings WHERE id = ?').get('default') as {
    name: string;
  };
  const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const pdf = await generateCertificatePdf({
    institutionName: settings?.name || 'Horizon Institute of Technology',
    studentName: String(cert.student_name),
    rollNo: String(cert.roll_no || 'CAMPUS-MEMBER'),
    eventTitle: String(cert.event_title),
    eventDate: new Date(String(cert.starts_at)).toLocaleDateString('en-IN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }),
    certificateNo: String(cert.certificate_no),
    verifyUrl: `${baseUrl}/verify/${encodeURIComponent(String(cert.certificate_no))}`,
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${String(cert.certificate_no)}.pdf"`);
  res.send(pdf);
});

// PUBLIC certificate verification endpoint (no auth required)
eventsRouter.get('/certificates/verify/:certificateNo', (req, res) => {
  const db = getDb();
  const cert = db
    .prepare(
      `SELECT c.certificate_no, c.issued_at, u.name AS recipient_name, sp.roll_no,
              e.title AS event_title, e.category, e.starts_at, e.venue_text
       FROM certificates c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       JOIN events e ON e.id = c.event_id
       WHERE c.certificate_no = ?`
    )
    .get(req.params.certificateNo) as Record<string, unknown> | undefined;

  const settings = db.prepare('SELECT name FROM institution_settings WHERE id = ?').get('default') as {
    name: string;
  };

  if (!cert) {
    res.status(404).json({
      verified: false,
      message: 'No authentic CampusConnect certificate matches this ID.',
    });
    return;
  }

  res.json({
    verified: true,
    institutionName: settings?.name || 'Horizon Institute of Technology',
    certificate: cert,
  });
});

// Post-event feedback (checked-in attendees only)
eventsRouter.post('/events/:id/feedback', requireAuth, (req: AuthedRequest, res) => {
  const parsed = eventFeedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Rating (1-5) is required', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const reg = db
    .prepare(`SELECT status FROM event_registrations WHERE event_id = ? AND user_id = ?`)
    .get(req.params.id, req.actor!.id) as { status: string } | undefined;

  if (!reg || reg.status !== 'CHECKED_IN') {
    sendError(res, 403, 'ATTENDEE_ONLY', 'Only checked-in attendees can submit feedback for this event.');
    return;
  }

  db.prepare(`
    INSERT INTO event_feedback (id, event_id, user_id, rating, comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_id, user_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment
  `).run(createId('efbk'), String(req.params.id), req.actor!.id, parsed.data.rating, parsed.data.comment, new Date().toISOString());

  res.status(201).json({ ok: true });
});

eventsRouter.get('/events/:id/feedback', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const feedback = db
    .prepare(
      `SELECT ef.*, u.name AS user_name
       FROM event_feedback ef JOIN users u ON u.id = ef.user_id
       WHERE ef.event_id = ? ORDER BY ef.created_at DESC`
    )
    .all(req.params.id);
  const agg = db
    .prepare('SELECT COUNT(*) AS count, AVG(rating) AS avg_rating FROM event_feedback WHERE event_id = ?')
    .get(req.params.id);
  res.json({ summary: agg, feedback });
});

eventsRouter.get('/events/:id/analytics', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const ev = db.prepare('SELECT id, creator_id, capacity FROM events WHERE id = ?').get(req.params.id) as
    | { id: string; creator_id: string; capacity: number }
    | undefined;
  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }
  if (!can(req.actor, 'events:manage', { creatorId: ev.creator_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }

  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status IN ('REGISTERED','CHECKED_IN') THEN 1 ELSE 0 END) AS registered,
         SUM(CASE WHEN status = 'CHECKED_IN' THEN 1 ELSE 0 END) AS checked_in,
         SUM(CASE WHEN status = 'WAITLISTED' THEN 1 ELSE 0 END) AS waitlisted,
         SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled
       FROM event_registrations WHERE event_id = ?`
    )
    .get(ev.id) as Record<string, number>;

  const registered = Number(counts.registered || 0);
  const checkedIn = Number(counts.checked_in || 0);
  res.json({
    capacity: ev.capacity,
    registered,
    checkedIn,
    waitlisted: Number(counts.waitlisted || 0),
    cancelled: Number(counts.cancelled || 0),
    noShowCount: Math.max(0, registered - checkedIn),
    conversionRate: registered > 0 ? Number(((checkedIn / registered) * 100).toFixed(1)) : 0,
  });
});

// Download .ics for single event
eventsRouter.get('/events/:id/ics', (req, res) => {
  const db = getDb();
  const ev = db
    .prepare(
      `SELECT e.id, e.title, e.description, e.starts_at, e.ends_at, e.venue_text, r.name AS room_name
       FROM events e LEFT JOIN rooms r ON r.id = e.venue_room_id WHERE e.id = ?`
    )
    .get(req.params.id) as Record<string, string | null> | undefined;

  if (!ev) {
    sendError(res, 404, 'NOT_FOUND', 'Event not found');
    return;
  }

  const ics = generateSingleEventIcs({
    id: String(ev.id),
    title: String(ev.title),
    description: String(ev.description),
    venue: String(ev.room_name || ev.venue_text || 'Campus'),
    startsAt: String(ev.starts_at),
    endsAt: String(ev.ends_at),
  });

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="event-${ev.id}.ics"`);
  res.send(ics);
});

import { Router } from 'express';
import { createExceptionSchema, createSlotSchema } from '../../shared/schemas.ts';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  getClientIp,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can } from '../policy/index.ts';
import { dispatchNotifications, writeAuditLog } from '../services/notifications.ts';
import { runtimeCache } from '../services/runtime-cache.ts';
import {
  detectTimetableConflicts,
  findFreeSlots,
  generateTimetableIcs,
  getInstitutionNow,
  type SlotCandidate,
} from '../services/timetable-logic.ts';
import { emitTimetableChanged } from '../sockets/index.ts';

export const timetableRouter = Router();

interface EnrichedSlot {
  id: string;
  course_id: string;
  course_code: string;
  course_name: string;
  color_index: number;
  section_id: string;
  section_name: string;
  faculty_id: string;
  faculty_name: string;
  room_id: string;
  room_name: string;
  building: string;
  weekday: number;
  start_minutes: number;
  end_minutes: number;
  term_id: string;
}

function querySlots(whereClause: string, params: Array<string | number>): EnrichedSlot[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT ts.id, ts.course_id, c.code AS course_code, c.name AS course_name, c.color_index,
              ts.section_id, s.name AS section_name,
              ts.faculty_id, u.name AS faculty_name,
              ts.room_id, r.name AS room_name, r.building,
              ts.weekday, ts.start_minutes, ts.end_minutes, ts.term_id
       FROM timetable_slots ts
       JOIN courses c ON c.id = ts.course_id
       JOIN sections s ON s.id = ts.section_id
       JOIN users u ON u.id = ts.faculty_id
       JOIN rooms r ON r.id = ts.room_id
       WHERE ${whereClause}
       ORDER BY ts.weekday ASC, ts.start_minutes ASC`
    )
    .all(...params) as unknown as EnrichedSlot[];
}

function queryExceptionsForSlots(slotIds: string[]) {
  if (slotIds.length === 0) return [];
  const db = getDb();
  const placeholders = slotIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT te.*, r.name AS new_room_name, u.name AS substitute_faculty_name
       FROM timetable_exceptions te
       LEFT JOIN rooms r ON r.id = te.new_room_id
       LEFT JOIN users u ON u.id = te.substitute_faculty_id
       WHERE te.slot_id IN (${placeholders})
       ORDER BY te.date DESC`
    )
    .all(...slotIds);
}

function getAllSlotsAsCandidates(): SlotCandidate[] {
  const slots = querySlots('1=1', []);
  return slots.map((s) => ({
    id: s.id,
    courseId: s.course_id,
    courseCode: s.course_code,
    courseName: s.course_name,
    sectionId: s.section_id,
    sectionName: s.section_name,
    facultyId: s.faculty_id,
    facultyName: s.faculty_name,
    roomId: s.room_id,
    roomName: s.room_name,
    weekday: s.weekday,
    startMinutes: s.start_minutes,
    endMinutes: s.end_minutes,
    termId: s.term_id,
  }));
}

function buildTimetableResponse(slots: EnrichedSlot[]) {
  const db = getDb();
  const settings = db.prepare('SELECT timezone FROM institution_settings WHERE id = ?').get('default') as {
    timezone: string;
  };
  const nowInfo = getInstitutionNow(settings?.timezone || 'Asia/Kolkata');
  const exceptions = queryExceptionsForSlots(slots.map((s) => s.id));
  const holidays = db.prepare('SELECT * FROM holidays ORDER BY date ASC').all();
  return {
    slots,
    exceptions,
    holidays,
    now: nowInfo,
    timezone: settings?.timezone || 'Asia/Kolkata',
  };
}

timetableRouter.get('/timetable/me', requireAuth, authorize('timetable:read'), (req: AuthedRequest, res) => {
  const actor = req.actor!;
  const cacheKey = `timetable:me:${actor.id}`;
  const cached = runtimeCache.get<Record<string, unknown>>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  let slots: EnrichedSlot[] = [];
  if (actor.role === 'STUDENT' && actor.sectionId) {
    slots = querySlots('ts.section_id = ?', [actor.sectionId]);
  } else if (actor.role === 'FACULTY') {
    slots = querySlots('ts.faculty_id = ?', [actor.id]);
  } else {
    slots = querySlots('1=1', []);
  }

  const payload = buildTimetableResponse(slots);
  runtimeCache.set(cacheKey, payload, 60_000);
  res.json(payload);
});

timetableRouter.get('/timetable/section/:id', requireAuth, authorize('timetable:read'), (req, res) => {
  const slots = querySlots('ts.section_id = ?', [String(req.params.id)]);
  res.json(buildTimetableResponse(slots));
});

timetableRouter.get('/timetable/faculty/:id', requireAuth, authorize('timetable:read'), (req, res) => {
  const slots = querySlots('ts.faculty_id = ?', [String(req.params.id)]);
  res.json(buildTimetableResponse(slots));
});

timetableRouter.get('/timetable/room/:id', requireAuth, authorize('timetable:read'), (req, res) => {
  const slots = querySlots('ts.room_id = ?', [String(req.params.id)]);
  res.json(buildTimetableResponse(slots));
});

// Create weekly slot with strict room/faculty/section conflict detection
timetableRouter.post('/timetable/slots', requireAuth, authorize('timetable:edit'), (req: AuthedRequest, res) => {
  const parsed = createSlotSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid timetable slot data', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  const existing = getAllSlotsAsCandidates();
  const conflicts = detectTimetableConflicts(d, existing);

  if (conflicts.length > 0) {
    sendError(res, 409, 'TIMETABLE_CONFLICT', conflicts[0].message, { conflicts });
    return;
  }

  const db = getDb();
  const id = createId('slot');
  db.prepare(`
    INSERT INTO timetable_slots (id, course_id, section_id, faculty_id, room_id, weekday, start_minutes, end_minutes, term_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, d.courseId, d.sectionId, d.facultyId, d.roomId, d.weekday, d.startMinutes, d.endMinutes, d.termId);

  runtimeCache.invalidatePrefix('timetable:');
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'TIMETABLE_SLOT_CREATED',
    entity: 'TimetableSlot',
    entityId: id,
    after: d,
    ip: getClientIp(req),
  });
  emitTimetableChanged(d.sectionId, { action: 'SLOT_CREATED', slotId: id });

  const created = querySlots('ts.id = ?', [id])[0];
  res.status(201).json({ slot: created });
});

timetableRouter.patch('/timetable/slots/:id', requireAuth, authorize('timetable:edit'), (req: AuthedRequest, res) => {
  const parsed = createSlotSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid timetable slot update', parsed.error.flatten());
    return;
  }

  const slotId = String(req.params.id);
  const d = parsed.data;
  const existing = getAllSlotsAsCandidates();
  const conflicts = detectTimetableConflicts({ ...d, id: slotId }, existing);

  if (conflicts.length > 0) {
    sendError(res, 409, 'TIMETABLE_CONFLICT', conflicts[0].message, { conflicts });
    return;
  }

  const db = getDb();
  db.prepare(`
    UPDATE timetable_slots
    SET course_id = ?, section_id = ?, faculty_id = ?, room_id = ?, weekday = ?, start_minutes = ?, end_minutes = ?, term_id = ?
    WHERE id = ?
  `).run(d.courseId, d.sectionId, d.facultyId, d.roomId, d.weekday, d.startMinutes, d.endMinutes, d.termId, slotId);

  runtimeCache.invalidatePrefix('timetable:');
  emitTimetableChanged(d.sectionId, { action: 'SLOT_UPDATED', slotId });
  res.json({ slot: querySlots('ts.id = ?', [slotId])[0] });
});

timetableRouter.delete('/timetable/slots/:id', requireAuth, authorize('timetable:edit'), (req: AuthedRequest, res) => {
  const db = getDb();
  const slot = db.prepare('SELECT id, section_id FROM timetable_slots WHERE id = ?').get(req.params.id) as
    | { id: string; section_id: string }
    | undefined;
  if (!slot) {
    sendError(res, 404, 'NOT_FOUND', 'Timetable slot not found');
    return;
  }
  db.prepare('DELETE FROM timetable_slots WHERE id = ?').run(slot.id);
  runtimeCache.invalidatePrefix('timetable:');
  emitTimetableChanged(slot.section_id, { action: 'SLOT_DELETED', slotId: slot.id });
  res.json({ ok: true });
});

// Exceptions (CANCEL / RESCHEDULE / SUBSTITUTE) with immediate student notifications
timetableRouter.post('/timetable/exceptions', requireAuth, (req: AuthedRequest, res) => {
  const parsed = createExceptionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid exception payload', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  const db = getDb();
  const slot = querySlots('ts.id = ?', [d.slotId])[0];
  if (!slot) {
    sendError(res, 404, 'NOT_FOUND', 'Timetable slot not found');
    return;
  }

  if (!can(req.actor, 'timetable:exception', { facultyId: slot.faculty_id, courseId: slot.course_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Only assigned faculty or admin can modify this class');
    return;
  }

  const id = createId('tex');
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO timetable_exceptions (
      id, slot_id, date, type, new_start, new_end, new_room_id, substitute_faculty_id, reason, created_by_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slot_id, date) DO UPDATE SET
      type = excluded.type,
      new_start = excluded.new_start,
      new_end = excluded.new_end,
      new_room_id = excluded.new_room_id,
      substitute_faculty_id = excluded.substitute_faculty_id,
      reason = excluded.reason,
      created_by_id = excluded.created_by_id,
      created_at = excluded.created_at
  `).run(
    id,
    d.slotId,
    d.date,
    d.type,
    d.newStart ?? null,
    d.newEnd ?? null,
    d.newRoomId ?? null,
    d.substituteFacultyId ?? null,
    d.reason,
    req.actor!.id,
    now
  );

  runtimeCache.invalidatePrefix('timetable:');

  // Notify every enrolled student in that section immediately
  const students = db
    .prepare('SELECT student_id FROM enrollments WHERE course_id = ? AND section_id = ?')
    .all(slot.course_id, slot.section_id) as Array<{ student_id: string }>;

  const verb =
    d.type === 'CANCEL' ? 'Cancelled' : d.type === 'RESCHEDULE' ? 'Rescheduled' : 'Substitute Assigned';
  const notifiedCount = dispatchNotifications(db, {
    userIds: students.map((s) => s.student_id),
    category: 'TIMETABLE',
    title: `${slot.course_code} ${verb} (${d.date})`,
    body: `${slot.course_name} for ${slot.section_name} on ${d.date} has been marked as ${verb.toLowerCase()}. Reason: ${d.reason}`,
    link: '/timetable',
  });

  emitTimetableChanged(slot.section_id, {
    action: 'EXCEPTION_CREATED',
    slotId: slot.id,
    date: d.date,
    type: d.type,
  });

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: `TIMETABLE_${d.type}`,
    entity: 'TimetableException',
    entityId: id,
    after: { ...d, notifiedCount },
    ip: getClientIp(req),
  });

  res.status(201).json({ ok: true, id, notifiedCount });
});

// Free-slot finder
timetableRouter.get('/timetable/free-slots', requireAuth, (req, res) => {
  const sectionId = String(req.query.sectionId || '');
  const facultyId = String(req.query.facultyId || '');
  const roomId = req.query.roomId ? String(req.query.roomId) : undefined;
  const durationMinutes = Number(req.query.duration || 60);

  if (!sectionId || !facultyId) {
    sendError(res, 400, 'VALIDATION_ERROR', 'sectionId and facultyId query parameters are required');
    return;
  }

  const db = getDb();
  const term = db.prepare('SELECT id FROM terms WHERE is_active = 1 LIMIT 1').get() as { id: string } | undefined;
  const rooms = db.prepare('SELECT id, name, building, capacity FROM rooms').all() as Array<{
    id: string;
    name: string;
    building: string;
    capacity: number;
  }>;
  const roomMap = new Map(rooms.map((r) => [r.id, r]));

  const suggestions = findFreeSlots({
    termId: term?.id || 'term-odd-2026',
    sectionId,
    facultyId,
    roomId,
    durationMinutes,
    existingSlots: getAllSlotsAsCandidates(),
    allRoomIds: rooms.map((r) => r.id),
  }).map((s) => ({
    ...s,
    availableRooms: s.availableRoomIds.map((rid) => roomMap.get(rid)).filter(Boolean),
  }));

  res.json({ suggestions });
});

// Free rooms right now (with optional capacity filter)
timetableRouter.get('/rooms/free-now', requireAuth, (req, res) => {
  const minCapacity = Number(req.query.minCapacity || 0);
  const db = getDb();
  const settings = db.prepare('SELECT timezone FROM institution_settings WHERE id = ?').get('default') as {
    timezone: string;
  };
  const nowInfo = getInstitutionNow(settings?.timezone || 'Asia/Kolkata');

  const weekdayOverride = req.query.weekday ? Number(req.query.weekday) : nowInfo.weekday;
  const minuteOverride = req.query.minutes ? Number(req.query.minutes) : nowInfo.minutesOfDay;

  const busySlotRooms = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT room_id FROM timetable_slots
           WHERE weekday = ? AND start_minutes <= ? AND end_minutes > ?`
        )
        .all(weekdayOverride, minuteOverride, minuteOverride) as Array<{ room_id: string }>
    ).map((r) => r.room_id)
  );

  const nowIso = new Date().toISOString();
  const busyEventRooms = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT venue_room_id FROM events
           WHERE venue_room_id IS NOT NULL AND status IN ('APPROVED', 'LIVE')
             AND starts_at <= ? AND ends_at > ?`
        )
        .all(nowIso, nowIso) as Array<{ venue_room_id: string }>
    ).map((r) => r.venue_room_id)
  );

  const allRooms = db
    .prepare('SELECT * FROM rooms WHERE capacity >= ? ORDER BY capacity ASC, name ASC')
    .all(minCapacity) as Array<Record<string, unknown>>;

  const freeRooms = allRooms.filter(
    (r) => !busySlotRooms.has(String(r.id)) && !busyEventRooms.has(String(r.id))
  );

  res.json({
    checkedAt: nowInfo,
    freeRooms,
    busyRoomIds: Array.from(new Set([...busySlotRooms, ...busyEventRooms])),
  });
});

function sendUserIcs(userId: string, res: import('express').Response) {
  const db = getDb();
  const user = db
    .prepare('SELECT id, name, role FROM users WHERE id = ? AND is_active = 1')
    .get(userId) as { id: string; name: string; role: string } | undefined;
  if (!user) {
    sendError(res, 404, 'NOT_FOUND', 'Calendar feed not found');
    return;
  }

  let slots: EnrichedSlot[] = [];
  if (user.role === 'STUDENT') {
    const sp = db.prepare('SELECT section_id FROM student_profiles WHERE user_id = ?').get(user.id) as
      | { section_id: string }
      | undefined;
    if (sp) slots = querySlots('ts.section_id = ?', [sp.section_id]);
  } else if (user.role === 'FACULTY') {
    slots = querySlots('ts.faculty_id = ?', [user.id]);
  } else {
    slots = querySlots('1=1', []);
  }

  const term = db.prepare('SELECT * FROM terms WHERE is_active = 1 LIMIT 1').get() as
    | { start_date: string; end_date: string }
    | undefined;
  const settings = db.prepare('SELECT timezone FROM institution_settings WHERE id = ?').get('default') as {
    timezone: string;
  };

  const ics = generateTimetableIcs({
    calendarName: `CampusConnect — ${user.name}`,
    timezone: settings?.timezone || 'Asia/Kolkata',
    termStartDate: term?.start_date || '2026-08-01',
    termEndDate: term?.end_date || '2026-12-31',
    slots: slots.map((s) => ({
      id: s.id,
      courseCode: s.course_code,
      courseName: s.course_name,
      roomName: `${s.room_name} (${s.building})`,
      facultyName: s.faculty_name,
      weekday: s.weekday,
      startMinutes: s.start_minutes,
      endMinutes: s.end_minutes,
    })),
  });

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="campusconnect-timetable.ics"');
  res.send(ics);
}

timetableRouter.get('/timetable/me.ics', requireAuth, (req: AuthedRequest, res) => {
  sendUserIcs(req.actor!.id, res);
});

timetableRouter.get('/calendar/feed/:token.ics', (req, res) => {
  const db = getDb();
  const user = db
    .prepare('SELECT id FROM users WHERE calendar_token = ? AND is_active = 1')
    .get(req.params.token) as { id: string } | undefined;
  if (!user) {
    sendError(res, 404, 'NOT_FOUND', 'Invalid calendar feed token');
    return;
  }
  sendUserIcs(user.id, res);
});

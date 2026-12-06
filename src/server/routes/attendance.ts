import { Router } from 'express';
import {
  bulkAttendanceSchema,
  checkInSchema,
  manualAttendanceEditSchema,
  startAttendanceSessionSchema,
} from '../../shared/schemas.ts';
import type { AttendanceStatus } from '../../shared/types.ts';
import { getDb, withTransaction } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  getClientIp,
  getIpPrefix,
  QR_MASTER_KEY,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can } from '../policy/index.ts';
import { calculateAttendanceMetrics, detectTimingAnomaly } from '../services/attendance-math.ts';
import { writeAuditLog } from '../services/notifications.ts';
import { generateAttendanceReportPdf } from '../services/pdf-generator.ts';
import {
  buildQrPayload,
  evaluateGeofence,
  extractTokenString,
  generateSessionSecret,
  hashDeviceFingerprint,
  verifyQrToken,
  verifySixDigitCode,
} from '../services/qr.ts';
import { runtimeCache } from '../services/runtime-cache.ts';
import {
  emitAttendanceCheckin,
  emitAttendanceFlagged,
  emitAttendanceSessionClosed,
  ensureQrRotationBroadcaster,
} from '../sockets/index.ts';

export const attendanceRouter = Router();

function getSettings() {
  const db = getDb();
  const s = db
    .prepare('SELECT name, attendance_threshold, excused_counts_as_present, qr_rotation_seconds FROM institution_settings WHERE id = ?')
    .get('default') as
    | { name: string; attendance_threshold: number; excused_counts_as_present: number; qr_rotation_seconds: number }
    | undefined;
  return {
    name: s?.name || 'Horizon Institute of Technology',
    threshold: s?.attendance_threshold ?? 75,
    excusedCountsAsPresent: Boolean(s?.excused_counts_as_present ?? 1),
    qrRotationSeconds: s?.qr_rotation_seconds ?? 20,
  };
}

// List active and recent sessions for faculty/admin
attendanceRouter.get('/attendance/sessions', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const actor = req.actor!;
  if (actor.role === 'STUDENT') {
    sendError(res, 403, 'FORBIDDEN', 'Students cannot list faculty attendance sessions');
    return;
  }

  const courseId = req.query.courseId ? String(req.query.courseId) : '';
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (actor.role === 'FACULTY') {
    where.push('s.faculty_id = ?');
    params.push(actor.id);
  }
  if (courseId) {
    where.push('s.course_id = ?');
    params.push(courseId);
  }

  const sessions = db
    .prepare(
      `SELECT s.id, s.slot_id, s.course_id, c.code AS course_code, c.name AS course_name,
              s.section_id, sec.name AS section_name, s.faculty_id, u.name AS faculty_name,
              s.room_id, r.name AS room_name, r.building, s.date, s.started_at, s.closed_at,
              s.expires_at, s.status, s.mode, s.geofence_required, s.device_binding_required,
              s.rotation_seconds, s.late_after_minutes, s.counter,
              (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = s.course_id AND e.section_id = s.section_id) AS total_enrolled,
              (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND ar.status IN ('PRESENT','LATE')) AS checked_in_count,
              (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = s.id AND (ar.status = 'PENDING' OR ar.flags != '[]')) AS flagged_count
       FROM attendance_sessions s
       JOIN courses c ON c.id = s.course_id
       JOIN sections sec ON sec.id = s.section_id
       JOIN users u ON u.id = s.faculty_id
       JOIN rooms r ON r.id = s.room_id
       WHERE ${where.join(' AND ')}
       ORDER BY CASE WHEN s.status = 'OPEN' THEN 0 ELSE 1 END, s.started_at DESC
       LIMIT 40`
    )
    .all(...params);

  res.json({ sessions });
});

// Start a new QR / Manual attendance session
attendanceRouter.post('/attendance/sessions', requireAuth, (req: AuthedRequest, res) => {
  const parsed = startAttendanceSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid attendance session configuration', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  if (!can(req.actor, 'attendance:start', { courseId: d.courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'You can only start attendance sessions for your assigned courses');
    return;
  }

  const db = getDb();

  // Edge case 1: Block session creation on non-working holidays
  const holiday = db
    .prepare('SELECT name, is_working_day FROM holidays WHERE date = ?')
    .get(d.date) as { name: string; is_working_day: number } | undefined;
  if (holiday && !holiday.is_working_day) {
    sendError(res, 400, 'HOLIDAY_BLOCKED', `Cannot start attendance on holiday: ${holiday.name} (${d.date})`);
    return;
  }

  // Edge case 2: Block session creation if timetable slot was CANCELLED on that date
  if (d.slotId) {
    const exc = db
      .prepare(`SELECT type, reason FROM timetable_exceptions WHERE slot_id = ? AND date = ?`)
      .get(d.slotId, d.date) as { type: string; reason: string } | undefined;
    if (exc && exc.type === 'CANCEL') {
      sendError(res, 400, 'CLASS_CANCELLED', `Cannot start attendance: class was cancelled (${exc.reason})`);
      return;
    }
  }

  const sessionId = createId('att');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + d.durationMinutes * 60_000).toISOString();
  const secret = generateSessionSecret();

  db.prepare(`
    INSERT INTO attendance_sessions (
      id, slot_id, course_id, section_id, faculty_id, room_id, date,
      started_at, expires_at, status, mode, geofence_required,
      device_binding_required, rotation_seconds, late_after_minutes, secret, counter
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, ?, 0)
  `).run(
    sessionId,
    d.slotId ?? null,
    d.courseId,
    d.sectionId,
    req.actor!.id,
    d.roomId,
    d.date,
    now.toISOString(),
    expiresAt,
    d.mode,
    d.geofenceRequired ? 1 : 0,
    d.deviceBindingRequired ? 1 : 0,
    d.rotationSeconds,
    d.lateAfterMinutes,
    secret
  );

  ensureQrRotationBroadcaster(sessionId);
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'ATTENDANCE_SESSION_STARTED',
    entity: 'AttendanceSession',
    entityId: sessionId,
    after: { courseId: d.courseId, sectionId: d.sectionId, date: d.date, geofenceRequired: d.geofenceRequired },
    ip: getClientIp(req),
  });

  const qr = buildQrPayload(sessionId, secret, d.rotationSeconds);
  res.status(201).json({ sessionId, status: 'OPEN', qr, expiresAt });
});

// Close an attendance session and auto-mark absent for unchecked students
attendanceRouter.post('/attendance/sessions/:id/close', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const session = db
    .prepare('SELECT id, faculty_id, course_id, section_id, status FROM attendance_sessions WHERE id = ?')
    .get(req.params.id) as
    | { id: string; faculty_id: string; course_id: string; section_id: string; status: string }
    | undefined;

  if (!session) {
    sendError(res, 404, 'NOT_FOUND', 'Attendance session not found');
    return;
  }
  if (!can(req.actor, 'attendance:edit', { facultyId: session.faculty_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Only session faculty or admin can close this session');
    return;
  }

  const now = new Date().toISOString();
  withTransaction(db, () => {
    db.prepare(`UPDATE attendance_sessions SET status = 'CLOSED', closed_at = ? WHERE id = ?`).run(now, session.id);

    // Mark enrolled students who haven't checked in as ABSENT
    const enrolled = db
      .prepare('SELECT student_id FROM enrollments WHERE course_id = ? AND section_id = ?')
      .all(session.course_id, session.section_id) as Array<{ student_id: string }>;

    const insAbs = db.prepare(`
      INSERT OR IGNORE INTO attendance_records (id, session_id, student_id, status, method, flags)
      VALUES (?, ?, ?, 'ABSENT', 'MANUAL', '[]')
    `);
    for (const e of enrolled) {
      insAbs.run(createId('rec'), session.id, e.student_id);
    }
  });

  emitAttendanceSessionClosed(session.id);
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'ATTENDANCE_SESSION_CLOSED',
    entity: 'AttendanceSession',
    entityId: session.id,
    ip: getClientIp(req),
  });

  res.json({ ok: true, status: 'CLOSED', closedAt: now });
});

// Live session details (checked-in list, not-yet-checked-in list, flagged/pending records)
attendanceRouter.get('/attendance/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const session = db
    .prepare(
      `SELECT s.id, s.slot_id, s.course_id, c.code AS course_code, c.name AS course_name,
              s.section_id, sec.name AS section_name, s.faculty_id, u.name AS faculty_name,
              s.room_id, r.name AS room_name, r.building, r.radius_meters,
              s.date, s.started_at, s.closed_at, s.expires_at, s.status, s.mode,
              s.geofence_required, s.device_binding_required, s.rotation_seconds,
              s.late_after_minutes, s.counter, s.secret
       FROM attendance_sessions s
       JOIN courses c ON c.id = s.course_id
       JOIN sections sec ON sec.id = s.section_id
       JOIN users u ON u.id = s.faculty_id
       JOIN rooms r ON r.id = s.room_id
       WHERE s.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!session) {
    sendError(res, 404, 'NOT_FOUND', 'Attendance session not found');
    return;
  }

  if (!can(req.actor, 'attendance:view-session', { facultyId: String(session.faculty_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have access to this attendance session');
    return;
  }

  const enrolled = db
    .prepare(
      `SELECT u.id AS student_id, u.name AS student_name, u.email, sp.roll_no
       FROM enrollments e
       JOIN users u ON u.id = e.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE e.course_id = ? AND e.section_id = ?
       ORDER BY sp.roll_no ASC`
    )
    .all(String(session.course_id), String(session.section_id)) as Array<{
    student_id: string;
    student_name: string;
    email: string;
    roll_no: string;
  }>;

  const records = db
    .prepare(
      `SELECT ar.*, u.name AS student_name, sp.roll_no
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE ar.session_id = ?
       ORDER BY ar.checked_in_at DESC, sp.roll_no ASC`
    )
    .all(String(session.id)) as Array<Record<string, unknown>>;

  const recordMap = new Map(records.map((r) => [String(r.student_id), r]));
  const parsedRecords = records.map((r) => ({
    ...r,
    status: String(r.status),
    flags: JSON.parse(String(r.flags || '[]')) as string[],
  }));

  const notCheckedIn = enrolled.filter((st) => {
    const rec = recordMap.get(st.student_id);
    return !rec || rec.status === 'ABSENT';
  });

  const flagged = parsedRecords.filter((r) => r.status === 'PENDING' || r.flags.length > 0);
  const checkedIn = parsedRecords.filter((r) => r.status === 'PRESENT' || r.status === 'LATE' || r.status === 'EXCUSED');

  const qr =
    session.status === 'OPEN'
      ? buildQrPayload(String(session.id), String(session.secret), Number(session.rotation_seconds))
      : null;

  const { secret: _hiddenSecret, ...safeSession } = session;

  res.json({
    session: safeSession,
    qr,
    enrolled,
    records: parsedRecords,
    checkedIn,
    notCheckedIn,
    flagged,
    summary: {
      totalEnrolled: enrolled.length,
      checkedIn: checkedIn.length,
      flagged: flagged.length,
      notCheckedIn: notCheckedIn.length,
    },
  });
});

// Rotating QR endpoint for Projector View
attendanceRouter.get('/attendance/sessions/:id/qr', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const session = db
    .prepare(
      `SELECT s.id, s.faculty_id, s.status, s.secret, s.rotation_seconds, s.counter,
              c.code AS course_code, c.name AS course_name, sec.name AS section_name, r.name AS room_name
       FROM attendance_sessions s
       JOIN courses c ON c.id = s.course_id
       JOIN sections sec ON sec.id = s.section_id
       JOIN rooms r ON r.id = s.room_id
       WHERE s.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!session) {
    sendError(res, 404, 'NOT_FOUND', 'Session not found');
    return;
  }
  if (!can(req.actor, 'attendance:view-session', { facultyId: String(session.faculty_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to view session QR');
    return;
  }
  if (session.status !== 'OPEN') {
    sendError(res, 400, 'SESSION_NOT_OPEN', 'Attendance session is closed');
    return;
  }

  const qr = buildQrPayload(String(session.id), String(session.secret), Number(session.rotation_seconds));
  res.json({
    qr,
    meta: {
      courseCode: session.course_code,
      courseName: session.course_name,
      sectionName: session.section_name,
      roomName: session.room_name,
      counter: session.counter,
    },
  });
});

// Student Check-in (QR token OR 6-digit code) with full anti-proxy pipeline
attendanceRouter.post(
  '/attendance/check-in',
  requireAuth,
  authorize('attendance:check-in'),
  (req: AuthedRequest, res) => {
    const parsed = checkInSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Provide a valid QR token or 6-digit code', parsed.error.flatten());
      return;
    }

    const d = parsed.data;
    const db = getDb();
    const studentId = req.actor!.id;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let sessionRow: Record<string, unknown> | undefined;
    let method: 'QR' | 'CODE' = 'QR';
    let matchedStep = 0;
    let replayKey = '';

    if (d.token) {
      method = 'QR';
      const extracted = extractTokenString(d.token);
      const [sid] = extracted.split('.');
      if (!sid) {
        sendError(res, 400, 'INVALID_QR', 'QR code format is invalid');
        return;
      }
      sessionRow = db
        .prepare(
          `SELECT s.*, r.lat AS room_lat, r.lng AS room_lng, r.radius_meters,
                  c.code AS course_code, c.name AS course_name
           FROM attendance_sessions s
           JOIN rooms r ON r.id = s.room_id
           JOIN courses c ON c.id = s.course_id
           WHERE s.id = ?`
        )
        .get(sid) as Record<string, unknown> | undefined;

      if (!sessionRow) {
        sendError(res, 404, 'SESSION_NOT_FOUND', 'Attendance session does not exist');
        return;
      }
      if (sessionRow.status !== 'OPEN') {
        sendError(res, 400, 'SESSION_CLOSED', 'This attendance session is already closed');
        return;
      }

      const verify = verifyQrToken(
        extracted,
        String(sessionRow.id),
        String(sessionRow.secret),
        Number(sessionRow.rotation_seconds),
        nowMs
      );
      if (!verify.valid) {
        const msg =
          verify.reason === 'EXPIRED'
            ? 'QR code expired. Please scan the newly rotated code on the projector.'
            : 'QR signature verification failed (invalid or tampered token).';
        sendError(res, 400, `QR_${verify.reason}`, msg);
        return;
      }
      matchedStep = verify.matchedStep!;
      replayKey = `qr-replay:${sessionRow.id}:${matchedStep}:${studentId}`;
    } else if (d.code) {
      method = 'CODE';
      // Search specified session or any currently OPEN session matching the rotating 6-digit code
      const openSessions = (
        d.sessionId
          ? db
              .prepare(
                `SELECT s.*, r.lat AS room_lat, r.lng AS room_lng, r.radius_meters,
                        c.code AS course_code, c.name AS course_name
                 FROM attendance_sessions s
                 JOIN rooms r ON r.id = s.room_id
                 JOIN courses c ON c.id = s.course_id
                 WHERE s.id = ?`
              )
              .all(d.sessionId)
          : db
              .prepare(
                `SELECT s.*, r.lat AS room_lat, r.lng AS room_lng, r.radius_meters,
                        c.code AS course_code, c.name AS course_name
                 FROM attendance_sessions s
                 JOIN rooms r ON r.id = s.room_id
                 JOIN courses c ON c.id = s.course_id
                 WHERE s.status = 'OPEN'`
              )
              .all()
      ) as Array<Record<string, unknown>>;

      for (const s of openSessions) {
        if (s.status !== 'OPEN') continue;
        const v = verifySixDigitCode(
          d.code,
          String(s.id),
          String(s.secret),
          Number(s.rotation_seconds),
          nowMs
        );
        if (v.valid) {
          sessionRow = s;
          matchedStep = v.matchedStep!;
          break;
        }
      }

      if (!sessionRow) {
        sendError(
          res,
          400,
          'INVALID_OR_EXPIRED_CODE',
          'Code is invalid or expired. Check the 6-digit code displayed on the projector.'
        );
        return;
      }
      replayKey = `qr-replay:${sessionRow.id}:${matchedStep}:${studentId}`;
    }

    if (!sessionRow) {
      sendError(res, 400, 'INVALID_CHECKIN', 'Unable to verify attendance check-in');
      return;
    }

    const sessionId = String(sessionRow.id);
    const courseId = String(sessionRow.course_id);
    const sectionId = String(sessionRow.section_id);

    // 1. Verify student is enrolled in this course-section
    const enrollment = db
      .prepare('SELECT id FROM enrollments WHERE student_id = ? AND course_id = ? AND section_id = ?')
      .get(studentId, courseId, sectionId);
    if (!enrollment) {
      sendError(
        res,
        403,
        'NOT_ENROLLED',
        `You are not enrolled in ${String(sessionRow.course_code)} for this section.`
      );
      return;
    }

    // 2. Check existing attendance record (already checked in?)
    const existingRec = db
      .prepare('SELECT id, status FROM attendance_records WHERE session_id = ? AND student_id = ?')
      .get(sessionId, studentId) as { id: string; status: string } | undefined;
    if (existingRec && existingRec.status !== 'ABSENT') {
      sendError(res, 409, 'ALREADY_CHECKED_IN', 'You have already checked in for this session.');
      return;
    }

    // 3. Replay protection via Redis-equivalent SET NX EX
    const replayTtlMs = Number(sessionRow.rotation_seconds) * 3 * 1000;
    if (!runtimeCache.setNx(replayKey, nowMs, replayTtlMs)) {
      sendError(res, 409, 'TOKEN_REPLAYED', 'This attendance token has already been used.');
      return;
    }

    const flags: string[] = [];
    let holdPending = false;

    // 4. Anti-proxy (a): Geofence verification — store ONLY pass/fail & distance, NEVER raw coordinates!
    let geoPassed: number | null = null;
    let distanceMeters: number | null = null;
    if (Boolean(sessionRow.geofence_required)) {
      const geo = evaluateGeofence(
        Number(sessionRow.room_lat),
        Number(sessionRow.room_lng),
        Number(sessionRow.radius_meters),
        d.lat,
        d.lng
      );
      if (!geo.provided) {
        geoPassed = 0;
        flags.push('GEOFENCE_MISSING_LOCATION');
        holdPending = true;
      } else {
        geoPassed = geo.passed ? 1 : 0;
        distanceMeters = geo.distanceMeters;
        if (!geo.passed) {
          flags.push('GEOFENCE_OUTSIDE');
          holdPending = true;
        }
      }
    } else if (typeof d.lat === 'number' && typeof d.lng === 'number') {
      const geo = evaluateGeofence(
        Number(sessionRow.room_lat),
        Number(sessionRow.room_lng),
        Number(sessionRow.radius_meters),
        d.lat,
        d.lng
      );
      geoPassed = geo.passed ? 1 : 0;
      distanceMeters = geo.distanceMeters;
    }

    // 5. Anti-proxy (b) & (c): Device binding + Shared-device detection
    let deviceId: string | null = null;
    let deviceHash: string | null = null;
    if (d.deviceFingerprint) {
      deviceHash = hashDeviceFingerprint(d.deviceFingerprint, QR_MASTER_KEY);
      const userDevices = db
        .prepare('SELECT id, fingerprint_hash, is_primary FROM devices WHERE user_id = ?')
        .all(studentId) as Array<{ id: string; fingerprint_hash: string; is_primary: number }>;

      const matched = userDevices.find((dv) => dv.fingerprint_hash === deviceHash);
      if (userDevices.length === 0) {
        // First successful check-in registers primary device
        deviceId = createId('dev');
        db.prepare(`
          INSERT INTO devices (id, user_id, fingerprint_hash, label, is_primary, created_at, last_seen_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(deviceId, studentId, deviceHash, d.deviceLabel || 'Primary Mobile Device', nowIso, nowIso);
      } else if (matched) {
        deviceId = matched.id;
        db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(nowIso, matched.id);
      } else {
        // Unregistered secondary device -> hold as PENDING if device binding is enabled
        if (Boolean(sessionRow.device_binding_required)) {
          flags.push('UNREGISTERED_DEVICE');
          holdPending = true;
        }
      }

      // Shared-device check across session
      const sharedOthers = db
        .prepare(
          `SELECT id, flags FROM attendance_records
           WHERE session_id = ? AND device_hash = ? AND student_id != ?`
        )
        .all(sessionId, deviceHash, studentId) as Array<{ id: string; flags: string }>;

      if (sharedOthers.length > 0) {
        flags.push('SHARED_DEVICE');
        holdPending = true;
        for (const other of sharedOthers) {
          const otherFlags = new Set<string>(JSON.parse(other.flags || '[]'));
          otherFlags.add('SHARED_DEVICE');
          db.prepare('UPDATE attendance_records SET flags = ? WHERE id = ?').run(
            JSON.stringify(Array.from(otherFlags)),
            other.id
          );
        }
      }
    }

    // 6. Anti-proxy (d): Timing anomaly detection across distant network prefixes
    const ipPrefix = getIpPrefix(getClientIp(req));
    const recentRecs = db
      .prepare(
        `SELECT student_id, checked_in_at, ip_prefix FROM attendance_records
         WHERE session_id = ? AND checked_in_at IS NOT NULL`
      )
      .all(sessionId) as Array<{ student_id: string; checked_in_at: string; ip_prefix: string | null }>;

    const timingAnomaly = detectTimingAnomaly(
      recentRecs.map((r) => ({
        studentId: r.student_id,
        checkedInAtMs: new Date(r.checked_in_at).getTime(),
        ipPrefix: r.ip_prefix || 'unknown',
      })),
      nowMs,
      ipPrefix
    );
    if (timingAnomaly) {
      flags.push('TIMING_ANOMALY');
    }

    // Determine PRESENT vs LATE vs PENDING
    const startedMs = new Date(String(sessionRow.started_at)).getTime();
    const lateCutoffMs = startedMs + Number(sessionRow.late_after_minutes) * 60_000;
    let finalStatus: AttendanceStatus = holdPending
      ? 'PENDING'
      : nowMs > lateCutoffMs && Number(sessionRow.late_after_minutes) > 0
      ? 'LATE'
      : 'PRESENT';

    const recordId = existingRec?.id || createId('rec');

    const newCounter = withTransaction(db, () => {
      if (existingRec) {
        db.prepare(`
          UPDATE attendance_records
          SET status = ?, method = ?, checked_in_at = ?, device_id = ?, device_hash = ?,
              geo_passed = ?, distance_meters = ?, flags = ?, ip_prefix = ?
          WHERE id = ?
        `).run(
          finalStatus,
          method,
          nowIso,
          deviceId,
          deviceHash,
          geoPassed,
          distanceMeters,
          JSON.stringify(flags),
          ipPrefix,
          recordId
        );
      } else {
        db.prepare(`
          INSERT INTO attendance_records (
            id, session_id, student_id, status, method, checked_in_at,
            device_id, device_hash, geo_passed, distance_meters, flags, ip_prefix
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          recordId,
          sessionId,
          studentId,
          finalStatus,
          method,
          nowIso,
          deviceId,
          deviceHash,
          geoPassed,
          distanceMeters,
          JSON.stringify(flags),
          ipPrefix
        );
      }

      if (finalStatus === 'PRESENT' || finalStatus === 'LATE') {
        db.prepare('UPDATE attendance_sessions SET counter = counter + 1 WHERE id = ?').run(sessionId);
      }

      const row = db.prepare('SELECT counter FROM attendance_sessions WHERE id = ?').get(sessionId) as {
        counter: number;
      };
      return row.counter;
    });

    const eventPayload = {
      recordId,
      sessionId,
      studentId,
      studentName: req.authUser?.name,
      rollNo: req.authUser?.studentProfile?.rollNo,
      status: finalStatus,
      method,
      checkedInAt: nowIso,
      geoPassed: geoPassed === null ? null : Boolean(geoPassed),
      distanceMeters,
      flags,
      counter: newCounter,
    };

    emitAttendanceCheckin(sessionId, eventPayload);
    if (finalStatus === 'PENDING' || flags.length > 0) {
      emitAttendanceFlagged(sessionId, eventPayload);
    }

    res.status(201).json({
      ok: true,
      record: eventPayload,
      courseCode: sessionRow.course_code,
      courseName: sessionRow.course_name,
      message:
        finalStatus === 'PENDING'
          ? 'Check-in recorded as PENDING faculty review due to verification flags.'
          : finalStatus === 'LATE'
          ? 'Checked in successfully (marked Late).'
          : 'Attendance marked Present.',
    });
  }
);

// Manual mark / edit a student's attendance record (post-close edits require reason & write audit log)
attendanceRouter.patch('/attendance/records/:id', requireAuth, (req: AuthedRequest, res) => {
  const parsed = manualAttendanceEditSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid attendance update', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const rec = db
    .prepare(
      `SELECT ar.*, s.faculty_id, s.status AS session_status
       FROM attendance_records ar
       JOIN attendance_sessions s ON s.id = ar.session_id
       WHERE ar.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!rec) {
    sendError(res, 404, 'NOT_FOUND', 'Attendance record not found');
    return;
  }
  if (!can(req.actor, 'attendance:edit', { facultyId: String(rec.faculty_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to edit this attendance record');
    return;
  }
  if (rec.session_status === 'CLOSED' && (!parsed.data.reason || parsed.data.reason.trim().length < 3)) {
    sendError(res, 400, 'REASON_REQUIRED', 'A reason is required when editing attendance after a session is closed.');
    return;
  }

  const d = parsed.data;
  withTransaction(db, () => {
    db.prepare(`
      UPDATE attendance_records
      SET status = ?, edited_by_id = ?, edit_reason = ?, checked_in_at = COALESCE(checked_in_at, ?)
      WHERE id = ?
    `).run(
      d.status,
      req.actor!.id,
      d.reason || 'Faculty manual adjustment',
      d.status === 'PRESENT' || d.status === 'LATE' ? new Date().toISOString() : null,
      String(rec.id)
    );

    const cnt = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE session_id = ? AND status IN ('PRESENT','LATE')`)
        .get(String(rec.session_id)) as { c: number }
    ).c;
    db.prepare('UPDATE attendance_sessions SET counter = ? WHERE id = ?').run(cnt, String(rec.session_id));

    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: 'ATTENDANCE_RECORD_EDITED',
      entity: 'AttendanceRecord',
      entityId: String(rec.id),
      before: { status: rec.status },
      after: { status: d.status, reason: d.reason || 'Faculty manual adjustment' },
      ip: getClientIp(req),
    });
  });

  emitAttendanceCheckin(String(rec.session_id), {
    recordId: rec.id,
    sessionId: rec.session_id,
    studentId: rec.student_id,
    status: d.status,
    manualEdit: true,
  });

  res.json({ ok: true, id: rec.id, status: d.status });
});

// Create or update a manual record for a student directly inside a session
attendanceRouter.post('/attendance/sessions/:sessionId/manual', requireAuth, (req: AuthedRequest, res) => {
  const { studentId, status, reason } = req.body as {
    studentId?: string;
    status?: AttendanceStatus;
    reason?: string;
  };
  if (!studentId || !status || !['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'].includes(status)) {
    sendError(res, 400, 'VALIDATION_ERROR', 'studentId and valid status are required');
    return;
  }

  const db = getDb();
  const sess = db
    .prepare('SELECT id, faculty_id, status AS session_status FROM attendance_sessions WHERE id = ?')
    .get(req.params.sessionId) as { id: string; faculty_id: string; session_status: string } | undefined;
  if (!sess) {
    sendError(res, 404, 'NOT_FOUND', 'Session not found');
    return;
  }
  if (!can(req.actor, 'attendance:edit', { facultyId: sess.faculty_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }

  const now = new Date().toISOString();
  const recordId = createId('rec');
  withTransaction(db, () => {
    const existing = db
      .prepare('SELECT id, status FROM attendance_records WHERE session_id = ? AND student_id = ?')
      .get(sess.id, studentId) as { id: string; status: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE attendance_records SET status = ?, method = 'MANUAL', edited_by_id = ?, edit_reason = ?, checked_in_at = ?
        WHERE id = ?
      `).run(status, req.actor!.id, reason || 'Manual faculty mark', status === 'PRESENT' || status === 'LATE' ? now : null, existing.id);
    } else {
      db.prepare(`
        INSERT INTO attendance_records (id, session_id, student_id, status, method, checked_in_at, flags, edited_by_id, edit_reason)
        VALUES (?, ?, ?, ?, 'MANUAL', ?, '[]', ?, ?)
      `).run(
        recordId,
        sess.id,
        studentId,
        status,
        status === 'PRESENT' || status === 'LATE' ? now : null,
        req.actor!.id,
        reason || 'Manual faculty mark'
      );
    }

    const cnt = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE session_id = ? AND status IN ('PRESENT','LATE')`)
        .get(sess.id) as { c: number }
    ).c;
    db.prepare('UPDATE attendance_sessions SET counter = ? WHERE id = ?').run(cnt, sess.id);

    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: 'ATTENDANCE_MANUAL_MARK',
      entity: 'AttendanceSession',
      entityId: sess.id,
      after: { studentId, status, reason },
      ip: getClientIp(req),
    });
  });

  emitAttendanceCheckin(sess.id, { sessionId: sess.id, studentId, status, manualEdit: true });
  res.json({ ok: true });
});

// Mark all enrolled students PRESENT (then adjust individually)
attendanceRouter.post('/attendance/sessions/:sessionId/mark-all', requireAuth, (req: AuthedRequest, res) => {
  const parsed = bulkAttendanceSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid bulk status');
    return;
  }

  const db = getDb();
  const sess = db
    .prepare('SELECT id, faculty_id, course_id, section_id FROM attendance_sessions WHERE id = ?')
    .get(req.params.sessionId) as
    | { id: string; faculty_id: string; course_id: string; section_id: string }
    | undefined;
  if (!sess) {
    sendError(res, 404, 'NOT_FOUND', 'Session not found');
    return;
  }
  if (!can(req.actor, 'attendance:edit', { facultyId: sess.faculty_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized');
    return;
  }

  const now = new Date().toISOString();
  const enrolled = db
    .prepare('SELECT student_id FROM enrollments WHERE course_id = ? AND section_id = ?')
    .all(sess.course_id, sess.section_id) as Array<{ student_id: string }>;

  withTransaction(db, () => {
    for (const e of enrolled) {
      db.prepare(`
        INSERT INTO attendance_records (id, session_id, student_id, status, method, checked_in_at, flags, edited_by_id, edit_reason)
        VALUES (?, ?, ?, ?, 'MANUAL', ?, '[]', ?, ?)
        ON CONFLICT(session_id, student_id) DO UPDATE SET
          status = excluded.status,
          edited_by_id = excluded.edited_by_id,
          edit_reason = excluded.edit_reason
      `).run(
        createId('rec'),
        sess.id,
        e.student_id,
        parsed.data.status,
        parsed.data.status === 'PRESENT' ? now : null,
        req.actor!.id,
        parsed.data.reason || 'Bulk mark all'
      );
    }
    const cnt = parsed.data.status === 'PRESENT' ? enrolled.length : 0;
    db.prepare('UPDATE attendance_sessions SET counter = ? WHERE id = ?').run(cnt, sess.id);
    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: 'ATTENDANCE_BULK_MARK',
      entity: 'AttendanceSession',
      entityId: sess.id,
      after: { status: parsed.data.status, count: enrolled.length },
      ip: getClientIp(req),
    });
  });

  emitAttendanceCheckin(sess.id, { sessionId: sess.id, bulkUpdated: true });
  res.json({ ok: true, count: enrolled.length });
});

// Approve or reject a PENDING / flagged attendance record
attendanceRouter.post('/attendance/records/:id/approve-pending', requireAuth, (req: AuthedRequest, res) => {
  const decision = (req.body?.decision as 'APPROVE' | 'REJECT' | undefined) || 'APPROVE';
  const db = getDb();
  const rec = db
    .prepare(
      `SELECT ar.*, s.faculty_id
       FROM attendance_records ar JOIN attendance_sessions s ON s.id = ar.session_id
       WHERE ar.id = ?`
    )
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!rec) {
    sendError(res, 404, 'NOT_FOUND', 'Attendance record not found');
    return;
  }
  if (!can(req.actor, 'attendance:edit', { facultyId: String(rec.faculty_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to review flagged check-in');
    return;
  }

  const nextStatus: AttendanceStatus = decision === 'APPROVE' ? 'PRESENT' : 'ABSENT';
  withTransaction(db, () => {
    db.prepare(`
      UPDATE attendance_records
      SET status = ?, edited_by_id = ?, edit_reason = ?, flags = '[]'
      WHERE id = ?
    `).run(
      nextStatus,
      req.actor!.id,
      decision === 'APPROVE' ? 'Flagged check-in approved by faculty' : 'Flagged check-in rejected by faculty',
      String(rec.id)
    );

    const cnt = (
      db
        .prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE session_id = ? AND status IN ('PRESENT','LATE')`)
        .get(String(rec.session_id)) as { c: number }
    ).c;
    db.prepare('UPDATE attendance_sessions SET counter = ? WHERE id = ?').run(cnt, String(rec.session_id));

    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: decision === 'APPROVE' ? 'ATTENDANCE_PENDING_APPROVED' : 'ATTENDANCE_PENDING_REJECTED',
      entity: 'AttendanceRecord',
      entityId: String(rec.id),
      before: { status: rec.status, flags: rec.flags },
      after: { status: nextStatus },
      ip: getClientIp(req),
    });
  });

  emitAttendanceCheckin(String(rec.session_id), {
    recordId: rec.id,
    sessionId: rec.session_id,
    studentId: rec.student_id,
    status: nextStatus,
    reviewed: true,
  });

  res.json({ ok: true, status: nextStatus });
});

// Student own attendance summary, per-course breakdown, heatmap, and projection
function computeStudentAttendance(studentId: string) {
  const db = getDb();
  const settings = getSettings();

  const courses = db
    .prepare(
      `SELECT c.id, c.code, c.name, c.credits, c.color_index
       FROM enrollments e
       JOIN courses c ON c.id = e.course_id
       WHERE e.student_id = ?
       ORDER BY c.code ASC`
    )
    .all(studentId) as Array<{ id: string; code: string; name: string; credits: number; color_index: number }>;

  const allRecords = db
    .prepare(
      `SELECT ar.id, ar.session_id, ar.status, ar.method, ar.checked_in_at, ar.geo_passed,
              ar.distance_meters, ar.flags, s.date, s.course_id, c.code AS course_code, c.name AS course_name,
              r.name AS room_name
       FROM attendance_records ar
       JOIN attendance_sessions s ON s.id = ar.session_id
       JOIN courses c ON c.id = s.course_id
       JOIN rooms r ON r.id = s.room_id
       WHERE ar.student_id = ?
       ORDER BY s.date DESC, s.started_at DESC`
    )
    .all(studentId) as Array<Record<string, unknown>>;

  const courseBreakdown = courses.map((c) => {
    const cRecs = allRecords.filter((r) => r.course_id === c.id);
    const metrics = calculateAttendanceMetrics(
      cRecs.map((r) => r.status as AttendanceStatus),
      settings.threshold,
      settings.excusedCountsAsPresent
    );
    return {
      courseId: c.id,
      courseCode: c.code,
      courseName: c.name,
      credits: c.credits,
      colorIndex: c.color_index,
      ...metrics,
    };
  });

  const overall = calculateAttendanceMetrics(
    allRecords.map((r) => r.status as AttendanceStatus),
    settings.threshold,
    settings.excusedCountsAsPresent
  );

  // Calendar heatmap grouped by YYYY-MM-DD
  const heatmapMap = new Map<string, { date: string; present: number; absent: number; excused: number; total: number }>();
  for (const r of allRecords) {
    const date = String(r.date);
    const entry = heatmapMap.get(date) || { date, present: 0, absent: 0, excused: 0, total: 0 };
    entry.total++;
    if (r.status === 'PRESENT' || r.status === 'LATE') entry.present++;
    else if (r.status === 'EXCUSED') entry.excused++;
    else entry.absent++;
    heatmapMap.set(date, entry);
  }

  return {
    threshold: settings.threshold,
    excusedCountsAsPresent: settings.excusedCountsAsPresent,
    overall,
    courses: courseBreakdown,
    heatmap: Array.from(heatmapMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    records: allRecords.map((r) => ({
      ...r,
      flags: JSON.parse(String(r.flags || '[]')),
    })),
  };
}

attendanceRouter.get('/attendance/me', requireAuth, authorize('attendance:read-own'), (req: AuthedRequest, res) => {
  res.json(computeStudentAttendance(req.actor!.id));
});

attendanceRouter.get(
  '/attendance/me/projection',
  requireAuth,
  authorize('attendance:read-own'),
  (req: AuthedRequest, res) => {
    const data = computeStudentAttendance(req.actor!.id);
    res.json({
      threshold: data.threshold,
      overall: data.overall,
      projections: data.courses.map((c) => ({
        courseId: c.courseId,
        courseCode: c.courseCode,
        courseName: c.courseName,
        percentage: c.percentage,
        canMiss: c.canMiss,
        mustAttend: c.mustAttend,
        health: c.health,
      })),
    });
  }
);

// IDOR-protected student attendance lookup (student can ONLY view own ID; faculty/admin can view enrolled)
attendanceRouter.get('/attendance/student/:studentId', requireAuth, (req: AuthedRequest, res) => {
  const targetId = String(req.params.studentId);
  if (!can(req.actor, 'attendance:read-student', { studentId: targetId })) {
    sendError(res, 403, 'FORBIDDEN', 'You are not permitted to view another student’s attendance records.');
    return;
  }
  res.json(computeStudentAttendance(targetId));
});

// Course attendance sheet report + date range filter
function buildCourseReport(courseId: string, sectionId?: string, fromDate?: string, toDate?: string) {
  const db = getDb();
  const settings = getSettings();
  const course = db.prepare('SELECT id, code, name FROM courses WHERE id = ?').get(courseId) as
    | { id: string; code: string; name: string }
    | undefined;
  if (!course) return null;

  const sessionWhere = ['course_id = ?'];
  const sParams: Array<string> = [courseId];
  if (sectionId) {
    sessionWhere.push('section_id = ?');
    sParams.push(sectionId);
  }
  if (fromDate) {
    sessionWhere.push('date >= ?');
    sParams.push(fromDate);
  }
  if (toDate) {
    sessionWhere.push('date <= ?');
    sParams.push(toDate);
  }

  const sessions = db
    .prepare(
      `SELECT id, date, status, section_id FROM attendance_sessions
       WHERE ${sessionWhere.join(' AND ')}
       ORDER BY date ASC, started_at ASC`
    )
    .all(...sParams) as Array<{ id: string; date: string; status: string; section_id: string }>;

  const stuWhere = ['e.course_id = ?'];
  const stuParams: Array<string> = [courseId];
  if (sectionId) {
    stuWhere.push('e.section_id = ?');
    stuParams.push(sectionId);
  }

  const students = db
    .prepare(
      `SELECT u.id AS student_id, u.name AS student_name, u.email, sp.roll_no, s.name AS section_name, e.section_id
       FROM enrollments e
       JOIN users u ON u.id = e.student_id
       JOIN student_profiles sp ON sp.user_id = u.id
       JOIN sections s ON s.id = e.section_id
       WHERE ${stuWhere.join(' AND ')}
       ORDER BY s.name ASC, sp.roll_no ASC`
    )
    .all(...stuParams) as Array<{
    student_id: string;
    student_name: string;
    email: string;
    roll_no: string;
    section_name: string;
    section_id: string;
  }>;

  const sessionIds = sessions.map((s) => s.id);
  const recordLookup = new Map<string, string>();
  if (sessionIds.length > 0) {
    const placeholders = sessionIds.map(() => '?').join(',');
    const recs = db
      .prepare(`SELECT session_id, student_id, status FROM attendance_records WHERE session_id IN (${placeholders})`)
      .all(...sessionIds) as Array<{ session_id: string; student_id: string; status: string }>;
    for (const r of recs) {
      recordLookup.set(`${r.session_id}:${r.student_id}`, r.status);
    }
  }

  const rows = students.map((st) => {
    const secSessions = sessions.filter((s) => s.section_id === st.section_id);
    const statuses: AttendanceStatus[] = [];
    const bySession: Record<string, string> = {};
    for (const s of secSessions) {
      const val = (recordLookup.get(`${s.id}:${st.student_id}`) || 'ABSENT') as AttendanceStatus;
      statuses.push(val);
      bySession[s.id] = val;
    }
    const metrics = calculateAttendanceMetrics(statuses, settings.threshold, settings.excusedCountsAsPresent);
    return {
      studentId: st.student_id,
      rollNo: st.roll_no,
      studentName: st.student_name,
      sectionName: st.section_name,
      attended: metrics.attendedEffective,
      total: metrics.denominatorEffective,
      percentage: metrics.percentage,
      canMiss: metrics.canMiss,
      mustAttend: metrics.mustAttend,
      health: metrics.health,
      bySession,
    };
  });

  return { course, threshold: settings.threshold, sessions, rows };
}

attendanceRouter.get('/attendance/courses/:id/report', requireAuth, (req: AuthedRequest, res) => {
  const courseId = String(req.params.id);
  if (!can(req.actor, 'attendance:read-report', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to access this course report');
    return;
  }

  const report = buildCourseReport(
    courseId,
    req.query.sectionId ? String(req.query.sectionId) : undefined,
    req.query.from ? String(req.query.from) : undefined,
    req.query.to ? String(req.query.to) : undefined
  );
  if (!report) {
    sendError(res, 404, 'NOT_FOUND', 'Course not found');
    return;
  }
  res.json(report);
});

// Defaulters list across assigned courses (faculty) or all courses (admin)
attendanceRouter.get('/attendance/defaulters', requireAuth, authorize('attendance:read-report'), (req: AuthedRequest, res) => {
  const db = getDb();
  const settings = getSettings();
  const threshold = Number(req.query.threshold || settings.threshold);
  const courseFilter = req.query.courseId ? String(req.query.courseId) : '';

  const courseRows =
    req.actor!.role === 'ADMIN'
      ? (db.prepare('SELECT id, code, name FROM courses ORDER BY code').all() as Array<{ id: string; code: string; name: string }>)
      : (db
          .prepare(
            `SELECT DISTINCT c.id, c.code, c.name
             FROM course_assignments ca JOIN courses c ON c.id = ca.course_id
             WHERE ca.faculty_id = ? ORDER BY c.code`
          )
          .all(req.actor!.id) as Array<{ id: string; code: string; name: string }>);

  const defaulters: Array<Record<string, unknown>> = [];
  for (const c of courseRows) {
    if (courseFilter && c.id !== courseFilter) continue;
    const report = buildCourseReport(c.id);
    if (!report) continue;
    for (const r of report.rows) {
      if (r.total > 0 && r.percentage < threshold) {
        defaulters.push({
          courseId: c.id,
          courseCode: c.code,
          courseName: c.name,
          ...r,
        });
      }
    }
  }

  defaulters.sort((a, b) => Number(a.percentage) - Number(b.percentage));
  res.json({ threshold, defaulters });
});

// Export CSV
attendanceRouter.get('/attendance/export.csv', requireAuth, authorize('attendance:read-report'), (req: AuthedRequest, res) => {
  const courseId = String(req.query.courseId || 'crs-cs301');
  if (!can(req.actor, 'attendance:read-report', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to export this course report');
    return;
  }
  const report = buildCourseReport(courseId, req.query.sectionId ? String(req.query.sectionId) : undefined);
  if (!report) {
    sendError(res, 404, 'NOT_FOUND', 'Course not found');
    return;
  }

  const db = getDb();
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'ATTENDANCE_EXPORTED_CSV',
    entity: 'Course',
    entityId: courseId,
    ip: getClientIp(req),
  });

  const lines = [
    'Roll No,Student Name,Section,Attended,Total,Percentage,Status',
    ...report.rows.map(
      (r) => `"${r.rollNo}","${r.studentName}","${r.sectionName}",${r.attended},${r.total},${r.percentage},${r.health}`
    ),
  ];

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${report.course.code}-attendance.csv"`);
  res.send(lines.join('\n'));
});

// Export PDF
attendanceRouter.get('/attendance/export.pdf', requireAuth, authorize('attendance:read-report'), async (req: AuthedRequest, res) => {
  const courseId = String(req.query.courseId || 'crs-cs301');
  if (!can(req.actor, 'attendance:read-report', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to export this course report');
    return;
  }
  const report = buildCourseReport(courseId, req.query.sectionId ? String(req.query.sectionId) : undefined);
  if (!report) {
    sendError(res, 404, 'NOT_FOUND', 'Course not found');
    return;
  }

  const settings = getSettings();
  const db = getDb();
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'ATTENDANCE_EXPORTED_PDF',
    entity: 'Course',
    entityId: courseId,
    ip: getClientIp(req),
  });

  const pdfBuffer = await generateAttendanceReportPdf({
    institutionName: settings.name,
    courseCode: report.course.code,
    courseName: report.course.name,
    sectionName: req.query.sectionId ? String(req.query.sectionId) : 'All Sections',
    threshold: settings.threshold,
    generatedAt: new Date().toLocaleDateString('en-IN'),
    rows: report.rows.map((r) => ({
      rollNo: r.rollNo,
      studentName: r.studentName,
      attended: r.attended,
      total: r.total,
      percentage: r.percentage,
      status: r.health,
    })),
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${report.course.code}-attendance.pdf"`);
  res.send(pdfBuffer);
});

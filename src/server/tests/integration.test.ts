import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createExpressApp } from '../app.ts';
import { getDb, resetDbForTests } from '../db/index.ts';
import { seedDatabaseIfEmpty } from '../db/seed.ts';
import { buildQrPayload } from '../services/qr.ts';

let server: http.Server;
let baseUrl = '';

async function reqJson<T = Record<string, unknown>>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'CampusConnect',
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function login(email: string, password: string): Promise<{ token: string; userId: string }> {
  const res = await reqJson<{ accessToken: string; user: { id: string } }>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  return { token: res.data.accessToken, userId: res.data.user.id };
}

before(async () => {
  const db = resetDbForTests(':memory:');
  seedDatabaseIfEmpty(db);
  const app = createExpressApp({ skipSeed: true, disableRateLimit: true });
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('CampusConnect API Integration Flows', () => {
  it('enforces rotating QR check-in, replay protection, geofence pending review, and audited post-close edit', async () => {
    const faculty = await login('ananya.sharma@campus.edu', 'Faculty@123');
    const student = await login('aarav.patel@campus.edu', 'Student@123');

    // 1. Start QR session with geofence OFF first
    const start = await reqJson<{ sessionId: string; qr: { token: string; sixDigitCode: string } }>(
      '/api/attendance/sessions',
      {
        method: 'POST',
        token: faculty.token,
        body: {
          courseId: 'crs-cs301',
          sectionId: 'sec-cs-a',
          roomId: 'room-lh101',
          date: '2026-09-14',
          mode: 'QR_MANUAL',
          geofenceRequired: false,
          deviceBindingRequired: false,
          rotationSeconds: 20,
          lateAfterMinutes: 15,
          durationMinutes: 50,
        },
      }
    );
    assert.equal(start.status, 201);
    const { sessionId, qr } = start.data;

    // 2. Tampered QR rejected (400)
    const tampered = await reqJson('/api/attendance/check-in', {
      method: 'POST',
      token: student.token,
      body: { token: `${qr.token.slice(0, -3)}xxx` },
    });
    assert.equal(tampered.status, 400);

    // 3. Valid QR succeeds -> PRESENT
    const okCheckin = await reqJson<{ record: { recordId: string; status: string } }>('/api/attendance/check-in', {
      method: 'POST',
      token: student.token,
      body: { token: qr.token, deviceFingerprint: 'aarav-test-device-1' },
    });
    assert.equal(okCheckin.status, 201);
    assert.equal(okCheckin.data.record.status, 'PRESENT');

    // 4. Replaying same token returns 409 ALREADY_CHECKED_IN
    const replay = await reqJson('/api/attendance/check-in', {
      method: 'POST',
      token: student.token,
      body: { token: qr.token, deviceFingerprint: 'aarav-test-device-1' },
    });
    assert.equal(replay.status, 409);

    // 5. Close session and verify post-close manual edit requires reason & writes AuditLog
    const closed = await reqJson(`/api/attendance/sessions/${sessionId}/close`, {
      method: 'POST',
      token: faculty.token,
    });
    assert.equal(closed.status, 200);

    const noReason = await reqJson(`/api/attendance/records/${okCheckin.data.record.recordId}`, {
      method: 'PATCH',
      token: faculty.token,
      body: { status: 'EXCUSED' },
    });
    assert.equal(noReason.status, 400);

    const withReason = await reqJson(`/api/attendance/records/${okCheckin.data.record.recordId}`, {
      method: 'PATCH',
      token: faculty.token,
      body: { status: 'EXCUSED', reason: 'Verified medical slip' },
    });
    assert.equal(withReason.status, 200);

    const db = getDb();
    const audit = db
      .prepare(`SELECT action FROM audit_logs WHERE entity_id = ? AND action = 'ATTENDANCE_RECORD_EDITED'`)
      .get(okCheckin.data.record.recordId);
    assert.ok(audit, 'AuditLog entry should exist for post-close edit');

    // 6. Start geofence-enforced session -> out-of-range check-in held as PENDING -> faculty approves -> PRESENT
    const geoSess = await reqJson<{ sessionId: string; qr: { token: string } }>('/api/attendance/sessions', {
      method: 'POST',
      token: faculty.token,
      body: {
        courseId: 'crs-cs301',
        sectionId: 'sec-cs-a',
        roomId: 'room-lh101',
        date: '2026-09-15',
        mode: 'QR_MANUAL',
        geofenceRequired: true,
        deviceBindingRequired: false,
        rotationSeconds: 20,
      },
    });
    assert.equal(geoSess.status, 201);

    // Check expired QR token from 2 steps ago
    const secretRow = db
      .prepare('SELECT secret FROM attendance_sessions WHERE id = ?')
      .get(geoSess.data.sessionId) as { secret: string };
    const oldQr = buildQrPayload(geoSess.data.sessionId, secretRow.secret, 20, Date.now() - 90_000);
    const expiredRes = await reqJson('/api/attendance/check-in', {
      method: 'POST',
      token: student.token,
      body: { token: oldQr.token },
    });
    assert.equal(expiredRes.status, 400);

    // Far-away coordinates -> PENDING
    const farCheckin = await reqJson<{ record: { recordId: string; status: string; flags: string[] } }>(
      '/api/attendance/check-in',
      {
        method: 'POST',
        token: student.token,
        body: { token: geoSess.data.qr.token, lat: 13.05, lng: 77.65 },
      }
    );
    assert.equal(farCheckin.status, 201);
    assert.equal(farCheckin.data.record.status, 'PENDING');
    assert.ok(farCheckin.data.record.flags.includes('GEOFENCE_OUTSIDE'));

    // Faculty approves pending -> PRESENT
    const approved = await reqJson(`/api/attendance/records/${farCheckin.data.record.recordId}/approve-pending`, {
      method: 'POST',
      token: faculty.token,
      body: { decision: 'APPROVE' },
    });
    assert.equal(approved.status, 200);
  });

  it('auto-converts ABSENT attendance records to EXCUSED upon leave approval', async () => {
    const faculty = await login('ananya.sharma@campus.edu', 'Faculty@123');
    const student = await login('aarav.patel@campus.edu', 'Student@123');

    // Create & close a session on 2026-09-16 so Aarav is marked ABSENT
    const s = await reqJson<{ sessionId: string }>('/api/attendance/sessions', {
      method: 'POST',
      token: faculty.token,
      body: {
        courseId: 'crs-cs301',
        sectionId: 'sec-cs-a',
        roomId: 'room-lh101',
        date: '2026-09-16',
        mode: 'QR_MANUAL',
      },
    });
    await reqJson(`/api/attendance/sessions/${s.data.sessionId}/close`, { method: 'POST', token: faculty.token });

    // Student applies for leave covering 2026-09-16
    const lv = await reqJson<{ id: string }>('/api/leave', {
      method: 'POST',
      token: student.token,
      body: { fromDate: '2026-09-16', toDate: '2026-09-16', reason: 'Fever and clinical rest advised' },
    });
    assert.equal(lv.status, 201);

    // Faculty approves leave
    const rev = await reqJson<{ excusedSessionsCount: number }>(`/api/leave/${lv.data.id}`, {
      method: 'PATCH',
      token: faculty.token,
      body: { status: 'APPROVED', reviewComment: 'Approved' },
    });
    assert.equal(rev.status, 200);
    assert.ok(rev.data.excusedSessionsCount >= 1);

    const db = getDb();
    const rec = db
      .prepare('SELECT status FROM attendance_records WHERE session_id = ? AND student_id = ?')
      .get(s.data.sessionId, student.userId) as { status: string };
    assert.equal(rec.status, 'EXCUSED');
  });

  it('enforces atomic event capacity, waitlist FIFO promotion, ticket check-in, and verified certificates', async () => {
    const admin = await login('admin@campus.edu', 'Admin@123');
    const student1 = await login('aarav.patel@campus.edu', 'Student@123');
    const organizer = await login('priya.nair@campus.edu', 'Organizer@123');

    // Create a 1-seat event as admin (immediately LIVE)
    const ev = await reqJson<{ id: string }>('/api/events', {
      method: 'POST',
      token: admin.token,
      body: {
        title: 'Quantum Computing Micro-Lab',
        description: 'Hands-on 1-seat atomic registration verification lab.',
        category: 'WORKSHOP',
        venueText: 'Lab 9',
        startsAt: '2026-11-10T10:00:00.000Z',
        endsAt: '2026-11-10T12:00:00.000Z',
        capacity: 1,
      },
    });
    assert.equal(ev.status, 201);
    const eventId = ev.data.id;

    // Student 1 gets REGISTERED
    const r1 = await reqJson<{ status: string; ticketCode: string }>(`/api/events/${eventId}/register`, {
      method: 'POST',
      token: student1.token,
      body: {},
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.status, 'REGISTERED');

    // Organizer (student 2) overflows capacity -> WAITLISTED (#1)
    const r2 = await reqJson<{ status: string; ticketCode: string; waitlistPosition: number }>(
      `/api/events/${eventId}/register`,
      {
        method: 'POST',
        token: organizer.token,
        body: {},
      }
    );
    assert.equal(r2.status, 201);
    assert.equal(r2.data.status, 'WAITLISTED');
    assert.equal(r2.data.waitlistPosition, 1);

    // Student 1 cancels -> Organizer automatically promoted to REGISTERED
    const cancel = await reqJson<{ promotedUserId: string }>(`/api/events/${eventId}/register`, {
      method: 'DELETE',
      token: student1.token,
    });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.data.promotedUserId, organizer.userId);

    // Ticket check-in: VALID once, ALREADY_USED on repeat, INVALID on forged code
    const chk1 = await reqJson<{ result: string }>(`/api/events/${eventId}/check-in`, {
      method: 'POST',
      token: admin.token,
      body: { ticketCode: r2.data.ticketCode },
    });
    assert.equal(chk1.status, 200);
    assert.equal(chk1.data.result, 'VALID');

    const chk2 = await reqJson<{ result: string }>(`/api/events/${eventId}/check-in`, {
      method: 'POST',
      token: admin.token,
      body: { ticketCode: r2.data.ticketCode },
    });
    assert.equal(chk2.status, 409);
    assert.equal(chk2.data.result, 'ALREADY_USED');

    const chkBad = await reqJson<{ result: string }>(`/api/events/${eventId}/check-in`, {
      method: 'POST',
      token: admin.token,
      body: { ticketCode: 'TKT-FORGED-999' },
    });
    assert.equal(chkBad.status, 400);
    assert.equal(chkBad.data.result, 'INVALID');

    // Complete event and issue certificates -> only checked-in organizer gets certificate -> verify publicly
    await reqJson(`/api/events/${eventId}/complete`, { method: 'POST', token: admin.token });
    const certs = await reqJson<{ issuedCount: number; certificates: Array<{ certificateNo: string }> }>(
      `/api/events/${eventId}/certificates`,
      { method: 'POST', token: admin.token }
    );
    assert.equal(certs.status, 201);
    assert.equal(certs.data.issuedCount, 1);

    const certNo = certs.data.certificates[0].certificateNo;
    const verified = await reqJson<{ verified: boolean }>(`/api/certificates/verify/${certNo}`);
    assert.equal(verified.status, 200);
    assert.equal(verified.data.verified, true);
  });

  it('blocks horizontal IDOR across attendance, event tickets, and unapproved notes', async () => {
    const studentA = await login('aarav.patel@campus.edu', 'Student@123');
    const studentB = await login('priya.nair@campus.edu', 'Organizer@123');

    // 1. Student A cannot read Student B's attendance
    const idorAtt = await reqJson(`/api/attendance/student/${studentB.userId}`, { token: studentA.token });
    assert.equal(idorAtt.status, 403);

    // 2. Student A cannot read Student B's ticket
    const db = getDb();
    const bTicket = db
      .prepare('SELECT id FROM event_registrations WHERE user_id = ? LIMIT 1')
      .get(studentB.userId) as { id: string } | undefined;
    if (bTicket) {
      const idorTicket = await reqJson(`/api/tickets/${bTicket.id}`, { token: studentA.token });
      assert.equal(idorTicket.status, 403);
    }

    // 3. Student B uploads a PENDING note -> Student A receives 403 trying to read it
    const createdNote = await reqJson<{ id: string; status: string }>('/api/courses/crs-cs301/notes', {
      method: 'POST',
      token: studentB.token,
      body: {
        title: 'Priya Draft Study Link',
        description: 'Unapproved peer note',
        externalUrl: 'https://example.org/cs301-draft',
      },
    });
    assert.equal(createdNote.status, 201);
    assert.equal(createdNote.data.status, 'PENDING');

    const idorNote = await reqJson(`/api/notes/${createdNote.data.id}`, { token: studentA.token });
    assert.equal(idorNote.status, 403);
  });

  it('rejects conflicting timetable slots with 409 and notifies enrolled students on class cancellation', async () => {
    const admin = await login('admin@campus.edu', 'Admin@123');
    const faculty = await login('ananya.sharma@campus.edu', 'Faculty@123');
    const student = await login('aarav.patel@campus.edu', 'Student@123');

    const db = getDb();
    const existingSlot = db
      .prepare('SELECT id, course_id, section_id, faculty_id, room_id, weekday, start_minutes, end_minutes, term_id FROM timetable_slots LIMIT 1')
      .get() as {
      id: string;
      course_id: string;
      section_id: string;
      faculty_id: string;
      room_id: string;
      weekday: number;
      start_minutes: number;
      end_minutes: number;
      term_id: string;
    };

    const conflict = await reqJson<{ error: { code: string; message: string } }>('/api/timetable/slots', {
      method: 'POST',
      token: admin.token,
      body: {
        courseId: existingSlot.course_id,
        sectionId: existingSlot.section_id,
        facultyId: existingSlot.faculty_id,
        roomId: existingSlot.room_id,
        weekday: existingSlot.weekday,
        startMinutes: existingSlot.start_minutes,
        endMinutes: existingSlot.end_minutes,
        termId: existingSlot.term_id,
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.error.code, 'TIMETABLE_CONFLICT');

    // Cancel class exception by faculty -> notifies student
    const facSlot = db
      .prepare('SELECT id FROM timetable_slots WHERE faculty_id = ? LIMIT 1')
      .get(faculty.userId) as { id: string };
    const exc = await reqJson<{ notifiedCount: number }>('/api/timetable/exceptions', {
      method: 'POST',
      token: faculty.token,
      body: {
        slotId: facSlot.id,
        date: '2026-09-21',
        type: 'CANCEL',
        reason: 'Faculty attending IEEE symposium',
      },
    });
    assert.equal(exc.status, 201);
    assert.ok(exc.data.notifiedCount >= 1);

    const notifs = await reqJson<{ notifications: Array<{ title: string }> }>('/api/notifications', {
      token: student.token,
    });
    assert.equal(notifs.status, 200);
    assert.ok(notifs.data.notifications.some((n) => n.title.includes('Cancelled')));
  });
});

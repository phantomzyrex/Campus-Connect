import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { can, type PolicyActor } from '../policy/index.ts';
import { calculateAttendanceMetrics, detectTimingAnomaly } from '../services/attendance-math.ts';
import { validateCsvImport } from '../services/csv-validator.ts';
import {
  buildQrPayload,
  evaluateGeofence,
  generateEventTicketCode,
  generateSessionSecret,
  verifyEventTicketSignature,
  verifyQrToken,
  verifySixDigitCode,
} from '../services/qr.ts';
import {
  detectTimetableConflicts,
  findFreeSlots,
  generateTimetableIcs,
} from '../services/timetable-logic.ts';

describe('Rotating QR & Geofence Services', () => {
  it('validates current step and previous grace step, rejects expired and tampered tokens', () => {
    const secret = generateSessionSecret();
    const sessionId = 'att-test-1';
    const rotation = 20;
    const t0 = 1_750_000_000_000;

    const p0 = buildQrPayload(sessionId, secret, rotation, t0);
    // Current step -> valid
    const vCurrent = verifyQrToken(p0.token, sessionId, secret, rotation, t0 + 5_000);
    assert.equal(vCurrent.valid, true);

    // Next step (1 step later, within grace) -> valid
    const vGrace = verifyQrToken(p0.token, sessionId, secret, rotation, t0 + rotation * 1000 + 2_000);
    assert.equal(vGrace.valid, true);

    // 2+ steps later -> EXPIRED
    const vExpired = verifyQrToken(p0.token, sessionId, secret, rotation, t0 + rotation * 2 * 1000 + 5_000);
    assert.equal(vExpired.valid, false);
    assert.equal(vExpired.reason, 'EXPIRED');

    // Tampered signature -> INVALID_SIGNATURE
    const tampered = `${p0.token.slice(0, -2)}zz`;
    const vTampered = verifyQrToken(tampered, sessionId, secret, rotation, t0 + 1_000);
    assert.equal(vTampered.valid, false);
    assert.equal(vTampered.reason, 'INVALID_SIGNATURE');

    // 6-digit fallback code verifies on current & grace step
    assert.equal(verifySixDigitCode(p0.sixDigitCode, sessionId, secret, rotation, t0 + 1_000).valid, true);
    assert.equal(verifySixDigitCode('000000', sessionId, secret, rotation, t0 + 1_000).valid, false);
  });

  it('computes Haversine geofence distance accurately without storing coordinates', () => {
    const inside = evaluateGeofence(12.9716, 77.5946, 120, 12.9719, 77.5947);
    assert.equal(inside.provided, true);
    assert.equal(inside.passed, true);
    assert.ok((inside.distanceMeters ?? 999) < 60);

    const outside = evaluateGeofence(12.9716, 77.5946, 100, 12.9816, 77.5946);
    assert.equal(outside.passed, false);
    assert.ok((outside.distanceMeters ?? 0) > 1000);
  });

  it('signs and verifies HMAC event tickets', () => {
    const code = generateEventTicketCode('evt-1', 'usr-1', 'master-key-test');
    assert.equal(verifyEventTicketSignature(code, 'evt-1', 'usr-1', 'master-key-test'), true);
    assert.equal(verifyEventTicketSignature(code, 'evt-2', 'usr-1', 'master-key-test'), false);
    assert.equal(verifyEventTicketSignature('TKT-FAKE-CODE', 'evt-1', 'usr-1', 'master-key-test'), false);
  });
});

describe('Attendance Math & Anomaly Detection', () => {
  it('computes shortage, mustAttend, canMiss, and excused policy toggles', () => {
    // 6 present, 4 absent -> 60% (SHORTAGE for 75% threshold)
    const m = calculateAttendanceMetrics(
      ['PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'PRESENT', 'ABSENT', 'ABSENT', 'ABSENT', 'ABSENT'],
      75,
      true
    );
    assert.equal(m.percentage, 60);
    assert.equal(m.health, 'SHORTAGE');
    assert.equal(m.mustAttend, 6); // (6+6)/(10+6) = 12/16 = 75%
    assert.equal(m.canMiss, 0);

    // Excused counts as present vs excluded from denominator
    const withExcused = calculateAttendanceMetrics(['PRESENT', 'EXCUSED', 'ABSENT', 'ABSENT'], 75, true);
    assert.equal(withExcused.percentage, 50);
    const excludeExcused = calculateAttendanceMetrics(['PRESENT', 'EXCUSED', 'ABSENT', 'ABSENT'], 75, false);
    assert.equal(excludeExcused.percentage, 33.3);
  });

  it('detects burst timing anomalies from multiple network prefixes', () => {
    const now = Date.now();
    const normal = detectTimingAnomaly(
      [
        { studentId: 's1', checkedInAtMs: now - 500, ipPrefix: '10.0.1' },
        { studentId: 's2', checkedInAtMs: now - 400, ipPrefix: '10.0.1' },
      ],
      now,
      '10.0.1'
    );
    assert.equal(normal, false);

    const anomaly = detectTimingAnomaly(
      [
        { studentId: 's1', checkedInAtMs: now - 800, ipPrefix: '198.51.1' },
        { studentId: 's2', checkedInAtMs: now - 600, ipPrefix: '203.0.113' },
        { studentId: 's3', checkedInAtMs: now - 500, ipPrefix: '192.0.2' },
        { studentId: 's4', checkedInAtMs: now - 400, ipPrefix: '10.20.30' },
      ],
      now,
      '172.16.4'
    );
    assert.equal(anomaly, true);
  });
});

describe('Timetable Conflict Detection, Free Slots, and ICS Export', () => {
  const existing = [
    {
      id: 'slot-1',
      weekday: 1,
      startMinutes: 540,
      endMinutes: 600,
      roomId: 'room-101',
      roomName: 'LH-101',
      facultyId: 'fac-1',
      facultyName: 'Dr. Ananya Sharma',
      sectionId: 'sec-a',
      sectionName: 'CS-5A',
      courseId: 'crs-1',
      courseCode: 'CS301',
      termId: 'term-1',
    },
  ];

  it('detects room, faculty, and section overlaps and names the clashing slot', () => {
    const roomClash = detectTimetableConflicts(
      { weekday: 1, startMinutes: 570, endMinutes: 630, roomId: 'room-101', facultyId: 'fac-2', sectionId: 'sec-b', courseId: 'crs-2', termId: 'term-1' },
      existing
    );
    assert.equal(roomClash.length, 1);
    assert.equal(roomClash[0].type, 'ROOM');
    assert.match(roomClash[0].message, /LH-101/);
    assert.match(roomClash[0].message, /CS301/);

    const facClash = detectTimetableConflicts(
      { weekday: 1, startMinutes: 540, endMinutes: 600, roomId: 'room-202', facultyId: 'fac-1', sectionId: 'sec-b', courseId: 'crs-2', termId: 'term-1' },
      existing
    );
    assert.equal(facClash[0].type, 'FACULTY');

    const noClash = detectTimetableConflicts(
      { weekday: 1, startMinutes: 600, endMinutes: 660, roomId: 'room-101', facultyId: 'fac-1', sectionId: 'sec-a', courseId: 'crs-1', termId: 'term-1' },
      existing
    );
    assert.equal(noClash.length, 0);
  });

  it('finds free slots and generates RFC 5545 .ics calendar', () => {
    const free = findFreeSlots({
      termId: 'term-1',
      sectionId: 'sec-a',
      facultyId: 'fac-1',
      durationMinutes: 60,
      existingSlots: existing.map((s) => ({ ...s, courseId: 'crs-1', termId: 'term-1' })),
      allRoomIds: ['room-101'],
      weekdays: [1],
    });
    assert.ok(free.length >= 1);
    assert.equal(free[0].startMinutes, 600);

    const ics = generateTimetableIcs({
      calendarName: 'Aarav Patel Timetable',
      timezone: 'Asia/Kolkata',
      termStartDate: '2026-08-01',
      termEndDate: '2026-12-15',
      slots: [
        {
          id: 'slot-1',
          courseCode: 'CS301',
          courseName: 'Algorithms',
          roomName: 'LH-101',
          facultyName: 'Dr. Sharma',
          weekday: 1,
          startMinutes: 540,
          endMinutes: 600,
        },
      ],
    });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /SUMMARY:CS301/);
    assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=MO/);
  });
});

describe('Central Policy Layer (can)', () => {
  const admin: PolicyActor = { id: 'adm-1', role: 'ADMIN', isOrganizer: false, isActive: true };
  const faculty: PolicyActor = {
    id: 'fac-1',
    role: 'FACULTY',
    isOrganizer: false,
    isActive: true,
    teachingCourseIds: ['crs-1'],
  };
  const student: PolicyActor = {
    id: 'stu-1',
    role: 'STUDENT',
    isOrganizer: false,
    isActive: true,
    enrolledCourseIds: ['crs-1'],
  };
  const organizer: PolicyActor = {
    id: 'org-1',
    role: 'STUDENT',
    isOrganizer: true,
    isActive: true,
    enrolledCourseIds: ['crs-1'],
  };

  it('enforces RBAC and ABAC ownership consistently across roles', () => {
    assert.equal(can(admin, 'admin:manage'), true);
    assert.equal(can(student, 'admin:manage'), false);

    assert.equal(can(faculty, 'attendance:start', { courseId: 'crs-1' }), true);
    assert.equal(can(faculty, 'attendance:start', { courseId: 'crs-999' }), false);
    assert.equal(can(student, 'attendance:start', { courseId: 'crs-1' }), false);

    // IDOR protections
    assert.equal(can(student, 'attendance:read-student', { studentId: 'stu-1' }), true);
    assert.equal(can(student, 'attendance:read-student', { studentId: 'stu-2' }), false);
    assert.equal(can(student, 'events:read-ticket', { ownerId: 'stu-2' }), false);
    assert.equal(
      can(student, 'notes:read-note', { courseId: 'crs-1', ownerId: 'stu-2', noteStatus: 'PENDING' }),
      false
    );
    assert.equal(
      can(student, 'notes:read-note', { courseId: 'crs-1', ownerId: 'stu-2', noteStatus: 'PUBLISHED' }),
      true
    );

    // Event organizer permissions
    assert.equal(can(student, 'events:create'), false);
    assert.equal(can(organizer, 'events:create'), true);
    assert.equal(can(organizer, 'events:approve'), false);
    assert.equal(can(admin, 'events:approve'), true);
  });
});

describe('CSV Bulk Import Validation', () => {
  it('separates valid rows from invalid rows with row-level error reports', () => {
    const csv = [
      'name,email,role,rollNo,employeeId',
      'Maya Singh,maya@campus.edu,STUDENT,CS2024501,',
      'Bad Row,not-an-email,STUDENT,,',
      'Duplicate Email,maya@campus.edu,STUDENT,CS2024502,',
    ].join('\n');

    const report = validateCsvImport('users', csv);
    assert.equal(report.totalRows, 3);
    assert.equal(report.validRows.length, 1);
    assert.ok(report.errors.length >= 2);
    assert.equal(report.errors[0].row, 3);
  });
});

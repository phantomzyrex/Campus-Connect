import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_NOTIFICATION_PREFS } from '../../shared/types.ts';
import { generateEventTicketCode, generateSessionSecret, hashDeviceFingerprint } from '../services/qr.ts';

export const DEMO_ACCOUNTS = {
  admin: { email: 'admin@campus.edu', password: 'Admin@123' },
  faculty: { email: 'ananya.sharma@campus.edu', password: 'Faculty@123' },
  student: { email: 'aarav.patel@campus.edu', password: 'Student@123' },
  organizer: { email: 'priya.nair@campus.edu', password: 'Organizer@123' },
};

const MASTER_KEY = process.env.QR_MASTER_KEY || 'campusconnect-dev-qr-master-key-2026';

function isoDaysOffset(daysOffset: number, hours = 10, minutes = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  d.setUTCHours(hours, minutes, 0, 0);
  return d.toISOString();
}

function dateStrOffset(daysOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createMinimalValidPdf(title: string, subtitle: string, lines: string[]): Buffer {
  // Generates a real minimal PDF 1.4 document readable in any browser PDF viewer
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = [
    'BT',
    '/F1 20 Tf',
    '54 740 Td',
    `(${esc(title)}) Tj`,
    '/F1 11 Tf',
    '0 -24 Td',
    `(${esc(subtitle)}) Tj`,
    '0 -28 Td',
    '/F1 12 Tf',
    ...lines.flatMap((l) => [`(${esc(l)}) Tj`, '0 -18 Td']),
    'ET',
  ].join('\n');

  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(textOps, 'utf8')} >>\nstream\n${textOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

export function seedDatabaseIfEmpty(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
  if (existing.c > 0) return;

  const now = new Date().toISOString();
  const uploadsDir = path.resolve(process.cwd(), 'data', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  // Hash passwords once for fast seeding (cost 10)
  const adminHash = bcrypt.hashSync(DEMO_ACCOUNTS.admin.password, 10);
  const facultyHash = bcrypt.hashSync(DEMO_ACCOUNTS.faculty.password, 10);
  const studentHash = bcrypt.hashSync(DEMO_ACCOUNTS.student.password, 10);
  const organizerHash = bcrypt.hashSync(DEMO_ACCOUNTS.organizer.password, 10);

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Institution settings
    db.prepare(`
      INSERT INTO institution_settings (
        id, name, logo_url, timezone, attendance_threshold, excused_counts_as_present,
        qr_rotation_seconds, student_notes_require_approval, max_upload_size_mb, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'default',
      'Horizon Institute of Technology',
      '/icon.svg',
      'Asia/Kolkata',
      75,
      1,
      20,
      1,
      15,
      now
    );

    // 2. Departments
    const departments = [
      { id: 'dept-cs', code: 'CSE', name: 'Computer Science & Engineering' },
      { id: 'dept-ec', code: 'ECE', name: 'Electronics & Communication' },
      { id: 'dept-hs', code: 'HSS', name: 'Humanities & Management' },
    ];
    for (const d of departments) {
      db.prepare('INSERT INTO departments (id, code, name, created_at) VALUES (?, ?, ?, ?)').run(
        d.id,
        d.code,
        d.name,
        now
      );
    }

    // 3. Programs
    const programs = [
      { id: 'prog-btech-cs', deptId: 'dept-cs', code: 'BTECH-CS', name: 'B.Tech Computer Science', semesters: 8 },
      { id: 'prog-btech-ec', deptId: 'dept-ec', code: 'BTECH-EC', name: 'B.Tech Electronics', semesters: 8 },
    ];
    for (const p of programs) {
      db.prepare('INSERT INTO programs (id, department_id, code, name, semesters, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        p.id,
        p.deptId,
        p.code,
        p.name,
        p.semesters,
        now
      );
    }

    // 4. Term
    db.prepare('INSERT INTO terms (id, name, start_date, end_date, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'term-odd-2026',
      'Odd 2026',
      dateStrOffset(-45),
      dateStrOffset(90),
      1,
      now
    );

    // 5. Sections
    const sections = [
      { id: 'sec-cs-a', programId: 'prog-btech-cs', semester: 5, name: 'CS-5A' },
      { id: 'sec-cs-b', programId: 'prog-btech-cs', semester: 5, name: 'CS-5B' },
    ];
    for (const s of sections) {
      db.prepare('INSERT INTO sections (id, program_id, semester, name, created_at) VALUES (?, ?, ?, ?, ?)').run(
        s.id,
        s.programId,
        s.semester,
        s.name,
        now
      );
    }

    // 6. Rooms (realistic Bengaluru campus coordinates with 100-150m radius)
    const rooms = [
      { id: 'room-lh101', name: 'LH-101', building: 'Turing Block', capacity: 80, lat: 12.9716, lng: 77.5946, radius: 120 },
      { id: 'room-lh102', name: 'LH-102', building: 'Turing Block', capacity: 80, lat: 12.9718, lng: 77.5949, radius: 120 },
      { id: 'room-lab201', name: 'Systems Lab 201', building: 'Turing Block', capacity: 45, lat: 12.9714, lng: 77.5943, radius: 100 },
      { id: 'room-sem301', name: 'Seminar Hall 301', building: 'Innovation Wing', capacity: 120, lat: 12.9721, lng: 77.5952, radius: 150 },
      { id: 'room-aud01', name: 'Main Auditorium', building: 'Central Commons', capacity: 450, lat: 12.9725, lng: 77.5956, radius: 180 },
      { id: 'room-amphi', name: 'Open Amphitheater', building: 'South Lawn', capacity: 600, lat: 12.9708, lng: 77.5938, radius: 200 },
    ];
    for (const r of rooms) {
      db.prepare(`
        INSERT INTO rooms (id, name, building, capacity, lat, lng, radius_meters, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(r.id, r.name, r.building, r.capacity, r.lat, r.lng, r.radius, now);
    }

    // 7. Courses (6 courses in Odd 2026)
    const courses = [
      { id: 'crs-cs301', deptId: 'dept-cs', code: 'CS301', name: 'Design & Analysis of Algorithms', credits: 4, type: 'CORE', color: 0 },
      { id: 'crs-cs302', deptId: 'dept-cs', code: 'CS302', name: 'Operating Systems', credits: 4, type: 'CORE', color: 1 },
      { id: 'crs-cs303', deptId: 'dept-cs', code: 'CS303', name: 'Database Management Systems', credits: 4, type: 'CORE', color: 2 },
      { id: 'crs-cs304', deptId: 'dept-cs', code: 'CS304', name: 'Computer Networks', credits: 3, type: 'CORE', color: 3 },
      { id: 'crs-cs305', deptId: 'dept-cs', code: 'CS305', name: 'Software Engineering Studio', credits: 3, type: 'LAB', color: 4 },
      { id: 'crs-hs301', deptId: 'dept-hs', code: 'HS301', name: 'Engineering Economics & Ethics', credits: 2, type: 'ELECTIVE', color: 5 },
    ];
    for (const c of courses) {
      db.prepare(`
        INSERT INTO courses (id, term_id, department_id, code, name, credits, type, color_index, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(c.id, 'term-odd-2026', c.deptId, c.code, c.name, c.credits, c.type, c.color, now);
    }

    // 8. Users: 1 Admin, 5 Faculty, 60 Students (30 in CS-5A, 30 in CS-5B)
    const prefsJson = JSON.stringify(DEFAULT_NOTIFICATION_PREFS);
    const insertUser = db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role, is_organizer, must_change_password, is_active, phone, notification_prefs, calendar_token, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)
    `);

    insertUser.run(
      'usr-admin',
      'Dr. Vikramaditya Rao',
      DEMO_ACCOUNTS.admin.email,
      adminHash,
      'ADMIN',
      1,
      '+91 98450 10001',
      prefsJson,
      'cal-tok-admin-2026',
      now
    );

    const facultyList = [
      { id: 'usr-fac-1', name: 'Prof. Ananya Sharma', email: DEMO_ACCOUNTS.faculty.email, empId: 'FAC-101', deptId: 'dept-cs', phone: '+91 98450 20101' },
      { id: 'usr-fac-2', name: 'Dr. Rohan Deshmukh', email: 'rohan.deshmukh@campus.edu', empId: 'FAC-102', deptId: 'dept-cs', phone: '+91 98450 20102' },
      { id: 'usr-fac-3', name: 'Prof. Meera Iyer', email: 'meera.iyer@campus.edu', empId: 'FAC-103', deptId: 'dept-cs', phone: '+91 98450 20103' },
      { id: 'usr-fac-4', name: 'Dr. Kabir Malhotra', email: 'kabir.malhotra@campus.edu', empId: 'FAC-104', deptId: 'dept-cs', phone: '+91 98450 20104' },
      { id: 'usr-fac-5', name: 'Prof. Nandini Menon', email: 'nandini.menon@campus.edu', empId: 'FAC-105', deptId: 'dept-hs', phone: '+91 98450 20105' },
    ];

    for (const f of facultyList) {
      insertUser.run(
        f.id,
        f.name,
        f.email,
        facultyHash,
        'FACULTY',
        0,
        f.phone,
        prefsJson,
        `cal-tok-${f.id}`,
        now
      );
      db.prepare('INSERT INTO faculty_profiles (id, user_id, employee_id, department_id) VALUES (?, ?, ?, ?)').run(
        `fp-${f.id}`,
        f.id,
        f.empId,
        f.deptId
      );
    }

    const firstNames = [
      'Aarav', 'Priya', 'Vivaan', 'Diya', 'Aditya', 'Anika', 'Vihaan', 'Ishita', 'Arjun', 'Kavya',
      'Sai', 'Riya', 'Reyansh', 'Saanvi', 'Krishna', 'Meera', 'Ishaan', 'Tara', 'Shaurya', 'Nisha',
      'Atharv', 'Sneha', 'Dhruv', 'Pooja', 'Kabir', 'Tanvi', 'Rudra', 'Aditi', 'Rohan', 'Shreya',
    ];
    const lastNames = [
      'Patel', 'Nair', 'Reddy', 'Kapoor', 'Verma', 'Joshi', 'Kulkarni', 'Gupta', 'Bhat', 'Sen',
      'Choudhary', 'Rao', 'Menon', 'Saxena', 'Bansal', 'Pillai', 'Das', 'Mishra', 'Garg', 'Hegde',
    ];

    const studentIdsA: string[] = [];
    const studentIdsB: string[] = [];

    for (let i = 0; i < 60; i++) {
      const isSectionA = i < 30;
      const sectionId = isSectionA ? 'sec-cs-a' : 'sec-cs-b';
      const userId = `usr-stu-${String(i + 1).padStart(2, '0')}`;
      const rollNo = `24CS${isSectionA ? 'A' : 'B'}${String((i % 30) + 1).padStart(3, '0')}`;
      let name = `${firstNames[i % firstNames.length]} ${lastNames[(i * 3) % lastNames.length]}`;
      let email = `${name.toLowerCase().replace(/\s+/g, '.')}.${i + 1}@campus.edu`;
      let isOrg = 0;
      let pwdHash = studentHash;

      if (i === 0) {
        name = 'Aarav Patel';
        email = DEMO_ACCOUNTS.student.email;
      } else if (i === 1) {
        name = 'Priya Nair';
        email = DEMO_ACCOUNTS.organizer.email;
        isOrg = 1;
        pwdHash = organizerHash;
      }

      insertUser.run(
        userId,
        name,
        email,
        pwdHash,
        'STUDENT',
        isOrg,
        `+91 90000 ${String(10000 + i)}`,
        prefsJson,
        `cal-tok-${userId}`,
        now
      );

      db.prepare(`
        INSERT INTO student_profiles (id, user_id, roll_no, program_id, section_id, admission_year)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(`sp-${userId}`, userId, rollNo, 'prog-btech-cs', sectionId, 2024);

      if (isSectionA) studentIdsA.push(userId);
      else studentIdsB.push(userId);

      // Register a primary device for first 20 students so device-binding demos work realistically
      if (i < 20) {
        const fp = i === 0 ? 'aarav-pixel-9-primary' : `seed-device-${userId}`;
        db.prepare(`
          INSERT INTO devices (id, user_id, fingerprint_hash, label, is_primary, created_at, last_seen_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(
          `dev-${userId}`,
          userId,
          hashDeviceFingerprint(fp, MASTER_KEY),
          i === 0 ? 'Pixel 9 Pro (Campus PWA)' : 'Student Mobile Browser',
          isoDaysOffset(-30),
          isoDaysOffset(-1)
        );
      }

      // Enroll every student in all 6 courses for their section
      for (const c of courses) {
        db.prepare(`
          INSERT INTO enrollments (id, student_id, course_id, section_id, term_id)
          VALUES (?, ?, ?, ?, ?)
        `).run(`enr-${userId}-${c.id}`, userId, c.id, sectionId, 'term-odd-2026');
      }
    }

    // 9. Course assignments (faculty -> course + section)
    const assignments: Array<{ fac: string; crs: string; sec: string }> = [
      { fac: 'usr-fac-1', crs: 'crs-cs301', sec: 'sec-cs-a' },
      { fac: 'usr-fac-1', crs: 'crs-cs301', sec: 'sec-cs-b' },
      { fac: 'usr-fac-2', crs: 'crs-cs302', sec: 'sec-cs-a' },
      { fac: 'usr-fac-2', crs: 'crs-cs302', sec: 'sec-cs-b' },
      { fac: 'usr-fac-3', crs: 'crs-cs303', sec: 'sec-cs-a' },
      { fac: 'usr-fac-3', crs: 'crs-cs303', sec: 'sec-cs-b' },
      { fac: 'usr-fac-4', crs: 'crs-cs304', sec: 'sec-cs-a' },
      { fac: 'usr-fac-4', crs: 'crs-cs304', sec: 'sec-cs-b' },
      { fac: 'usr-fac-1', crs: 'crs-cs305', sec: 'sec-cs-a' },
      { fac: 'usr-fac-3', crs: 'crs-cs305', sec: 'sec-cs-b' },
      { fac: 'usr-fac-5', crs: 'crs-hs301', sec: 'sec-cs-a' },
      { fac: 'usr-fac-5', crs: 'crs-hs301', sec: 'sec-cs-b' },
    ];
    for (const a of assignments) {
      db.prepare(`
        INSERT INTO course_assignments (id, faculty_id, course_id, section_id, term_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(`asg-${a.fac}-${a.crs}-${a.sec}`, a.fac, a.crs, a.sec, 'term-odd-2026');
    }

    // 10. Conflict-free weekly timetable (Mon=1 .. Fri=5 + Sat=6 morning review)
    const slots: Array<{
      id: string;
      crs: string;
      sec: string;
      fac: string;
      room: string;
      day: number;
      start: number;
      end: number;
    }> = [
      // Monday (1)
      { id: 'slot-m1-a', crs: 'crs-cs301', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lh101', day: 1, start: 540, end: 600 },
      { id: 'slot-m1-b', crs: 'crs-cs302', sec: 'sec-cs-b', fac: 'usr-fac-2', room: 'room-lh102', day: 1, start: 540, end: 600 },
      { id: 'slot-m2-a', crs: 'crs-cs302', sec: 'sec-cs-a', fac: 'usr-fac-2', room: 'room-lh101', day: 1, start: 600, end: 660 },
      { id: 'slot-m2-b', crs: 'crs-cs301', sec: 'sec-cs-b', fac: 'usr-fac-1', room: 'room-lh102', day: 1, start: 600, end: 660 },
      { id: 'slot-m3-a', crs: 'crs-cs303', sec: 'sec-cs-a', fac: 'usr-fac-3', room: 'room-lh101', day: 1, start: 690, end: 750 },
      { id: 'slot-m3-b', crs: 'crs-cs304', sec: 'sec-cs-b', fac: 'usr-fac-4', room: 'room-lh102', day: 1, start: 690, end: 750 },
      { id: 'slot-m4-a', crs: 'crs-cs305', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lab201', day: 1, start: 840, end: 960 },
      // Tuesday (2)
      { id: 'slot-t1-a', crs: 'crs-cs304', sec: 'sec-cs-a', fac: 'usr-fac-4', room: 'room-lh101', day: 2, start: 540, end: 600 },
      { id: 'slot-t1-b', crs: 'crs-cs303', sec: 'sec-cs-b', fac: 'usr-fac-3', room: 'room-lh102', day: 2, start: 540, end: 600 },
      { id: 'slot-t2-a', crs: 'crs-cs301', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lh101', day: 2, start: 600, end: 660 },
      { id: 'slot-t2-b', crs: 'crs-hs301', sec: 'sec-cs-b', fac: 'usr-fac-5', room: 'room-sem301', day: 2, start: 600, end: 660 },
      { id: 'slot-t3-a', crs: 'crs-hs301', sec: 'sec-cs-a', fac: 'usr-fac-5', room: 'room-sem301', day: 2, start: 690, end: 750 },
      { id: 'slot-t4-b', crs: 'crs-cs305', sec: 'sec-cs-b', fac: 'usr-fac-3', room: 'room-lab201', day: 2, start: 840, end: 960 },
      // Wednesday (3)
      { id: 'slot-w1-a', crs: 'crs-cs302', sec: 'sec-cs-a', fac: 'usr-fac-2', room: 'room-lh101', day: 3, start: 540, end: 600 },
      { id: 'slot-w1-b', crs: 'crs-cs301', sec: 'sec-cs-b', fac: 'usr-fac-1', room: 'room-lh102', day: 3, start: 540, end: 600 },
      { id: 'slot-w2-a', crs: 'crs-cs303', sec: 'sec-cs-a', fac: 'usr-fac-3', room: 'room-lh101', day: 3, start: 600, end: 660 },
      { id: 'slot-w2-b', crs: 'crs-cs302', sec: 'sec-cs-b', fac: 'usr-fac-2', room: 'room-lh102', day: 3, start: 600, end: 660 },
      { id: 'slot-w3-a', crs: 'crs-cs304', sec: 'sec-cs-a', fac: 'usr-fac-4', room: 'room-lh101', day: 3, start: 840, end: 900 },
      // Thursday (4)
      { id: 'slot-th1-a', crs: 'crs-cs301', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lh101', day: 4, start: 540, end: 600 },
      { id: 'slot-th1-b', crs: 'crs-cs304', sec: 'sec-cs-b', fac: 'usr-fac-4', room: 'room-lh102', day: 4, start: 540, end: 600 },
      { id: 'slot-th2-a', crs: 'crs-cs303', sec: 'sec-cs-a', fac: 'usr-fac-3', room: 'room-lh101', day: 4, start: 600, end: 660 },
      { id: 'slot-th2-b', crs: 'crs-cs301', sec: 'sec-cs-b', fac: 'usr-fac-1', room: 'room-lh102', day: 4, start: 600, end: 660 },
      { id: 'slot-th3-a', crs: 'crs-hs301', sec: 'sec-cs-a', fac: 'usr-fac-5', room: 'room-sem301', day: 4, start: 840, end: 900 },
      // Friday (5)
      { id: 'slot-f1-a', crs: 'crs-cs302', sec: 'sec-cs-a', fac: 'usr-fac-2', room: 'room-lh101', day: 5, start: 540, end: 600 },
      { id: 'slot-f1-b', crs: 'crs-cs303', sec: 'sec-cs-b', fac: 'usr-fac-3', room: 'room-lh102', day: 5, start: 540, end: 600 },
      { id: 'slot-f2-a', crs: 'crs-cs304', sec: 'sec-cs-a', fac: 'usr-fac-4', room: 'room-lh101', day: 5, start: 600, end: 660 },
      { id: 'slot-f2-b', crs: 'crs-cs302', sec: 'sec-cs-b', fac: 'usr-fac-2', room: 'room-lh102', day: 5, start: 600, end: 660 },
      { id: 'slot-f3-a', crs: 'crs-cs305', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lab201', day: 5, start: 840, end: 960 },
      // Saturday (6) morning studio
      { id: 'slot-s1-a', crs: 'crs-cs301', sec: 'sec-cs-a', fac: 'usr-fac-1', room: 'room-lh101', day: 6, start: 600, end: 660 },
      { id: 'slot-s1-b', crs: 'crs-cs303', sec: 'sec-cs-b', fac: 'usr-fac-3', room: 'room-lh102', day: 6, start: 600, end: 660 },
    ];
    for (const sl of slots) {
      db.prepare(`
        INSERT INTO timetable_slots (id, course_id, section_id, faculty_id, room_id, weekday, start_minutes, end_minutes, term_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(sl.id, sl.crs, sl.sec, sl.fac, sl.room, sl.day, sl.start, sl.end, 'term-odd-2026');
    }

    // 11. Holidays
    const holidays = [
      { id: 'hol-1', date: dateStrOffset(14), name: 'Foundation Day', working: 0 },
      { id: 'hol-2', date: dateStrOffset(28), name: 'Mid-Term Break', working: 0 },
      { id: 'hol-3', date: dateStrOffset(-18), name: 'National Science Day', working: 0 },
      { id: 'hol-4', date: dateStrOffset(21), name: 'Special Saturday Lab Working Day', working: 1 },
    ];
    for (const h of holidays) {
      db.prepare('INSERT INTO holidays (id, date, name, is_working_day, created_at) VALUES (?, ?, ?, ?, ?)').run(
        h.id,
        h.date,
        h.name,
        h.working,
        now
      );
    }

    // 12. 4 Weeks of Past Attendance Sessions (realistic variation across 6 courses & both sections)
    const courseSessionMeta = [
      { crs: 'crs-cs301', fac: 'usr-fac-1', room: 'room-lh101', count: 10 },
      { crs: 'crs-cs302', fac: 'usr-fac-2', room: 'room-lh101', count: 9 },
      { crs: 'crs-cs303', fac: 'usr-fac-3', room: 'room-lh101', count: 8 },
      { crs: 'crs-cs304', fac: 'usr-fac-4', room: 'room-lh101', count: 8 },
      { crs: 'crs-cs305', fac: 'usr-fac-1', room: 'room-lab201', count: 6 },
      { crs: 'crs-hs301', fac: 'usr-fac-5', room: 'room-sem301', count: 6 },
    ];

    const insertSession = db.prepare(`
      INSERT INTO attendance_sessions (
        id, slot_id, course_id, section_id, faculty_id, room_id, date,
        started_at, closed_at, expires_at, status, mode, geofence_required,
        device_binding_required, rotation_seconds, late_after_minutes, secret, counter
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED', 'QR_MANUAL', ?, 1, 20, 10, ?, ?)
    `);
    const insertRec = db.prepare(`
      INSERT INTO attendance_records (
        id, session_id, student_id, status, method, checked_in_at,
        device_id, geo_passed, distance_meters, flags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let sessionSeq = 0;
    for (const meta of courseSessionMeta) {
      for (const sec of ['sec-cs-a', 'sec-cs-b'] as const) {
        const stuList = sec === 'sec-cs-a' ? studentIdsA : studentIdsB;
        const facId = meta.crs === 'crs-cs305' && sec === 'sec-cs-b' ? 'usr-fac-3' : meta.fac;

        for (let k = 0; k < meta.count; k++) {
          sessionSeq++;
          const daysAgo = Math.max(1, 28 - Math.floor((k * 26) / meta.count));
          const sDate = dateStrOffset(-daysAgo);
          const startedAt = isoDaysOffset(-daysAgo, 9 + (sessionSeq % 5), 0);
          const closedAt = isoDaysOffset(-daysAgo, 9 + (sessionSeq % 5), 50);
          const sessionId = `att-sess-${String(sessionSeq).padStart(3, '0')}`;

          let presentCount = 0;
          const recordsToInsert: Array<{
            stuId: string;
            status: string;
            method: string;
            checkedAt: string | null;
            geoPassed: number | null;
            dist: number | null;
            flags: string;
          }> = [];

          stuList.forEach((stuId, sIdx) => {
            // Deterministic realistic pattern:
            // Aarav (sIdx=0): ~88% in CS301, ~77% in CS302 (warning), ~62.5% in CS304 (shortage!), ~90% in CS303/CS305/HS301
            let status: 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED' = 'PRESENT';
            if (stuId === 'usr-stu-01') {
              if (meta.crs === 'crs-cs301') status = k === 3 ? 'ABSENT' : k === 7 ? 'LATE' : 'PRESENT';
              else if (meta.crs === 'crs-cs302') status = k === 2 || k === 5 ? 'ABSENT' : 'PRESENT';
              else if (meta.crs === 'crs-cs304') status = k === 1 || k === 3 || k === 6 ? 'ABSENT' : 'PRESENT';
              else status = k === 4 ? 'ABSENT' : 'PRESENT';
            } else {
              // Give ~20% of students lower attendance (<75%) for rich defaulter analytics
              const hash = (sIdx * 17 + k * 31 + sessionSeq * 7) % 100;
              const isChronicLow = sIdx % 5 === 4;
              if (isChronicLow) {
                status = hash < 62 ? 'PRESENT' : hash < 68 ? 'LATE' : 'ABSENT';
              } else {
                status = hash < 82 ? 'PRESENT' : hash < 88 ? 'LATE' : hash < 91 ? 'EXCUSED' : 'ABSENT';
              }
            }

            if (status === 'PRESENT' || status === 'LATE') presentCount++;

            const flags: string[] = [];
            if (status === 'PRESENT' && k === meta.count - 1 && sIdx === 6 && meta.crs === 'crs-cs301') {
              flags.push('GEOFENCE_OUTSIDE');
            }

            recordsToInsert.push({
              stuId,
              status,
              method: status === 'ABSENT' || status === 'EXCUSED' ? 'MANUAL' : k % 4 === 0 ? 'CODE' : 'QR',
              checkedAt: status === 'PRESENT' || status === 'LATE' ? startedAt : null,
              geoPassed: status === 'PRESENT' || status === 'LATE' ? (flags.includes('GEOFENCE_OUTSIDE') ? 0 : 1) : null,
              dist: status === 'PRESENT' || status === 'LATE' ? (flags.includes('GEOFENCE_OUTSIDE') ? 245 : 18 + (sIdx % 35)) : null,
              flags: JSON.stringify(flags),
            });
          });

          insertSession.run(
            sessionId,
            null,
            meta.crs,
            sec,
            facId,
            meta.room,
            sDate,
            startedAt,
            closedAt,
            closedAt,
            k % 2 === 0 ? 1 : 0,
            generateSessionSecret(),
            presentCount
          );

          for (const rec of recordsToInsert) {
            insertRec.run(
              `rec-${sessionId}-${rec.stuId}`,
              sessionId,
              rec.stuId,
              rec.status,
              rec.method,
              rec.checkedAt,
              null,
              rec.geoPassed,
              rec.dist,
              rec.flags
            );
          }
        }
      }
    }

    // 13. Note Folders & Notes (with real PDF files written to disk)
    const folders = [
      { id: 'fld-301-1', crs: 'crs-cs301', title: 'Unit 1: Divide & Conquer & Recurrences', order: 1 },
      { id: 'fld-301-2', crs: 'crs-cs301', title: 'Unit 2: Dynamic Programming & Graphs', order: 2 },
      { id: 'fld-302-1', crs: 'crs-cs302', title: 'Unit 1: Process Scheduling & Deadlocks', order: 1 },
      { id: 'fld-303-1', crs: 'crs-cs303', title: 'Unit 1: Relational Algebra & Normalization', order: 1 },
      { id: 'fld-304-1', crs: 'crs-cs304', title: 'Unit 1: TCP Congestion & Routing', order: 1 },
    ];
    for (const fl of folders) {
      db.prepare('INSERT INTO note_folders (id, course_id, title, sort_order, created_at) VALUES (?, ?, ?, ?, ?)').run(
        fl.id,
        fl.crs,
        fl.title,
        fl.order,
        now
      );
    }

    const seedNotes = [
      {
        id: 'note-1',
        crs: 'crs-cs301',
        fld: 'fld-301-1',
        uploader: 'usr-fac-1',
        title: 'Master Theorem & Recurrence Cheat Sheet',
        desc: 'Complete worked examples for Master Theorem cases, recursion trees, and amortized analysis for Mid-Term 1.',
        tags: ['algorithms', 'master-theorem', 'exam-prep'],
        fileName: 'cs301-master-theorem.pdf',
        status: 'PUBLISHED',
        downloads: 84,
        publicDept: 0,
      },
      {
        id: 'note-2',
        crs: 'crs-cs301',
        fld: 'fld-301-2',
        uploader: 'usr-stu-01',
        title: 'Dynamic Programming Patterns & Tabulation Notes',
        desc: 'Hand-compiled state transition patterns for Knapsack, LCS, Matrix Chain Multiplication, and DAG shortest paths.',
        tags: ['dp', 'graphs', 'study-guide'],
        fileName: 'cs301-dp-patterns.pdf',
        status: 'PUBLISHED',
        downloads: 52,
        publicDept: 0,
      },
      {
        id: 'note-3',
        crs: 'crs-cs302',
        fld: 'fld-302-1',
        uploader: 'usr-fac-2',
        title: 'CPU Scheduling & Banker Algorithm Lab Walkthrough',
        desc: 'Comparative analysis of SJF, MLFQ, and deadlock avoidance safety sequences with trace tables.',
        tags: ['os', 'scheduling', 'deadlocks'],
        fileName: 'cs302-scheduling-banker.pdf',
        status: 'PUBLISHED',
        downloads: 67,
        publicDept: 0,
      },
      {
        id: 'note-4',
        crs: 'crs-cs303',
        fld: 'fld-303-1',
        uploader: 'usr-fac-3',
        title: 'BCNF, 3NF Decomposition & B+ Tree Indexing',
        desc: 'Visual step-by-step lossless join decomposition rules and PostgreSQL EXPLAIN ANALYZE index tuning notes.',
        tags: ['dbms', 'normalization', 'indexing'],
        fileName: 'cs303-normalization-btree.pdf',
        status: 'PUBLISHED',
        downloads: 91,
        publicDept: 1,
      },
      {
        id: 'note-5',
        crs: 'crs-cs304',
        fld: 'fld-304-1',
        uploader: 'usr-stu-02',
        title: 'TCP AIMD, Tahoe vs Reno Congestion Windows',
        desc: 'Student summary of RFC 5681 slow start, congestion avoidance, and fast recovery diagrams.',
        tags: ['networks', 'tcp', 'congestion'],
        fileName: 'cs304-tcp-congestion.pdf',
        status: 'PENDING',
        downloads: 0,
        publicDept: 0,
      },
    ];

    for (const n of seedNotes) {
      const fileKey = `seed-${n.id}-${n.fileName}`;
      const pdfBuf = createMinimalValidPdf(
        n.title,
        `CampusConnect Verified Course Material — ${n.crs.toUpperCase()}`,
        [
          n.desc,
          '',
          'Key Takeaways:',
          '1. Review lecture examples and complexity proofs before studio labs.',
          '2. Practice edge cases and boundary conditions systematically.',
          '3. Ask questions in the Q&A thread inside CampusConnect Notes.',
        ]
      );
      fs.writeFileSync(path.join(uploadsDir, fileKey), pdfBuf);

      db.prepare(`
        INSERT INTO notes (
          id, course_id, folder_id, uploader_id, title, description, tags,
          file_key, original_filename, mime_type, size_bytes, is_public_department,
          status, version, downloads, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, 1, ?, ?, ?)
      `).run(
        n.id,
        n.crs,
        n.fld,
        n.uploader,
        n.title,
        n.desc,
        JSON.stringify(n.tags),
        fileKey,
        n.fileName,
        pdfBuf.length,
        n.publicDept,
        n.status,
        n.downloads,
        isoDaysOffset(-6),
        isoDaysOffset(-2)
      );

      db.prepare(`
        INSERT INTO note_versions (id, note_id, file_key, original_filename, mime_type, size_bytes, version, created_at)
        VALUES (?, ?, ?, ?, 'application/pdf', ?, 1, ?)
      `).run(`nv-${n.id}-1`, n.id, fileKey, n.fileName, pdfBuf.length, isoDaysOffset(-6));
    }

    // Seed votes, bookmark, and threaded Q&A comments on note-1
    db.prepare('INSERT INTO note_votes (id, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      'nvot-1',
      'note-1',
      'usr-stu-01',
      isoDaysOffset(-3)
    );
    db.prepare('INSERT INTO note_votes (id, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      'nvot-2',
      'note-1',
      'usr-stu-02',
      isoDaysOffset(-3)
    );
    db.prepare('INSERT INTO note_bookmarks (id, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      'nbmk-1',
      'note-1',
      'usr-stu-01',
      isoDaysOffset(-2)
    );
    db.prepare('INSERT INTO note_comments (id, note_id, user_id, parent_id, text, created_at) VALUES (?, ?, ?, NULL, ?, ?)').run(
      'ncmt-1',
      'note-1',
      'usr-stu-01',
      'Does Case 3 of the Master Theorem require checking the regularity condition for polynomials?',
      isoDaysOffset(-2)
    );
    db.prepare('INSERT INTO note_comments (id, note_id, user_id, parent_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'ncmt-2',
      'note-1',
      'usr-fac-1',
      'ncmt-1',
      'Yes, verify a*f(n/b) <= c*f(n) for some constant c < 1 and sufficiently large n. Standard polynomials satisfy it directly.',
      isoDaysOffset(-1)
    );

    // 14. Events (6 events: LIVE x2, COMPLETED with certificates, PENDING_APPROVAL, APPROVED, DRAFT)
    const eventsSeed = [
      {
        id: 'evt-hack-2026',
        creator: 'usr-stu-02',
        title: 'Horizon Hack 2026: Smart Campus Systems',
        desc: '24-hour engineering buildathon focused on campus sustainability, distributed systems, and accessible civic tools. Teams of up to 4 students pitch live prototypes to alumni mentors.',
        category: 'TECHNICAL',
        poster: '/src/assets/images/event_hackathon_1796550401398.jpg',
        room: 'room-aud01',
        venueText: 'Main Auditorium & Turing Atrium',
        starts: isoDaysOffset(4, 9, 0),
        ends: isoDaysOffset(5, 11, 0),
        regOpens: isoDaysOffset(-10, 0, 0),
        regCloses: isoDaysOffset(3, 23, 59),
        capacity: 40,
        isPaid: 0,
        status: 'LIVE',
        approver: 'usr-admin',
      },
      {
        id: 'evt-robotics-2026',
        creator: 'usr-fac-2',
        title: 'Autonomous Robotics & ROS2 Hardware Clinic',
        desc: 'Hands-on laboratory clinic covering kinematics, LiDAR SLAM pipelines, and real-time embedded control on 6-DOF manipulator arms.',
        category: 'WORKSHOP',
        poster: '/src/assets/images/event_robotics_1796550400827.jpg',
        room: 'room-lab201',
        venueText: 'Systems Lab 201',
        starts: isoDaysOffset(7, 14, 0),
        ends: isoDaysOffset(7, 17, 30),
        regOpens: isoDaysOffset(-7, 0, 0),
        regCloses: isoDaysOffset(6, 18, 0),
        capacity: 5, // small capacity so waitlist testing is effortless!
        isPaid: 0,
        status: 'LIVE',
        approver: 'usr-admin',
      },
      {
        id: 'evt-cultural-2026',
        creator: 'usr-stu-02',
        title: 'Solstice Acoustic Evening & Arts Showcase',
        desc: 'Open-air amphitheater twilight concert featuring student ensembles, classical fusion sets, and photography exhibitions from the Campus Arts Guild.',
        category: 'CULTURAL',
        poster: '/src/assets/images/event_cultural_1796550401673.jpg',
        room: 'room-amphi',
        venueText: 'Open Amphitheater, South Lawn',
        starts: isoDaysOffset(11, 17, 30),
        ends: isoDaysOffset(11, 21, 0),
        regOpens: isoDaysOffset(-3, 0, 0),
        regCloses: isoDaysOffset(10, 20, 0),
        capacity: 250,
        isPaid: 0,
        status: 'PENDING_APPROVAL',
        approver: null,
      },
      {
        id: 'evt-career-2026',
        creator: 'usr-fac-5',
        title: 'Systems Engineering & Product Leadership Summit',
        desc: 'Completed flagship symposium with principal architects discussing distributed reliability, technical interviews, and research careers.',
        category: 'CAREER',
        poster: '/src/assets/images/event_career_1796550401235.jpg',
        room: 'room-sem301',
        venueText: 'Seminar Hall 301',
        starts: isoDaysOffset(-10, 10, 0),
        ends: isoDaysOffset(-10, 16, 0),
        regOpens: isoDaysOffset(-25, 0, 0),
        regCloses: isoDaysOffset(-11, 23, 59),
        capacity: 100,
        isPaid: 0,
        status: 'COMPLETED',
        approver: 'usr-admin',
      },
      {
        id: 'evt-ml-seminar',
        creator: 'usr-fac-1',
        title: 'Formal Verification & Applied Cryptography Colloquium',
        desc: 'Faculty research seminar exploring zero-knowledge proofs, constant-time HMAC constructions, and verifiable credentials.',
        category: 'SEMINAR',
        poster: '/src/assets/images/event_career_1796550401235.jpg',
        room: 'room-sem301',
        venueText: 'Seminar Hall 301',
        starts: isoDaysOffset(16, 15, 0),
        ends: isoDaysOffset(16, 17, 0),
        regOpens: isoDaysOffset(1, 0, 0),
        regCloses: isoDaysOffset(15, 20, 0),
        capacity: 90,
        isPaid: 0,
        status: 'APPROVED',
        approver: 'usr-admin',
      },
      {
        id: 'evt-draft-sports',
        creator: 'usr-stu-02',
        title: 'Inter-Department Chess & Table Tennis Invitational',
        desc: 'Draft tournament schedule for rapid Swiss-system chess rounds and doubles table tennis brackets.',
        category: 'SPORTS',
        poster: '/src/assets/images/event_cultural_1796550401673.jpg',
        room: null,
        venueText: 'Indoor Sports Complex',
        starts: isoDaysOffset(22, 9, 0),
        ends: isoDaysOffset(22, 18, 0),
        regOpens: isoDaysOffset(5, 0, 0),
        regCloses: isoDaysOffset(20, 18, 0),
        capacity: 64,
        isPaid: 1,
        status: 'DRAFT',
        approver: null,
      },
    ];

    for (const ev of eventsSeed) {
      db.prepare(`
        INSERT INTO events (
          id, creator_id, title, description, category, poster_url, venue_room_id, venue_text,
          starts_at, ends_at, reg_opens_at, reg_closes_at, capacity, registered_count, is_paid,
          eligibility, custom_questions, status, approver_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '{}', ?, ?, ?, ?)
      `).run(
        ev.id,
        ev.creator,
        ev.title,
        ev.desc,
        ev.category,
        ev.poster,
        ev.room,
        ev.venueText,
        ev.starts,
        ev.ends,
        ev.regOpens,
        ev.regCloses,
        ev.capacity,
        ev.isPaid,
        JSON.stringify(
          ev.id === 'evt-hack-2026'
            ? [{ id: 'track', label: 'Preferred Track (Systems / AI / Civic)', required: true }]
            : []
        ),
        ev.status,
        ev.approver,
        isoDaysOffset(-12)
      );
    }

    // Assign volunteer to Hackathon
    db.prepare('INSERT INTO event_volunteers (id, event_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      'evvol-1',
      'evt-hack-2026',
      'usr-stu-03',
      now
    );

    // Seed registrations for Hackathon (12 students including Aarav)
    for (let i = 0; i < 12; i++) {
      const stuId = studentIdsA[i];
      const ticketCode = generateEventTicketCode('evt-hack-2026', stuId, MASTER_KEY);
      db.prepare(`
        INSERT INTO event_registrations (id, event_id, user_id, status, answers, ticket_code, created_at)
        VALUES (?, 'evt-hack-2026', ?, 'REGISTERED', '{"track":"Systems"}', ?, ?)
      `).run(`ereg-hack-${i}`, stuId, ticketCode, isoDaysOffset(-3));
    }
    db.prepare('UPDATE events SET registered_count = 12 WHERE id = ?').run('evt-hack-2026');

    // Seed registrations for Robotics Clinic (4 of 5 seats filled — so 1 seat left, next goes waitlist!)
    for (let i = 2; i < 6; i++) {
      const stuId = studentIdsA[i];
      const ticketCode = generateEventTicketCode('evt-robotics-2026', stuId, MASTER_KEY);
      db.prepare(`
        INSERT INTO event_registrations (id, event_id, user_id, status, answers, ticket_code, created_at)
        VALUES (?, 'evt-robotics-2026', ?, 'REGISTERED', '{}', ?, ?)
      `).run(`ereg-rob-${i}`, stuId, ticketCode, isoDaysOffset(-2));
    }
    db.prepare('UPDATE events SET registered_count = 4 WHERE id = ?').run('evt-robotics-2026');

    // Seed Completed Career Summit registrations + check-ins + Certificates + Feedback
    for (let i = 0; i < 15; i++) {
      const stuId = studentIdsA[i];
      const checkedIn = i < 12;
      const ticketCode = generateEventTicketCode('evt-career-2026', stuId, MASTER_KEY);
      db.prepare(`
        INSERT INTO event_registrations (
          id, event_id, user_id, status, answers, ticket_code, checked_in_at, checked_in_by_id, created_at
        ) VALUES (?, 'evt-career-2026', ?, ?, '{}', ?, ?, ?, ?)
      `).run(
        `ereg-car-${i}`,
        stuId,
        checkedIn ? 'CHECKED_IN' : 'REGISTERED',
        ticketCode,
        checkedIn ? isoDaysOffset(-10, 10, 12) : null,
        checkedIn ? 'usr-fac-5' : null,
        isoDaysOffset(-15)
      );

      if (checkedIn) {
        const certNo = i === 0 ? 'CC-2026-CAR-0001' : `CC-2026-CAR-${String(i + 1).padStart(4, '0')}`;
        db.prepare(`
          INSERT INTO certificates (id, event_id, user_id, certificate_no, issued_at)
          VALUES (?, 'evt-career-2026', ?, ?, ?)
        `).run(`cert-car-${i}`, stuId, certNo, isoDaysOffset(-9));

        if (i < 6) {
          db.prepare(`
            INSERT INTO event_feedback (id, event_id, user_id, rating, comment, created_at)
            VALUES (?, 'evt-career-2026', ?, ?, ?, ?)
          `).run(
            `efbk-car-${i}`,
            stuId,
            i % 3 === 0 ? 5 : 4,
            i === 0
              ? 'Excellent deep dive into production distributed reliability and clear architecture walkthroughs.'
              : 'Well-organized event with practical Q&A.',
            isoDaysOffset(-9)
          );
        }
      }
    }
    db.prepare('UPDATE events SET registered_count = 15 WHERE id = ?').run('evt-career-2026');

    // 15. Leave Requests (1 pending, 1 approved)
    db.prepare(`
      INSERT INTO leave_requests (id, student_id, from_date, to_date, reason, attachment_name, status, created_at)
      VALUES ('lv-1', 'usr-stu-03', ?, ?, 'Representing university at National ICPC Regional Qualifiers', 'icpc-invitation.pdf', 'PENDING', ?)
    `).run(dateStrOffset(2), dateStrOffset(4), isoDaysOffset(-1));

    db.prepare(`
      INSERT INTO leave_requests (id, student_id, from_date, to_date, reason, attachment_name, status, reviewer_id, review_comment, created_at, reviewed_at)
      VALUES ('lv-2', 'usr-stu-01', ?, ?, 'Medical consultation at campus health center', 'medical-note.pdf', 'APPROVED', 'usr-fac-1', 'Approved — take care and review recorded slides.', ?, ?)
    `).run(dateStrOffset(-15), dateStrOffset(-15), isoDaysOffset(-16), isoDaysOffset(-15));

    // 16. Announcements + Read Receipts
    const anns = [
      {
        id: 'ann-1',
        author: 'usr-admin',
        title: 'Mid-Semester Examination Schedule & Attendance Cutoff Notice',
        body: 'Students must maintain at least 75% attendance across all enrolled courses prior to Mid-Semester exams. Please review your attendance projections and submit any pending medical leave requests before Friday 5:00 PM.',
        target: { scope: 'ALL', targetLabel: 'All Campus' },
        priority: 'URGENT',
        pinned: 1,
      },
      {
        id: 'ann-2',
        author: 'usr-fac-1',
        title: 'CS301 Algorithms: Dynamic Programming Lab Rubric Published',
        body: 'Unit 2 DP lecture notes and practice problems are now live in the Notes Library. Bring your laptops for the live timing benchmark in Systems Lab 201.',
        target: { scope: 'COURSE', targetId: 'crs-cs301', targetLabel: 'CS301 Algorithms' },
        priority: 'NORMAL',
        pinned: 0,
      },
      {
        id: 'ann-3',
        author: 'usr-admin',
        title: 'Campus Wi-Fi Upgrade & QR Attendance Projector Calibration',
        body: 'Turing Block lecture halls now run dedicated dual-band access points for instantaneous QR check-ins during peak class transitions.',
        target: { scope: 'DEPARTMENT', targetId: 'dept-cs', targetLabel: 'CSE Department' },
        priority: 'NORMAL',
        pinned: 0,
      },
    ];
    for (const a of anns) {
      db.prepare(`
        INSERT INTO announcements (id, author_id, title, body, target, priority, pinned, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(a.id, a.author, a.title, a.body, JSON.stringify(a.target), a.priority, a.pinned, isoDaysOffset(-2));
    }

    // Mark some reads so read-receipts dashboard is populated
    for (let i = 1; i < 18; i++) {
      db.prepare('INSERT INTO announcement_reads (id, announcement_id, user_id, read_at) VALUES (?, ?, ?, ?)').run(
        `aread-1-${i}`,
        'ann-1',
        studentIdsA[i],
        isoDaysOffset(-1)
      );
    }

    // 17. Notifications
    const seedNotifs = [
      { id: 'ntf-1', user: 'usr-stu-01', cat: 'ATTENDANCE', title: 'Attendance Shortage Alert: CS304', body: 'Your CS304 Computer Networks attendance is currently 62.5% (below the 75% threshold). Attend the next 3 classes to recover.', link: '/attendance' },
      { id: 'ntf-2', user: 'usr-stu-01', cat: 'EVENTS', title: 'Ticket Confirmed: Horizon Hack 2026', body: 'Your QR ticket is ready in My Tickets and cached for offline check-in.', link: '/events' },
      { id: 'ntf-3', user: 'usr-fac-1', cat: 'LEAVE', title: 'New Leave Request Pending Review', body: 'Vivaan Reddy submitted a leave request for National ICPC Regional Qualifiers.', link: '/leave' },
      { id: 'ntf-4', user: 'usr-admin', cat: 'EVENTS', title: 'Event Awaiting Approval', body: 'Solstice Acoustic Evening & Arts Showcase was submitted by Priya Nair for venue approval.', link: '/events' },
    ];
    for (const n of seedNotifs) {
      db.prepare(`
        INSERT INTO notifications (id, user_id, category, title, body, link, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(n.id, n.user, n.cat, n.title, n.body, n.link, isoDaysOffset(-1));
    }

    // 18. Initial Audit Log Entries
    const seedAudits = [
      { actor: 'usr-admin', action: 'EVENT_APPROVED', entity: 'Event', entityId: 'evt-hack-2026', after: { status: 'LIVE' } },
      { actor: 'usr-fac-1', action: 'LEAVE_APPROVED', entity: 'LeaveRequest', entityId: 'lv-2', after: { status: 'APPROVED' } },
      { actor: 'usr-admin', action: 'SETTINGS_UPDATED', entity: 'InstitutionSettings', entityId: 'default', after: { attendanceThreshold: 75, qrRotationSeconds: 20 } },
    ];
    seedAudits.forEach((au, idx) => {
      db.prepare(`
        INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, after_json, ip, created_at)
        VALUES (?, ?, ?, ?, ?, ?, '127.0.0.1', ?)
      `).run(`aud-seed-${idx + 1}`, au.actor, au.action, au.entity, au.entityId, JSON.stringify(au.after), isoDaysOffset(-1));
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

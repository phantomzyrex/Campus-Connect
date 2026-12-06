import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { createUserSchema, institutionSettingsSchema } from '../../shared/schemas.ts';
import { DEFAULT_NOTIFICATION_PREFS } from '../../shared/types.ts';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  authorize,
  getClientIp,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { type CsvImportEntity, validateCsvImport } from '../services/csv-validator.ts';
import { writeAuditLog } from '../services/notifications.ts';
import { runtimeCache } from '../services/runtime-cache.ts';

export const adminRouter = Router();

// Read-only catalog metadata accessible to any authenticated user (needed for dropdowns/filters)
adminRouter.get('/catalog', requireAuth, (_req, res) => {
  const db = getDb();
  const departments = db.prepare('SELECT * FROM departments ORDER BY code').all();
  const programs = db
    .prepare(
      `SELECT p.*, d.code AS department_code, d.name AS department_name
       FROM programs p JOIN departments d ON d.id = p.department_id ORDER BY p.code`
    )
    .all();
  const terms = db.prepare('SELECT * FROM terms ORDER BY is_active DESC, start_date DESC').all();
  const sections = db
    .prepare(
      `SELECT s.*, p.code AS program_code, p.name AS program_name
       FROM sections s JOIN programs p ON p.id = s.program_id ORDER BY s.name`
    )
    .all();
  const rooms = db.prepare('SELECT * FROM rooms ORDER BY building, name').all();
  const courses = db
    .prepare(
      `SELECT c.*, d.code AS department_code, t.name AS term_name
       FROM courses c
       JOIN departments d ON d.id = c.department_id
       JOIN terms t ON t.id = c.term_id
       ORDER BY c.code`
    )
    .all();
  const faculty = db
    .prepare(
      `SELECT u.id, u.name, u.email, fp.employee_id, fp.department_id
       FROM users u JOIN faculty_profiles fp ON fp.user_id = u.id
       WHERE u.role = 'FACULTY' AND u.is_active = 1 ORDER BY u.name`
    )
    .all();
  const holidays = db.prepare('SELECT * FROM holidays ORDER BY date ASC').all();

  res.json({ departments, programs, terms, sections, rooms, courses, faculty, holidays });
});

// ---- Admin CRUD for Academic Structure ----
adminRouter.post('/departments', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { code, name } = req.body as { code?: string; name?: string };
  if (!code?.trim() || !name?.trim()) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Department code and name are required');
    return;
  }
  const db = getDb();
  const id = createId('dept');
  try {
    db.prepare('INSERT INTO departments (id, code, name, created_at) VALUES (?, ?, ?, ?)').run(
      id,
      code.trim().toUpperCase(),
      name.trim(),
      new Date().toISOString()
    );
    writeAuditLog(db, { actorId: req.actor!.id, action: 'DEPARTMENT_CREATED', entity: 'Department', entityId: id, after: { code, name }, ip: getClientIp(req) });
    res.status(201).json({ id, code: code.trim().toUpperCase(), name: name.trim() });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Department code already exists');
  }
});

adminRouter.delete('/departments/:id', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

adminRouter.post('/programs', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { departmentId, code, name, semesters } = req.body as Record<string, unknown>;
  if (!departmentId || !code || !name) {
    sendError(res, 400, 'VALIDATION_ERROR', 'departmentId, code, and name are required');
    return;
  }
  const db = getDb();
  const id = createId('prog');
  try {
    db.prepare(
      'INSERT INTO programs (id, department_id, code, name, semesters, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, String(departmentId), String(code).trim().toUpperCase(), String(name).trim(), Number(semesters || 8), new Date().toISOString());
    res.status(201).json({ id });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Program code already exists');
  }
});

adminRouter.post('/terms', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { name, startDate, endDate, isActive } = req.body as Record<string, unknown>;
  if (!name || !startDate || !endDate) {
    sendError(res, 400, 'VALIDATION_ERROR', 'name, startDate, and endDate are required');
    return;
  }
  const db = getDb();
  const id = createId('term');
  if (isActive) {
    db.prepare('UPDATE terms SET is_active = 0').run();
  }
  db.prepare(
    'INSERT INTO terms (id, name, start_date, end_date, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, String(name).trim(), String(startDate), String(endDate), isActive ? 1 : 0, new Date().toISOString());
  res.status(201).json({ id });
});

adminRouter.post('/courses', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { termId, departmentId, code, name, credits, type } = req.body as Record<string, unknown>;
  if (!termId || !departmentId || !code || !name) {
    sendError(res, 400, 'VALIDATION_ERROR', 'termId, departmentId, code, and name are required');
    return;
  }
  const db = getDb();
  const id = createId('crs');
  const count = (db.prepare('SELECT COUNT(*) as c FROM courses').get() as { c: number }).c;
  try {
    db.prepare(`
      INSERT INTO courses (id, term_id, department_id, code, name, credits, type, color_index, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(termId),
      String(departmentId),
      String(code).trim().toUpperCase(),
      String(name).trim(),
      Number(credits || 4),
      String(type || 'CORE'),
      count % 6,
      new Date().toISOString()
    );
    res.status(201).json({ id });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Course code already exists in this term');
  }
});

adminRouter.post('/sections', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { programId, semester, name } = req.body as Record<string, unknown>;
  if (!programId || !name) {
    sendError(res, 400, 'VALIDATION_ERROR', 'programId and name are required');
    return;
  }
  const db = getDb();
  const id = createId('sec');
  try {
    db.prepare(
      'INSERT INTO sections (id, program_id, semester, name, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, String(programId), Number(semester || 1), String(name).trim(), new Date().toISOString());
    res.status(201).json({ id });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Section already exists');
  }
});

adminRouter.post('/rooms', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { name, building, capacity, lat, lng, radiusMeters } = req.body as Record<string, unknown>;
  if (!name || !building) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Room name and building are required');
    return;
  }
  const db = getDb();
  const id = createId('room');
  try {
    db.prepare(`
      INSERT INTO rooms (id, name, building, capacity, lat, lng, radius_meters, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(name).trim(),
      String(building).trim(),
      Number(capacity || 60),
      Number(lat ?? 12.9716),
      Number(lng ?? 77.5946),
      Number(radiusMeters || 120),
      new Date().toISOString()
    );
    res.status(201).json({ id });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Room name already exists');
  }
});

adminRouter.post('/holidays', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const { date, name, isWorkingDay } = req.body as Record<string, unknown>;
  if (!date || !name) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Holiday date and name are required');
    return;
  }
  const db = getDb();
  const id = createId('hol');
  try {
    db.prepare('INSERT INTO holidays (id, date, name, is_working_day, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      String(date),
      String(name).trim(),
      isWorkingDay ? 1 : 0,
      new Date().toISOString()
    );
    runtimeCache.invalidatePrefix('timetable:');
    res.status(201).json({ id });
  } catch {
    sendError(res, 409, 'DUPLICATE', 'Holiday already exists on that date');
  }
});

adminRouter.delete('/holidays/:id', requireAuth, authorize('admin:manage'), (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM holidays WHERE id = ?').run(req.params.id);
  runtimeCache.invalidatePrefix('timetable:');
  res.json({ ok: true });
});

// ---- User Management ----
adminRouter.get('/users', requireAuth, authorize('users:manage'), (req, res) => {
  const db = getDb();
  const role = req.query.role ? String(req.query.role) : '';
  const search = req.query.q ? String(req.query.q).trim().toLowerCase() : '';
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(100, Math.max(10, Number(req.query.limit || 25)));
  const offset = (page - 1) * limit;

  const whereParts: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (role && ['ADMIN', 'FACULTY', 'STUDENT'].includes(role)) {
    whereParts.push('u.role = ?');
    params.push(role);
  }
  if (search) {
    whereParts.push('(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(COALESCE(sp.roll_no, fp.employee_id, \'\')) LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  const whereSql = whereParts.join(' AND ');
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM users u
         LEFT JOIN student_profiles sp ON sp.user_id = u.id
         LEFT JOIN faculty_profiles fp ON fp.user_id = u.id
         WHERE ${whereSql}`
      )
      .get(...params) as { c: number }
  ).c;

  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.is_organizer, u.is_active, u.phone, u.created_at,
              sp.roll_no, sp.section_id, s.name AS section_name,
              fp.employee_id, fp.department_id, d.code AS department_code,
              (SELECT COUNT(*) FROM devices dv WHERE dv.user_id = u.id) AS device_count
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN sections s ON s.id = sp.section_id
       LEFT JOIN faculty_profiles fp ON fp.user_id = u.id
       LEFT JOIN departments d ON d.id = fp.department_id
       WHERE ${whereSql}
       ORDER BY u.role ASC, u.name ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  res.json({ users: rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});

adminRouter.post('/users', requireAuth, authorize('users:manage'), (req: AuthedRequest, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid user data', parsed.error.flatten());
    return;
  }

  const d = parsed.data;
  const db = getDb();
  const id = createId('usr');
  const now = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role, is_organizer, must_change_password, is_active, phone, notification_prefs, calendar_token, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)
    `).run(
      id,
      d.name,
      d.email.toLowerCase(),
      bcrypt.hashSync(d.password, 10),
      d.role,
      d.isOrganizer ? 1 : 0,
      d.phone || null,
      JSON.stringify(DEFAULT_NOTIFICATION_PREFS),
      `cal-tok-${id}`,
      now
    );

    if (d.role === 'STUDENT' && d.rollNo && d.programId && d.sectionId) {
      db.prepare(`
        INSERT INTO student_profiles (id, user_id, roll_no, program_id, section_id, admission_year)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(createId('sp'), id, d.rollNo, d.programId, d.sectionId, d.admissionYear || new Date().getFullYear());
    } else if (d.role === 'FACULTY' && d.employeeId && d.departmentId) {
      db.prepare(`
        INSERT INTO faculty_profiles (id, user_id, employee_id, department_id)
        VALUES (?, ?, ?, ?)
      `).run(createId('fp'), id, d.employeeId, d.departmentId);
    }

    writeAuditLog(db, {
      actorId: req.actor!.id,
      action: 'USER_CREATED',
      entity: 'User',
      entityId: id,
      after: { email: d.email, role: d.role, isOrganizer: d.isOrganizer },
      ip: getClientIp(req),
    });

    res.status(201).json({ id, email: d.email.toLowerCase() });
  } catch {
    sendError(res, 409, 'DUPLICATE_USER', 'A user with that email, roll number, or employee ID already exists');
  }
});

adminRouter.patch('/users/:id', requireAuth, authorize('users:manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, role, is_organizer, is_active FROM users WHERE id = ?')
    .get(req.params.id) as Record<string, unknown> | undefined;

  if (!existing) {
    sendError(res, 404, 'NOT_FOUND', 'User not found');
    return;
  }

  const { role, isOrganizer, isActive } = req.body as {
    role?: string;
    isOrganizer?: boolean;
    isActive?: boolean;
  };

  const nextRole = role && ['ADMIN', 'FACULTY', 'STUDENT'].includes(role) ? role : String(existing.role);
  const nextOrg = isOrganizer !== undefined ? (isOrganizer ? 1 : 0) : Number(existing.is_organizer);
  const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : Number(existing.is_active);

  db.prepare('UPDATE users SET role = ?, is_organizer = ?, is_active = ? WHERE id = ?').run(
    nextRole,
    nextOrg,
    nextActive,
    req.params.id
  );

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'USER_ROLE_OR_STATUS_CHANGED',
    entity: 'User',
    entityId: String(req.params.id),
    before: existing,
    after: { role: nextRole, isOrganizer: Boolean(nextOrg), isActive: Boolean(nextActive) },
    ip: getClientIp(req),
  });

  res.json({ ok: true });
});

// Admin reset user primary device binding
adminRouter.post('/devices/:userId/reset', requireAuth, authorize('users:manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const count = (
    db.prepare('SELECT COUNT(*) as c FROM devices WHERE user_id = ?').get(req.params.userId) as { c: number }
  ).c;
  db.prepare('DELETE FROM devices WHERE user_id = ?').run(req.params.userId);
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'DEVICE_BINDING_RESET',
    entity: 'User',
    entityId: String(req.params.userId),
    after: { removedDevices: count },
    ip: getClientIp(req),
  });
  res.json({ ok: true, removedDevices: count });
});

// Bulk CSV import with row-level validation report
adminRouter.post('/import/:entity', requireAuth, authorize('admin:manage'), (req: AuthedRequest, res) => {
  const entity = String(req.params.entity) as CsvImportEntity;
  if (!['users', 'courses', 'enrollments', 'assignments', 'timetable'].includes(entity)) {
    sendError(res, 400, 'INVALID_ENTITY', 'Unsupported import entity');
    return;
  }

  const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
  if (!csvText.trim()) {
    sendError(res, 400, 'EMPTY_CSV', 'Provide CSV content in the "csv" field');
    return;
  }

  const report = validateCsvImport(entity, csvText);
  const db = getDb();
  let importedCount = 0;
  const runtimeErrors = [...report.errors];
  const now = new Date().toISOString();

  if (entity === 'users') {
    const defaultProg = db.prepare('SELECT id FROM programs LIMIT 1').get() as { id: string } | undefined;
    const defaultSec = db.prepare('SELECT id FROM sections LIMIT 1').get() as { id: string } | undefined;
    const defaultDept = db.prepare('SELECT id FROM departments LIMIT 1').get() as { id: string } | undefined;
    const defaultPwdHash = bcrypt.hashSync('Welcome@123', 10);

    for (const row of report.validRows) {
      const uid = createId('usr');
      try {
        db.prepare(`
          INSERT INTO users (id, name, email, password_hash, role, is_organizer, must_change_password, is_active, notification_prefs, calendar_token, created_at)
          VALUES (?, ?, ?, ?, ?, 0, 1, 1, ?, ?, ?)
        `).run(
          uid,
          row.name,
          row.email.toLowerCase(),
          defaultPwdHash,
          row.role.toUpperCase(),
          JSON.stringify(DEFAULT_NOTIFICATION_PREFS),
          `cal-tok-${uid}`,
          now
        );
        if (row.role.toUpperCase() === 'STUDENT' && defaultProg && defaultSec) {
          const secRow = row.sectionName
            ? (db.prepare('SELECT id FROM sections WHERE name = ?').get(row.sectionName) as { id: string } | undefined)
            : undefined;
          db.prepare(
            'INSERT INTO student_profiles (id, user_id, roll_no, program_id, section_id, admission_year) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(createId('sp'), uid, row.rollNo, defaultProg.id, secRow?.id || defaultSec.id, Number(row.admissionYear || 2026));
        } else if (row.role.toUpperCase() === 'FACULTY' && defaultDept) {
          db.prepare('INSERT INTO faculty_profiles (id, user_id, employee_id, department_id) VALUES (?, ?, ?, ?)').run(
            createId('fp'),
            uid,
            row.employeeId,
            defaultDept.id
          );
        }
        importedCount++;
      } catch {
        runtimeErrors.push({ row: 0, field: 'email', message: `Skipped existing record: ${row.email}` });
      }
    }
  } else if (entity === 'courses') {
    const activeTerm = db.prepare('SELECT id FROM terms WHERE is_active = 1 LIMIT 1').get() as { id: string } | undefined;
    const defaultDept = db.prepare('SELECT id FROM departments LIMIT 1').get() as { id: string } | undefined;
    if (activeTerm && defaultDept) {
      for (const row of report.validRows) {
        try {
          db.prepare(`
            INSERT INTO courses (id, term_id, department_id, code, name, credits, type, color_index, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            createId('crs'),
            activeTerm.id,
            defaultDept.id,
            row.code.toUpperCase(),
            row.name,
            Number(row.credits),
            row.type || 'CORE',
            importedCount % 6,
            now
          );
          importedCount++;
        } catch {
          runtimeErrors.push({ row: 0, field: 'code', message: `Duplicate course code: ${row.code}` });
        }
      }
    }
  }

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'CSV_BULK_IMPORT',
    entity,
    entityId: 'bulk',
    after: { totalRows: report.totalRows, importedCount, errorCount: runtimeErrors.length },
    ip: getClientIp(req),
  });

  res.json({
    entity,
    totalRows: report.totalRows,
    importedCount,
    validCount: report.validRows.length,
    errors: runtimeErrors,
  });
});

// Institution Settings
adminRouter.get('/settings', requireAuth, (_req, res) => {
  const db = getDb();
  const s = db.prepare('SELECT * FROM institution_settings WHERE id = ?').get('default') as Record<string, unknown>;
  res.json({
    settings: {
      name: s.name,
      logoUrl: s.logo_url,
      timezone: s.timezone,
      attendanceThreshold: s.attendance_threshold,
      excusedCountsAsPresent: Boolean(s.excused_counts_as_present),
      qrRotationSeconds: s.qr_rotation_seconds,
      studentNotesRequireApproval: Boolean(s.student_notes_require_approval),
      maxUploadSizeMb: s.max_upload_size_mb,
    },
  });
});

adminRouter.put('/settings', requireAuth, authorize('settings:update'), (req: AuthedRequest, res) => {
  const parsed = institutionSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid settings', parsed.error.flatten());
    return;
  }
  const db = getDb();
  const before = db.prepare('SELECT * FROM institution_settings WHERE id = ?').get('default');
  const d = parsed.data;
  db.prepare(`
    UPDATE institution_settings
    SET name = ?, logo_url = ?, timezone = ?, attendance_threshold = ?,
        excused_counts_as_present = ?, qr_rotation_seconds = ?,
        student_notes_require_approval = ?, max_upload_size_mb = ?, updated_at = ?
    WHERE id = 'default'
  `).run(
    d.name,
    d.logoUrl ?? '/icon.svg',
    d.timezone,
    d.attendanceThreshold,
    d.excusedCountsAsPresent ? 1 : 0,
    d.qrRotationSeconds,
    d.studentNotesRequireApproval ? 1 : 0,
    d.maxUploadSizeMb,
    new Date().toISOString()
  );

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'SETTINGS_UPDATED',
    entity: 'InstitutionSettings',
    entityId: 'default',
    before,
    after: d,
    ip: getClientIp(req),
  });

  res.json({ settings: d });
});

// Audit Logs
adminRouter.get('/audit-logs', requireAuth, authorize('audit:read'), (req, res) => {
  const db = getDb();
  const action = req.query.action ? String(req.query.action) : '';
  const entity = req.query.entity ? String(req.query.entity) : '';
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 50)));

  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (action) {
    where.push('a.action LIKE ?');
    params.push(`%${action}%`);
  }
  if (entity) {
    where.push('a.entity = ?');
    params.push(entity);
  }

  const logs = db
    .prepare(
      `SELECT a.*, u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.created_at DESC
       LIMIT ?`
    )
    .all(...params, limit);

  res.json({ logs });
});

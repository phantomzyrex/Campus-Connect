import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser, UserRole } from '../../shared/types.ts';
import { DEFAULT_NOTIFICATION_PREFS } from '../../shared/types.ts';
import { getDb } from '../db/index.ts';
import { can, type PolicyAction, type PolicyActor, type PolicyResource } from '../policy/index.ts';

const ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || crypto.randomBytes(32).toString('hex');
const REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || crypto.randomBytes(32).toString('hex');
export const QR_MASTER_KEY =
  process.env.QR_MASTER_KEY || 'campusconnect-dev-qr-master-key-2026';

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  sid: string;
}

export interface AuthedRequest extends Request {
  actor?: PolicyActor;
  authUser?: AuthUser;
  sessionId?: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, ACCESS_SECRET, { expiresIn: '2h' });
}

export function signRefreshToken(payload: { sub: string; sid: string }): string {
  return jwt.sign(payload, REFRESH_SECRET, { expiresIn: '7d' });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, ACCESS_SECRET) as AccessTokenPayload;
}

export function verifyRefreshToken(token: string): { sub: string; sid: string } {
  return jwt.verify(token, REFRESH_SECRET) as { sub: string; sid: string };
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown
): Response {
  return res.status(status).json({
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  });
}

export function loadActorAndUser(
  db: DatabaseSync,
  userId: string
): { actor: PolicyActor; user: AuthUser } | null {
  const row = db
    .prepare(
      `SELECT id, name, email, role, is_organizer, must_change_password, is_active,
              phone, photo_key, notification_prefs, calendar_token
       FROM users WHERE id = ?`
    )
    .get(userId) as Record<string, unknown> | undefined;

  if (!row || !row.is_active) return null;

  let prefs = DEFAULT_NOTIFICATION_PREFS;
  try {
    prefs = { ...DEFAULT_NOTIFICATION_PREFS, ...JSON.parse(String(row.notification_prefs || '{}')) };
  } catch {
    prefs = DEFAULT_NOTIFICATION_PREFS;
  }

  let studentProfile: AuthUser['studentProfile'] = null;
  let facultyProfile: AuthUser['facultyProfile'] = null;
  let enrolledCourseIds: string[] = [];
  let teachingCourseIds: string[] = [];
  let teachingSectionIds: string[] = [];
  let volunteerEventIds: string[] = [];

  if (row.role === 'STUDENT') {
    const sp = db
      .prepare(
        `SELECT sp.id, sp.roll_no, sp.program_id, sp.section_id, sp.admission_year,
                p.name AS program_name, p.department_id, s.name AS section_name
         FROM student_profiles sp
         JOIN programs p ON p.id = sp.program_id
         JOIN sections s ON s.id = sp.section_id
         WHERE sp.user_id = ?`
      )
      .get(userId) as Record<string, unknown> | undefined;

    if (sp) {
      studentProfile = {
        id: String(sp.id),
        rollNo: String(sp.roll_no),
        programId: String(sp.program_id),
        programName: String(sp.program_name),
        sectionId: String(sp.section_id),
        sectionName: String(sp.section_name),
        departmentId: String(sp.department_id),
        admissionYear: Number(sp.admission_year),
      };
    }

    const enrs = db
      .prepare('SELECT DISTINCT course_id FROM enrollments WHERE student_id = ?')
      .all(userId) as Array<{ course_id: string }>;
    enrolledCourseIds = enrs.map((e) => e.course_id);
  } else if (row.role === 'FACULTY') {
    const fp = db
      .prepare(
        `SELECT fp.id, fp.employee_id, fp.department_id, d.name AS department_name
         FROM faculty_profiles fp
         JOIN departments d ON d.id = fp.department_id
         WHERE fp.user_id = ?`
      )
      .get(userId) as Record<string, unknown> | undefined;

    if (fp) {
      facultyProfile = {
        id: String(fp.id),
        employeeId: String(fp.employee_id),
        departmentId: String(fp.department_id),
        departmentName: String(fp.department_name),
      };
    }

    const asgs = db
      .prepare('SELECT DISTINCT course_id, section_id FROM course_assignments WHERE faculty_id = ?')
      .all(userId) as Array<{ course_id: string; section_id: string }>;
    teachingCourseIds = Array.from(new Set(asgs.map((a) => a.course_id)));
    teachingSectionIds = Array.from(new Set(asgs.map((a) => a.section_id)));
  }

  const vols = db
    .prepare('SELECT event_id FROM event_volunteers WHERE user_id = ?')
    .all(userId) as Array<{ event_id: string }>;
  volunteerEventIds = vols.map((v) => v.event_id);

  const user: AuthUser = {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    role: row.role as UserRole,
    isOrganizer: Boolean(row.is_organizer),
    mustChangePassword: Boolean(row.must_change_password),
    isActive: Boolean(row.is_active),
    phone: row.phone ? String(row.phone) : null,
    photoKey: row.photo_key ? String(row.photo_key) : null,
    notificationPrefs: prefs,
    calendarToken: String(row.calendar_token),
    studentProfile,
    facultyProfile,
  };

  const actor: PolicyActor = {
    id: user.id,
    role: user.role,
    isOrganizer: user.isOrganizer,
    isActive: user.isActive,
    enrolledCourseIds,
    teachingCourseIds,
    teachingSectionIds,
    sectionId: studentProfile?.sectionId ?? null,
    departmentId: studentProfile?.departmentId ?? facultyProfile?.departmentId ?? null,
    volunteerEventIds,
  };

  return { actor, user };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    sendError(res, 401, 'UNAUTHORIZED', 'Authentication required');
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = verifyAccessToken(token);
    const db = getDb();
    const sess = db
      .prepare('SELECT id, revoked_at FROM user_sessions WHERE id = ? AND user_id = ?')
      .get(decoded.sid, decoded.sub) as { id: string; revoked_at: string | null } | undefined;

    if (!sess || sess.revoked_at) {
      sendError(res, 401, 'SESSION_REVOKED', 'Session has expired or been revoked');
      return;
    }

    const loaded = loadActorAndUser(db, decoded.sub);
    if (!loaded) {
      sendError(res, 401, 'ACCOUNT_INACTIVE', 'Account is inactive or not found');
      return;
    }

    req.actor = loaded.actor;
    req.authUser = loaded.user;
    req.sessionId = decoded.sid;
    next();
  } catch {
    sendError(res, 401, 'INVALID_TOKEN', 'Invalid or expired access token');
  }
}

export function authorize(
  action: PolicyAction,
  resolveResource?: (req: AuthedRequest) => PolicyResource
) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const resource = resolveResource ? resolveResource(req) : {};
    if (!can(req.actor, action, resource)) {
      sendError(res, 403, 'FORBIDDEN', 'You do not have permission to perform this action');
      return;
    }
    next();
  };
}

export function verifyCookieCsrf(req: Request, res: Response, next: NextFunction): void {
  const xrw = req.headers['x-requested-with'];
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;

  if (xrw === 'CampusConnect' || xrw === 'XMLHttpRequest') {
    next();
    return;
  }

  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host || originHost.startsWith('localhost:')) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }

  // Allow same-origin requests without Origin header in non-browser API tests
  if (!origin) {
    next();
    return;
  }

  sendError(res, 403, 'CSRF_REJECTED', 'Cross-site request rejected');
}

export function setRefreshCookie(res: Response, token: string): void {
  const isHttps = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
  res.cookie('cc_refresh', token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    path: '/api/auth',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie('cc_refresh', { path: '/api/auth' });
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

export function getIpPrefix(ip: string): string {
  const clean = ip.replace('::ffff:', '');
  const parts = clean.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}`;
  return clean.slice(0, 16);
}

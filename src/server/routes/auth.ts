import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  updateProfileSchema,
} from '../../shared/schemas.ts';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  clearRefreshCookie,
  getClientIp,
  hashToken,
  loadActorAndUser,
  QR_MASTER_KEY,
  requireAuth,
  sendError,
  setRefreshCookie,
  signAccessToken,
  signRefreshToken,
  verifyCookieCsrf,
  verifyRefreshToken,
} from '../middleware/auth.ts';
import { writeAuditLog } from '../services/notifications.ts';
import { hashDeviceFingerprint } from '../services/qr.ts';
import { runtimeCache } from '../services/runtime-cache.ts';

export const authRouter = Router();

authRouter.post('/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid login payload', parsed.error.flatten());
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const ip = getClientIp(req);
  const lockKey = `${email}:${ip}`;
  const lock = runtimeCache.checkLoginLock(lockKey);
  if (lock.locked) {
    sendError(
      res,
      429,
      'LOGIN_LOCKED',
      `Too many failed attempts. Please try again in ${lock.retryAfterSec} seconds.`
    );
    return;
  }

  const db = getDb();
  const userRow = db
    .prepare('SELECT id, email, password_hash, role, is_active FROM users WHERE LOWER(email) = ?')
    .get(email) as
    | { id: string; email: string; password_hash: string; role: string; is_active: number }
    | undefined;

  if (!userRow || !userRow.is_active || !bcrypt.compareSync(parsed.data.password, userRow.password_hash)) {
    runtimeCache.recordLoginFailure(lockKey);
    sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    return;
  }

  runtimeCache.clearLoginFailures(lockKey);

  const sessionId = createId('sess');
  const refreshToken = signRefreshToken({ sub: userRow.id, sid: sessionId });
  const accessToken = signAccessToken({
    sub: userRow.id,
    role: userRow.role as 'ADMIN' | 'FACULTY' | 'STUDENT',
    sid: sessionId,
  });

  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO user_sessions (id, user_id, refresh_token_hash, user_agent, ip, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    sessionId,
    userRow.id,
    hashToken(refreshToken),
    req.headers['user-agent']?.slice(0, 180) || 'Browser',
    ip,
    expiresAt,
    now
  );

  // Touch device last_seen_at if fingerprint matches
  if (parsed.data.deviceFingerprint) {
    const fpHash = hashDeviceFingerprint(parsed.data.deviceFingerprint, QR_MASTER_KEY);
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE user_id = ? AND fingerprint_hash = ?').run(
      now,
      userRow.id,
      fpHash
    );
  }

  setRefreshCookie(res, refreshToken);
  const loaded = loadActorAndUser(db, userRow.id);

  res.json({
    accessToken,
    user: loaded?.user,
    sessionId,
  });
});

authRouter.post('/auth/refresh', verifyCookieCsrf, (req, res) => {
  const token = req.cookies?.cc_refresh as string | undefined;
  if (!token) {
    if (req.query.silent === '1') {
      res.json({ authenticated: false });
      return;
    }
    sendError(res, 401, 'NO_REFRESH_TOKEN', 'Refresh session not found');
    return;
  }

  try {
    const decoded = verifyRefreshToken(token);
    const db = getDb();
    const sess = db
      .prepare('SELECT id, user_id, refresh_token_hash, revoked_at, expires_at FROM user_sessions WHERE id = ?')
      .get(decoded.sid) as
      | { id: string; user_id: string; refresh_token_hash: string; revoked_at: string | null; expires_at: string }
      | undefined;

    if (!sess || sess.revoked_at || sess.refresh_token_hash !== hashToken(token) || sess.expires_at < new Date().toISOString()) {
      clearRefreshCookie(res);
      sendError(res, 401, 'INVALID_REFRESH', 'Refresh session is invalid or expired');
      return;
    }

    const loaded = loadActorAndUser(db, sess.user_id);
    if (!loaded) {
      clearRefreshCookie(res);
      sendError(res, 401, 'ACCOUNT_INACTIVE', 'Account is inactive');
      return;
    }

    // Refresh token rotation
    const nextRefresh = signRefreshToken({ sub: loaded.user.id, sid: sess.id });
    const nextAccess = signAccessToken({ sub: loaded.user.id, role: loaded.user.role, sid: sess.id });
    db.prepare('UPDATE user_sessions SET refresh_token_hash = ? WHERE id = ?').run(
      hashToken(nextRefresh),
      sess.id
    );

    setRefreshCookie(res, nextRefresh);
    res.json({ accessToken: nextAccess, user: loaded.user, sessionId: sess.id });
  } catch {
    clearRefreshCookie(res);
    sendError(res, 401, 'INVALID_REFRESH', 'Refresh session is invalid');
  }
});

authRouter.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  if (req.sessionId) {
    db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      req.sessionId
    );
  }
  clearRefreshCookie(res);
  res.json({ ok: true });
});

authRouter.post('/auth/forgot', (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Valid email required');
    return;
  }
  const db = getDb();
  const user = db
    .prepare('SELECT id, email FROM users WHERE LOWER(email) = ?')
    .get(parsed.data.email.toLowerCase()) as { id: string; email: string } | undefined;

  let devResetToken: string | undefined;
  if (user) {
    const rawToken = crypto.randomBytes(20).toString('hex');
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    db.prepare(`
      INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(createId('rst'), user.id, hashToken(rawToken), expiresAt, new Date().toISOString());
    if (process.env.NODE_ENV !== 'production') {
      devResetToken = rawToken;
    }
  }

  // Constant generic message prevents account enumeration
  res.json({
    ok: true,
    message: 'If an account matches that email, a password reset link has been dispatched.',
    ...(devResetToken ? { devPreviewResetToken: devResetToken } : {}),
  });
});

authRouter.post('/auth/reset', (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid reset request', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?')
    .get(hashToken(parsed.data.token)) as
    | { id: string; user_id: string; expires_at: string; used_at: string | null }
    | undefined;

  if (!row || row.used_at || row.expires_at < new Date().toISOString()) {
    sendError(res, 400, 'INVALID_RESET_TOKEN', 'Reset token is invalid or has expired');
    return;
  }

  const nextHash = bcrypt.hashSync(parsed.data.newPassword, 10);
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    nextHash,
    row.user_id
  );
  db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, row.id);
  db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ?').run(now, row.user_id);

  res.json({ ok: true, message: 'Password updated. Please sign in again.' });
});

authRouter.post('/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid password payload', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get(req.actor!.id) as { password_hash: string } | undefined;

  if (!row || !bcrypt.compareSync(parsed.data.currentPassword, row.password_hash)) {
    sendError(res, 400, 'WRONG_PASSWORD', 'Current password is incorrect');
    return;
  }

  const nextHash = bcrypt.hashSync(parsed.data.newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(
    nextHash,
    req.actor!.id
  );
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'PASSWORD_CHANGED',
    entity: 'User',
    entityId: req.actor!.id,
    ip: getClientIp(req),
  });

  res.json({ ok: true });
});

authRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const settings = db.prepare('SELECT * FROM institution_settings WHERE id = ?').get('default') as
    | Record<string, unknown>
    | undefined;
  res.json({
    user: req.authUser,
    settings: settings
      ? {
          name: settings.name,
          logoUrl: settings.logo_url,
          timezone: settings.timezone,
          attendanceThreshold: settings.attendance_threshold,
          excusedCountsAsPresent: Boolean(settings.excused_counts_as_present),
          qrRotationSeconds: settings.qr_rotation_seconds,
          studentNotesRequireApproval: Boolean(settings.student_notes_require_approval),
          maxUploadSizeMb: settings.max_upload_size_mb,
        }
      : null,
  });
});

authRouter.patch('/me/profile', requireAuth, (req: AuthedRequest, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid profile data', parsed.error.flatten());
    return;
  }
  const db = getDb();
  const current = db
    .prepare('SELECT name, phone, notification_prefs FROM users WHERE id = ?')
    .get(req.actor!.id) as { name: string; phone: string | null; notification_prefs: string };

  const nextName = parsed.data.name ?? current.name;
  const nextPhone = parsed.data.phone !== undefined ? parsed.data.phone : current.phone;
  const nextPrefs = parsed.data.notificationPrefs
    ? JSON.stringify(parsed.data.notificationPrefs)
    : current.notification_prefs;

  db.prepare('UPDATE users SET name = ?, phone = ?, notification_prefs = ? WHERE id = ?').run(
    nextName,
    nextPhone,
    nextPrefs,
    req.actor!.id
  );

  const loaded = loadActorAndUser(db, req.actor!.id);
  res.json({ user: loaded?.user });
});

authRouter.get('/me/devices', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const devices = db
    .prepare(
      `SELECT id, label, is_primary, created_at, last_seen_at
       FROM devices WHERE user_id = ? ORDER BY is_primary DESC, last_seen_at DESC`
    )
    .all(req.actor!.id);
  res.json({ devices });
});

authRouter.delete('/me/devices/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const dev = db
    .prepare('SELECT id, user_id FROM devices WHERE id = ?')
    .get(req.params.id) as { id: string; user_id: string } | undefined;

  if (!dev || dev.user_id !== req.actor!.id) {
    sendError(res, 404, 'NOT_FOUND', 'Device not found');
    return;
  }

  db.prepare('DELETE FROM devices WHERE id = ?').run(dev.id);
  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: 'DEVICE_REMOVED',
    entity: 'Device',
    entityId: dev.id,
    ip: getClientIp(req),
  });
  res.json({ ok: true });
});

authRouter.get('/me/sessions', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const sessions = db
    .prepare(
      `SELECT id, user_agent, ip, expires_at, created_at
       FROM user_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`
    )
    .all(req.actor!.id, new Date().toISOString()) as Array<Record<string, unknown>>;

  res.json({
    sessions: sessions.map((s) => ({
      ...s,
      isCurrent: s.id === req.sessionId,
    })),
  });
});

authRouter.delete('/me/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const sess = db
    .prepare('SELECT id, user_id FROM user_sessions WHERE id = ?')
    .get(req.params.id) as { id: string; user_id: string } | undefined;

  if (!sess || sess.user_id !== req.actor!.id) {
    sendError(res, 404, 'NOT_FOUND', 'Session not found');
    return;
  }

  db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    sess.id
  );
  res.json({ ok: true });
});

// Privacy: Self data export (GDPR-style portability)
authRouter.get('/me/export', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const uid = req.actor!.id;
  const attendance = db
    .prepare(
      `SELECT ar.id, ar.status, ar.method, ar.checked_in_at, ar.geo_passed, ar.distance_meters,
              s.date, c.code AS course_code, c.name AS course_name
       FROM attendance_records ar
       JOIN attendance_sessions s ON s.id = ar.session_id
       JOIN courses c ON c.id = s.course_id
       WHERE ar.student_id = ? ORDER BY s.date DESC`
    )
    .all(uid);
  const registrations = db
    .prepare(
      `SELECT er.id, er.status, er.ticket_code, er.checked_in_at, e.title, e.starts_at
       FROM event_registrations er JOIN events e ON e.id = er.event_id
       WHERE er.user_id = ?`
    )
    .all(uid);
  const notes = db
    .prepare('SELECT id, title, description, status, downloads, created_at FROM notes WHERE uploader_id = ?')
    .all(uid);
  const devices = db
    .prepare('SELECT id, label, is_primary, created_at, last_seen_at FROM devices WHERE user_id = ?')
    .all(uid);

  writeAuditLog(db, {
    actorId: uid,
    action: 'PERSONAL_DATA_EXPORTED',
    entity: 'User',
    entityId: uid,
    ip: getClientIp(req),
  });

  res.json({
    exportedAt: new Date().toISOString(),
    privacyNotice: 'Raw GPS coordinates are never stored; only geofence pass/fail and distance are retained.',
    profile: req.authUser,
    devices,
    attendance,
    eventRegistrations: registrations,
    uploadedNotes: notes,
  });
});

authRouter.post('/me/deactivate', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const uid = req.actor!.id;
  if (req.actor!.role === 'ADMIN') {
    sendError(res, 400, 'ADMIN_CANNOT_SELF_DEACTIVATE', 'Admin accounts must be deactivated by another administrator.');
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(uid);
  db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ?').run(now, uid);
  writeAuditLog(db, {
    actorId: uid,
    action: 'ACCOUNT_DEACTIVATED',
    entity: 'User',
    entityId: uid,
    ip: getClientIp(req),
  });
  clearRefreshCookie(res);
  res.json({ ok: true });
});

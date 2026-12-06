import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { createNoteSchema } from '../../shared/schemas.ts';
import { ALLOWED_NOTE_EXTENSIONS, ALLOWED_NOTE_MIME_TYPES } from '../../shared/types.ts';
import { getDb } from '../db/index.ts';
import { createId } from '../db/seed.ts';
import {
  type AuthedRequest,
  getClientIp,
  QR_MASTER_KEY,
  requireAuth,
  sendError,
} from '../middleware/auth.ts';
import { can } from '../policy/index.ts';
import { dispatchNotifications, writeAuditLog } from '../services/notifications.ts';

export const notesRouter = Router();

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.UPLOAD_MAX_MB || 15) * 1024 * 1024 },
});

function sanitizeFilename(name: string): string {
  return path
    .basename(name)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
}

/**
 * Validates file extension, declared MIME type, and leading magic bytes server-side.
 */
function validateUploadedFile(file: Express.Multer.File, maxMb: number): { ok: true } | { ok: false; reason: string } {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!ALLOWED_NOTE_EXTENSIONS.includes(ext as (typeof ALLOWED_NOTE_EXTENSIONS)[number])) {
    return { ok: false, reason: `Unsupported file extension "${ext}". Allowed: ${ALLOWED_NOTE_EXTENSIONS.join(', ')}` };
  }
  if (!ALLOWED_NOTE_MIME_TYPES.includes(file.mimetype as (typeof ALLOWED_NOTE_MIME_TYPES)[number])) {
    return { ok: false, reason: `Unsupported MIME type "${file.mimetype}"` };
  }
  if (file.size > maxMb * 1024 * 1024) {
    return { ok: false, reason: `File exceeds maximum allowed size of ${maxMb} MB` };
  }

  // Magic-byte signature validation for binary formats
  const head = file.buffer.subarray(0, 8);
  if (ext === '.pdf' && !head.subarray(0, 4).equals(Buffer.from('%PDF'))) {
    return { ok: false, reason: 'File contents do not match a valid PDF header (%PDF)' };
  }
  if (ext === '.png' && !(head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47)) {
    return { ok: false, reason: 'File contents do not match a valid PNG signature' };
  }
  if ((ext === '.jpg' || ext === '.jpeg') && !(head[0] === 0xff && head[1] === 0xd8)) {
    return { ok: false, reason: 'File contents do not match a valid JPEG signature' };
  }
  if ((ext === '.zip' || ext === '.docx' || ext === '.pptx') && !(head[0] === 0x50 && head[1] === 0x4b)) {
    return { ok: false, reason: 'File contents do not match a valid ZIP/Office archive signature' };
  }

  return { ok: true };
}

function resolveSafeUploadPath(fileKey: string): string | null {
  const safeBase = path.basename(fileKey);
  const resolved = path.resolve(UPLOADS_DIR, safeBase);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return null;
  return resolved;
}

function signDownloadToken(noteId: string, fileKey: string, expMs: number): string {
  const sig = crypto
    .createHmac('sha256', QR_MASTER_KEY)
    .update(`dl:${noteId}:${fileKey}:${expMs}`)
    .digest('hex')
    .slice(0, 32);
  return `${expMs}.${sig}`;
}

function verifyDownloadToken(noteId: string, fileKey: string, token: string): boolean {
  const [expStr, sig] = token.split('.');
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || Date.now() > expMs || !sig) return false;
  const expected = signDownloadToken(noteId, fileKey, expMs).split('.')[1];
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Get note folders for a course
notesRouter.get('/courses/:id/folders', requireAuth, (req: AuthedRequest, res) => {
  const courseId = String(req.params.id);
  if (!can(req.actor, 'notes:read-course', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'You are not enrolled in this course');
    return;
  }
  const db = getDb();
  const folders = db
    .prepare('SELECT * FROM note_folders WHERE course_id = ? ORDER BY sort_order ASC, title ASC')
    .all(courseId);
  res.json({ folders });
});

notesRouter.post('/courses/:id/folders', requireAuth, (req: AuthedRequest, res) => {
  const courseId = String(req.params.id);
  if (!can(req.actor, 'notes:moderate', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'Only course faculty or admin can create topic folders');
    return;
  }
  const title = String(req.body?.title || '').trim();
  if (title.length < 2) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Folder title is required');
    return;
  }
  const db = getDb();
  const id = createId('fld');
  db.prepare('INSERT INTO note_folders (id, course_id, title, sort_order, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    courseId,
    title,
    Number(req.body?.order || 10),
    new Date().toISOString()
  );
  res.status(201).json({ id, courseId, title });
});

// List notes across a course or all accessible courses
notesRouter.get('/courses/:id/notes', requireAuth, (req: AuthedRequest, res) => {
  const courseId = String(req.params.id);
  if (courseId !== 'all' && !can(req.actor, 'notes:read-course', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'Only enrolled students, course faculty, or admins can view course notes');
    return;
  }

  const db = getDb();
  const actor = req.actor!;
  const q = req.query.q ? String(req.query.q).trim().toLowerCase() : '';
  const folderId = req.query.folderId ? String(req.query.folderId) : '';
  const tag = req.query.tag ? String(req.query.tag).trim().toLowerCase() : '';
  const sort = String(req.query.sort || 'newest');
  const bookmarkedOnly = req.query.bookmarked === '1';

  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (courseId !== 'all') {
    where.push('n.course_id = ?');
    params.push(courseId);
  } else if (actor.role === 'STUDENT') {
    const enrolled = actor.enrolledCourseIds || [];
    if (enrolled.length > 0) {
      where.push(`(n.course_id IN (${enrolled.map(() => '?').join(',')}) OR n.is_public_department = 1)`);
      params.push(...enrolled);
    } else {
      where.push('n.is_public_department = 1');
    }
  } else if (actor.role === 'FACULTY') {
    const teaching = actor.teachingCourseIds || [];
    if (teaching.length > 0) {
      where.push(`(n.course_id IN (${teaching.map(() => '?').join(',')}) OR n.is_public_department = 1)`);
      params.push(...teaching);
    }
  }

  // Students only see PUBLISHED notes (or their own PENDING uploads)
  if (actor.role === 'STUDENT') {
    where.push(`(n.status = 'PUBLISHED' OR n.uploader_id = ?)`);
    params.push(actor.id);
  }

  if (folderId) {
    where.push('n.folder_id = ?');
    params.push(folderId);
  }
  if (q) {
    where.push(
      '(LOWER(n.title) LIKE ? OR LOWER(n.description) LIKE ? OR LOWER(n.tags) LIKE ? OR LOWER(COALESCE(n.original_filename, \'\')) LIKE ?)'
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (tag) {
    where.push('LOWER(n.tags) LIKE ?');
    params.push(`%${tag}%`);
  }
  if (bookmarkedOnly) {
    where.push('EXISTS (SELECT 1 FROM note_bookmarks nb WHERE nb.note_id = n.id AND nb.user_id = ?)');
    params.push(actor.id);
  }

  const orderSql =
    sort === 'downloads'
      ? 'n.downloads DESC, n.created_at DESC'
      : sort === 'top'
      ? 'vote_count DESC, n.downloads DESC'
      : 'n.created_at DESC';

  const rows = db
    .prepare(
      `SELECT n.*, c.code AS course_code, c.name AS course_name, u.name AS uploader_name, u.role AS uploader_role,
              f.title AS folder_title,
              (SELECT COUNT(*) FROM note_votes nv WHERE nv.note_id = n.id) AS vote_count,
              (SELECT COUNT(*) FROM note_comments nc WHERE nc.note_id = n.id) AS comment_count,
              EXISTS(SELECT 1 FROM note_votes nv WHERE nv.note_id = n.id AND nv.user_id = ?) AS user_voted,
              EXISTS(SELECT 1 FROM note_bookmarks nb WHERE nb.note_id = n.id AND nb.user_id = ?) AS user_bookmarked
       FROM notes n
       JOIN courses c ON c.id = n.course_id
       JOIN users u ON u.id = n.uploader_id
       LEFT JOIN note_folders f ON f.id = n.folder_id
       WHERE ${where.join(' AND ')}
       ORDER BY ${orderSql}`
    )
    .all(actor.id, actor.id, ...params) as Array<Record<string, unknown>>;

  res.json({
    notes: rows.map((r) => ({
      ...r,
      tags: JSON.parse(String(r.tags || '[]')),
      isPublicDepartment: Boolean(r.is_public_department),
      userVoted: Boolean(r.user_voted),
      userBookmarked: Boolean(r.user_bookmarked),
    })),
  });
});

// Upload a new note (supports multipart file upload OR external link)
notesRouter.post('/courses/:id/notes', requireAuth, upload.single('file'), (req: AuthedRequest, res) => {
  const courseId = String(req.params.id);
  if (!can(req.actor, 'notes:upload', { courseId })) {
    sendError(res, 403, 'FORBIDDEN', 'You cannot upload notes to a course you are not enrolled in or teaching');
    return;
  }

  const rawTags = req.body.tags
    ? Array.isArray(req.body.tags)
      ? req.body.tags
      : String(req.body.tags)
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
    : [];

  const parsed = createNoteSchema.safeParse({
    folderId: req.body.folderId || null,
    title: req.body.title,
    description: req.body.description || '',
    tags: rawTags,
    externalUrl: req.body.externalUrl || '',
    isPublicDepartment:
      (req.body.isPublicDepartment === 'true' || req.body.isPublicDepartment === true) &&
      req.actor!.role !== 'STUDENT',
  });

  if (!parsed.success) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Invalid note fields', parsed.error.flatten());
    return;
  }

  const db = getDb();
  const settings = db
    .prepare('SELECT student_notes_require_approval, max_upload_size_mb FROM institution_settings WHERE id = ?')
    .get('default') as { student_notes_require_approval: number; max_upload_size_mb: number } | undefined;

  const maxMb = settings?.max_upload_size_mb ?? 15;
  const requireApproval = Boolean(settings?.student_notes_require_approval ?? 1);

  let fileKey: string | null = null;
  let originalFilename: string | null = null;
  let mimeType: string | null = null;
  let sizeBytes = 0;

  if (req.file) {
    const check = validateUploadedFile(req.file, maxMb);
    if (!check.ok) {
      sendError(res, 400, 'INVALID_FILE', check.reason);
      return;
    }

    // Quota check (100 MB per student)
    const used = (
      db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS s FROM notes WHERE uploader_id = ?').get(req.actor!.id) as {
        s: number;
      }
    ).s;
    if (req.actor!.role === 'STUDENT' && used + req.file.size > 100 * 1024 * 1024) {
      sendError(res, 400, 'QUOTA_EXCEEDED', 'Storage quota exceeded (100 MB per student)');
      return;
    }

    originalFilename = sanitizeFilename(req.file.originalname);
    const ext = path.extname(originalFilename).toLowerCase();
    fileKey = `${crypto.randomUUID()}${ext}`;
    mimeType = req.file.mimetype;
    sizeBytes = req.file.size;

    const targetPath = resolveSafeUploadPath(fileKey);
    if (!targetPath) {
      sendError(res, 400, 'INVALID_PATH', 'Invalid upload key');
      return;
    }
    fs.writeFileSync(targetPath, req.file.buffer);
  } else if (!parsed.data.externalUrl) {
    sendError(res, 400, 'FILE_OR_LINK_REQUIRED', 'Attach a study file or provide an external resource URL');
    return;
  }

  const status = req.actor!.role === 'STUDENT' && requireApproval ? 'PENDING' : 'PUBLISHED';
  const noteId = createId('note');
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO notes (
      id, course_id, folder_id, uploader_id, title, description, tags,
      file_key, original_filename, mime_type, size_bytes, external_url,
      is_public_department, status, version, downloads, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)
  `).run(
    noteId,
    courseId,
    parsed.data.folderId || null,
    req.actor!.id,
    parsed.data.title,
    parsed.data.description,
    JSON.stringify(parsed.data.tags),
    fileKey,
    originalFilename,
    mimeType,
    sizeBytes,
    parsed.data.externalUrl || null,
    parsed.data.isPublicDepartment ? 1 : 0,
    status,
    now,
    now
  );

  if (fileKey && originalFilename && mimeType) {
    db.prepare(`
      INSERT INTO note_versions (id, note_id, file_key, original_filename, mime_type, size_bytes, version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(createId('nv'), noteId, fileKey, originalFilename, mimeType, sizeBytes, now);
  }

  res.status(201).json({
    id: noteId,
    status,
    message:
      status === 'PENDING'
        ? 'Note uploaded and queued for faculty moderation.'
        : 'Note published to the course library.',
  });
});

// Get single note detail + versions + threaded comments (IDOR & unapproved note protected!)
notesRouter.get('/notes/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const note = db
    .prepare(
      `SELECT n.*, c.code AS course_code, c.name AS course_name, u.name AS uploader_name, u.role AS uploader_role,
              (SELECT COUNT(*) FROM note_votes nv WHERE nv.note_id = n.id) AS vote_count,
              EXISTS(SELECT 1 FROM note_votes nv WHERE nv.note_id = n.id AND nv.user_id = ?) AS user_voted,
              EXISTS(SELECT 1 FROM note_bookmarks nb WHERE nb.note_id = n.id AND nb.user_id = ?) AS user_bookmarked
       FROM notes n
       JOIN courses c ON c.id = n.course_id
       JOIN users u ON u.id = n.uploader_id
       WHERE n.id = ?`
    )
    .get(req.actor!.id, req.actor!.id, req.params.id) as Record<string, unknown> | undefined;

  if (!note) {
    sendError(res, 404, 'NOT_FOUND', 'Note not found');
    return;
  }

  const allowed = can(req.actor, 'notes:read-note', {
    courseId: String(note.course_id),
    ownerId: String(note.uploader_id),
    noteStatus: String(note.status),
    isPublicDepartment: Boolean(note.is_public_department),
  });
  if (!allowed) {
    sendError(res, 403, 'FORBIDDEN', 'You do not have permission to access this note');
    return;
  }

  const versions =
    req.actor!.role !== 'STUDENT' || String(note.uploader_id) === req.actor!.id
      ? db.prepare('SELECT * FROM note_versions WHERE note_id = ? ORDER BY version DESC').all(String(note.id))
      : [];

  const comments = db
    .prepare(
      `SELECT nc.*, u.name AS user_name, u.role AS user_role
       FROM note_comments nc JOIN users u ON u.id = nc.user_id
       WHERE nc.note_id = ? ORDER BY nc.created_at ASC`
    )
    .all(String(note.id));

  res.json({
    note: {
      ...note,
      tags: JSON.parse(String(note.tags || '[]')),
      isPublicDepartment: Boolean(note.is_public_department),
      userVoted: Boolean(note.user_voted),
      userBookmarked: Boolean(note.user_bookmarked),
    },
    versions,
    comments,
  });
});

// Upload a new version of an existing note (keeps previous versions accessible to uploader & faculty)
notesRouter.post('/notes/:id/versions', requireAuth, upload.single('file'), (req: AuthedRequest, res) => {
  const db = getDb();
  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!note) {
    sendError(res, 404, 'NOT_FOUND', 'Note not found');
    return;
  }
  if (!can(req.actor, 'notes:edit', { ownerId: String(note.uploader_id), courseId: String(note.course_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to upload a new version');
    return;
  }
  if (!req.file) {
    sendError(res, 400, 'FILE_REQUIRED', 'Attach a file for the new version');
    return;
  }

  const check = validateUploadedFile(req.file, 15);
  if (!check.ok) {
    sendError(res, 400, 'INVALID_FILE', check.reason);
    return;
  }

  const originalFilename = sanitizeFilename(req.file.originalname);
  const ext = path.extname(originalFilename).toLowerCase();
  const fileKey = `${crypto.randomUUID()}${ext}`;
  const targetPath = resolveSafeUploadPath(fileKey);
  if (!targetPath) {
    sendError(res, 400, 'INVALID_PATH', 'Invalid path');
    return;
  }
  fs.writeFileSync(targetPath, req.file.buffer);

  const nextVersion = Number(note.version) + 1;
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE notes
    SET file_key = ?, original_filename = ?, mime_type = ?, size_bytes = ?, version = ?, updated_at = ?
    WHERE id = ?
  `).run(fileKey, originalFilename, req.file.mimetype, req.file.size, nextVersion, now, String(note.id));

  db.prepare(`
    INSERT INTO note_versions (id, note_id, file_key, original_filename, mime_type, size_bytes, version, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(createId('nv'), String(note.id), fileKey, originalFilename, req.file.mimetype, req.file.size, nextVersion, now);

  res.status(201).json({ ok: true, version: nextVersion, fileKey });
});

// Issue short-lived signed download/preview URL (simulates S3/MinIO presigned GET URL with real expiry + HMAC)
notesRouter.get('/notes/:id/download', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!note) {
    sendError(res, 404, 'NOT_FOUND', 'Note not found');
    return;
  }

  const allowed = can(req.actor, 'notes:read-note', {
    courseId: String(note.course_id),
    ownerId: String(note.uploader_id),
    noteStatus: String(note.status),
    isPublicDepartment: Boolean(note.is_public_department),
  });
  if (!allowed) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to access this file');
    return;
  }

  if (!note.file_key) {
    res.json({ externalUrl: note.external_url });
    return;
  }

  const expMs = Date.now() + 5 * 60_000; // 5-minute presigned URL
  const sig = signDownloadToken(String(note.id), String(note.file_key), expMs);
  const inline = req.query.inline === '1';
  if (!inline) {
    db.prepare('UPDATE notes SET downloads = downloads + 1 WHERE id = ?').run(String(note.id));
  }

  const url = `/api/notes/${encodeURIComponent(String(note.id))}/file?token=${encodeURIComponent(sig)}${inline ? '&inline=1' : ''}`;
  res.json({ url, expiresAt: new Date(expMs).toISOString(), mimeType: note.mime_type, filename: note.original_filename });
});

// Serve file bytes verified strictly by short-lived HMAC presigned token
notesRouter.get('/notes/:id/file', (req, res) => {
  const token = String(req.query.token || '');
  const db = getDb();
  const note = db
    .prepare('SELECT id, file_key, original_filename, mime_type FROM notes WHERE id = ?')
    .get(req.params.id) as { id: string; file_key: string | null; original_filename: string | null; mime_type: string | null } | undefined;

  if (!note || !note.file_key || !verifyDownloadToken(note.id, note.file_key, token)) {
    sendError(res, 403, 'INVALID_PRESIGNED_URL', 'File access link is invalid or has expired');
    return;
  }

  const filePath = resolveSafeUploadPath(note.file_key);
  if (!filePath || !fs.existsSync(filePath)) {
    sendError(res, 404, 'FILE_MISSING', 'Stored file object not found');
    return;
  }

  const inline = req.query.inline === '1';
  res.setHeader('Content-Type', note.mime_type || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${sanitizeFilename(note.original_filename || 'note')}"`
  );
  res.sendFile(filePath);
});

// Upvote / toggle helpful
notesRouter.post('/notes/:id/vote', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const noteId = String(req.params.id);
  const existing = db
    .prepare('SELECT id FROM note_votes WHERE note_id = ? AND user_id = ?')
    .get(noteId, req.actor!.id) as { id: string } | undefined;

  if (existing) {
    db.prepare('DELETE FROM note_votes WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO note_votes (id, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      createId('nvot'),
      noteId,
      req.actor!.id,
      new Date().toISOString()
    );
  }

  const count = (db.prepare('SELECT COUNT(*) AS c FROM note_votes WHERE note_id = ?').get(noteId) as { c: number }).c;
  res.json({ voted: !existing, voteCount: count });
});

// Bookmark toggle
notesRouter.post('/notes/:id/bookmark', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const noteId = String(req.params.id);
  const existing = db
    .prepare('SELECT id FROM note_bookmarks WHERE note_id = ? AND user_id = ?')
    .get(noteId, req.actor!.id) as { id: string } | undefined;

  if (existing) {
    db.prepare('DELETE FROM note_bookmarks WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO note_bookmarks (id, note_id, user_id, created_at) VALUES (?, ?, ?, ?)').run(
      createId('nbmk'),
      noteId,
      req.actor!.id,
      new Date().toISOString()
    );
  }
  res.json({ bookmarked: !existing });
});

// Report a note (sends to moderation queue)
notesRouter.post('/notes/:id/report', requireAuth, (req: AuthedRequest, res) => {
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 4) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Provide a reason for reporting this note');
    return;
  }
  const db = getDb();
  const id = createId('nrep');
  db.prepare(`
    INSERT INTO note_reports (id, note_id, reporter_id, reason, status, created_at)
    VALUES (?, ?, ?, ?, 'OPEN', ?)
  `).run(id, String(req.params.id), req.actor!.id, reason, new Date().toISOString());
  res.status(201).json({ ok: true, id });
});

// Threaded Q&A comments
notesRouter.post('/notes/:id/comments', requireAuth, (req: AuthedRequest, res) => {
  const text = String(req.body?.text || '').trim();
  const parentId = req.body?.parentId ? String(req.body.parentId) : null;
  if (text.length < 2 || text.length > 1200) {
    sendError(res, 400, 'VALIDATION_ERROR', 'Comment must be between 2 and 1200 characters');
    return;
  }
  const db = getDb();
  const id = createId('ncmt');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO note_comments (id, note_id, user_id, parent_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    String(req.params.id),
    req.actor!.id,
    parentId,
    text,
    now
  );
  res.status(201).json({
    comment: {
      id,
      note_id: req.params.id,
      user_id: req.actor!.id,
      user_name: req.authUser?.name,
      user_role: req.authUser?.role,
      parent_id: parentId,
      text,
      created_at: now,
    },
  });
});

// My uploads + storage quota usage
notesRouter.get('/my/notes', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const notes = db
    .prepare(
      `SELECT n.*, c.code AS course_code, c.name AS course_name,
              (SELECT COUNT(*) FROM note_votes nv WHERE nv.note_id = n.id) AS vote_count
       FROM notes n JOIN courses c ON c.id = n.course_id
       WHERE n.uploader_id = ? ORDER BY n.created_at DESC`
    )
    .all(req.actor!.id) as Array<Record<string, unknown>>;

  const usedBytes = notes.reduce((acc, n) => acc + Number(n.size_bytes || 0), 0);
  const quotaBytes = 100 * 1024 * 1024;
  res.json({
    notes: notes.map((n) => ({ ...n, tags: JSON.parse(String(n.tags || '[]')) })),
    storage: { usedBytes, quotaBytes },
  });
});

// Moderation queue for faculty/admin
notesRouter.get('/moderation/notes', requireAuth, (req: AuthedRequest, res) => {
  if (!can(req.actor, 'notes:moderate')) {
    sendError(res, 403, 'FORBIDDEN', 'Only faculty and administrators can access moderation queue');
    return;
  }
  const db = getDb();
  const pendingNotes = db
    .prepare(
      `SELECT n.*, c.code AS course_code, c.name AS course_name, u.name AS uploader_name,
              (SELECT COUNT(*) FROM note_reports nr WHERE nr.note_id = n.id AND nr.status = 'OPEN') AS open_reports
       FROM notes n
       JOIN courses c ON c.id = n.course_id
       JOIN users u ON u.id = n.uploader_id
       WHERE n.status IN ('PENDING', 'TAKEN_DOWN')
          OR EXISTS (SELECT 1 FROM note_reports nr WHERE nr.note_id = n.id AND nr.status = 'OPEN')
       ORDER BY n.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const reports = db
    .prepare(
      `SELECT nr.*, n.title AS note_title, u.name AS reporter_name
       FROM note_reports nr
       JOIN notes n ON n.id = nr.note_id
       JOIN users u ON u.id = nr.reporter_id
       WHERE nr.status = 'OPEN'
       ORDER BY nr.created_at DESC`
    )
    .all();

  res.json({
    queue: pendingNotes.map((n) => ({ ...n, tags: JSON.parse(String(n.tags || '[]')) })),
    reports,
  });
});

notesRouter.patch('/moderation/notes/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!note) {
    sendError(res, 404, 'NOT_FOUND', 'Note not found');
    return;
  }
  if (!can(req.actor, 'notes:moderate', { courseId: String(note.course_id) })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to moderate notes in this course');
    return;
  }

  const action = String(req.body?.action || '').toUpperCase();
  const reason = String(req.body?.reason || '').trim();
  const statusMap: Record<string, string> = {
    APPROVE: 'PUBLISHED',
    RESTORE: 'PUBLISHED',
    REJECT: 'REJECTED',
    TAKE_DOWN: 'TAKEN_DOWN',
  };
  const nextStatus = statusMap[action];
  if (!nextStatus) {
    sendError(res, 400, 'INVALID_ACTION', 'Action must be APPROVE, REJECT, TAKE_DOWN, or RESTORE');
    return;
  }

  db.prepare('UPDATE notes SET status = ?, moderation_reason = ?, updated_at = ? WHERE id = ?').run(
    nextStatus,
    reason || null,
    new Date().toISOString(),
    String(note.id)
  );
  db.prepare(`UPDATE note_reports SET status = 'RESOLVED', resolved_by_id = ? WHERE note_id = ? AND status = 'OPEN'`).run(
    req.actor!.id,
    String(note.id)
  );

  writeAuditLog(db, {
    actorId: req.actor!.id,
    action: `NOTE_${action}`,
    entity: 'Note',
    entityId: String(note.id),
    before: { status: note.status },
    after: { status: nextStatus, reason },
    ip: getClientIp(req),
  });

  dispatchNotifications(db, {
    userIds: [String(note.uploader_id)],
    category: 'NOTES',
    title: `Note Moderation Update: ${String(note.title)}`,
    body: `Your note status is now ${nextStatus}.${reason ? ` Note: ${reason}` : ''}`,
    link: '/notes',
  });

  res.json({ ok: true, status: nextStatus });
});

notesRouter.delete('/notes/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const note = db.prepare('SELECT id, uploader_id, course_id FROM notes WHERE id = ?').get(req.params.id) as
    | { id: string; uploader_id: string; course_id: string }
    | undefined;
  if (!note) {
    sendError(res, 404, 'NOT_FOUND', 'Note not found');
    return;
  }
  if (!can(req.actor, 'notes:edit', { ownerId: note.uploader_id, courseId: note.course_id })) {
    sendError(res, 403, 'FORBIDDEN', 'Unauthorized to delete this note');
    return;
  }
  db.prepare('DELETE FROM notes WHERE id = ?').run(note.id);
  res.json({ ok: true });
});

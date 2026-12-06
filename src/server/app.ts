import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { getDb } from './db/index.ts';
import { seedDatabaseIfEmpty } from './db/seed.ts';
import { sendError } from './middleware/auth.ts';
import { adminRouter } from './routes/admin.ts';
import { announcementsRouter } from './routes/announcements.ts';
import { attendanceRouter } from './routes/attendance.ts';
import { authRouter } from './routes/auth.ts';
import { eventsRouter } from './routes/events.ts';
import { leaveRouter } from './routes/leave.ts';
import { miscRouter } from './routes/misc.ts';
import { notesRouter } from './routes/notes.ts';
import { timetableRouter } from './routes/timetable.ts';

export function createExpressApp(options?: { skipSeed?: boolean; disableRateLimit?: boolean }): Express {
  const db = getDb();
  if (!options?.skipSeed) {
    seedDatabaseIfEmpty(db);
  }

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (allow iframe embedding inside AI Studio preview)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  // CORS with explicit origin validation (never wildcard on credentialed endpoints)
  const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (
          allowedOrigins.includes(origin) ||
          origin.endsWith('.run.app') ||
          origin.startsWith('http://localhost:')
        ) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true }));

  if (!options?.disableRateLimit) {
    const authLimiter = rateLimit({
      windowMs: 60_000,
      max: 60,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many authentication requests; wait a minute.' } },
    });
    const checkInLimiter = rateLimit({
      windowMs: 60_000,
      max: 120,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many check-in attempts; slow down.' } },
    });
    app.use('/api/auth/login', authLimiter);
    app.use('/api/attendance/check-in', checkInLimiter);
  }

  // Mount all API routers under /api
  app.use('/api', authRouter);
  app.use('/api', adminRouter);
  app.use('/api', timetableRouter);
  app.use('/api', attendanceRouter);
  app.use('/api', leaveRouter);
  app.use('/api', notesRouter);
  app.use('/api', eventsRouter);
  app.use('/api', announcementsRouter);
  app.use('/api', miscRouter);

  // Consistent 404 JSON for unknown /api routes
  app.use('/api', (_req, res) => {
    sendError(res, 404, 'API_NOT_FOUND', 'API endpoint does not exist');
  });

  // Global error handler
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error('[CampusConnect API Error]', err.message);
      sendError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
    }
  );

  return app;
}

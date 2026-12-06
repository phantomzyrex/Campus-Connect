import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  deviceFingerprint: z.string().min(4).max(128).optional(),
  deviceLabel: z.string().max(80).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(10),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().max(24).nullable().optional(),
  notificationPrefs: z.record(z.string(), z.unknown()).optional(),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(8).default('Welcome@123'),
  role: z.enum(['ADMIN', 'FACULTY', 'STUDENT']),
  isOrganizer: z.boolean().optional().default(false),
  phone: z.string().max(24).optional(),
  rollNo: z.string().max(32).optional(),
  programId: z.string().optional(),
  sectionId: z.string().optional(),
  admissionYear: z.number().int().min(2000).max(2100).optional(),
  employeeId: z.string().max(32).optional(),
  departmentId: z.string().optional(),
});

export const createSlotSchema = z
  .object({
    courseId: z.string().min(1),
    sectionId: z.string().min(1),
    facultyId: z.string().min(1),
    roomId: z.string().min(1),
    weekday: z.number().int().min(1).max(6),
    startMinutes: z.number().int().min(420).max(1200),
    endMinutes: z.number().int().min(450).max(1260),
    termId: z.string().min(1),
  })
  .refine((v) => v.endMinutes > v.startMinutes, {
    message: 'End time must be after start time',
    path: ['endMinutes'],
  });

export const createExceptionSchema = z.object({
  slotId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  type: z.enum(['CANCEL', 'RESCHEDULE', 'SUBSTITUTE']),
  newStart: z.number().int().min(420).max(1200).optional(),
  newEnd: z.number().int().min(450).max(1260).optional(),
  newRoomId: z.string().optional(),
  substituteFacultyId: z.string().optional(),
  reason: z.string().trim().min(3).max(300),
});

export const startAttendanceSessionSchema = z.object({
  slotId: z.string().nullable().optional(),
  courseId: z.string().min(1),
  sectionId: z.string().min(1),
  roomId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  mode: z.enum(['QR_MANUAL', 'MANUAL_ONLY']).default('QR_MANUAL'),
  geofenceRequired: z.boolean().default(false),
  deviceBindingRequired: z.boolean().default(true),
  rotationSeconds: z.number().int().min(10).max(120).default(20),
  lateAfterMinutes: z.number().int().min(0).max(120).default(10),
  durationMinutes: z.number().int().min(5).max(240).default(50),
});

export const checkInSchema = z
  .object({
    token: z.string().min(8).optional(),
    sessionId: z.string().optional(),
    code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit code').optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    deviceFingerprint: z.string().min(4).max(128).optional(),
    deviceLabel: z.string().max(80).optional(),
  })
  .refine((v) => Boolean(v.token || (v.code && v.sessionId) || v.code), {
    message: 'Provide a scanned QR token or a 6-digit attendance code',
  });

export const manualAttendanceEditSchema = z.object({
  status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'PENDING']),
  reason: z.string().trim().max(300).optional(),
});

export const bulkAttendanceSchema = z.object({
  status: z.enum(['PRESENT', 'ABSENT']),
  reason: z.string().trim().max(200).optional(),
});

export const createLeaveSchema = z
  .object({
    fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().trim().min(5, 'Provide a clear reason').max(500),
    attachmentName: z.string().max(120).optional(),
  })
  .refine((v) => v.toDate >= v.fromDate, {
    message: 'End date must be on or after start date',
    path: ['toDate'],
  });

export const reviewLeaveSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reviewComment: z.string().trim().max(400).optional(),
});

export const createNoteSchema = z.object({
  folderId: z.string().nullable().optional(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(1000).default(''),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
  externalUrl: z.string().url().optional().or(z.literal('')),
  isPublicDepartment: z.boolean().optional().default(false),
});

export const createEventSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(4000),
    category: z.enum(['TECHNICAL', 'CULTURAL', 'WORKSHOP', 'SPORTS', 'CAREER', 'SEMINAR']),
    posterUrl: z.string().max(400).optional(),
    venueRoomId: z.string().nullable().optional(),
    venueText: z.string().trim().max(160).optional(),
    startsAt: z.string().min(10),
    endsAt: z.string().min(10),
    regOpensAt: z.string().min(10).optional(),
    regClosesAt: z.string().min(10).optional(),
    capacity: z.number().int().min(1).max(5000),
    isPaid: z.boolean().default(false),
    eligibility: z
      .object({
        departments: z.array(z.string()).optional(),
        years: z.array(z.number().int()).optional(),
      })
      .optional(),
    customQuestions: z
      .array(
        z.object({
          id: z.string(),
          label: z.string().min(2),
          required: z.boolean().default(false),
        })
      )
      .optional()
      .default([]),
  })
  .refine((v) => new Date(v.endsAt).getTime() > new Date(v.startsAt).getTime(), {
    message: 'Event end time must be after start time',
    path: ['endsAt'],
  });

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(5).max(4000),
  target: z.object({
    scope: z.enum(['ALL', 'DEPARTMENT', 'PROGRAM', 'SECTION', 'COURSE']),
    targetId: z.string().optional(),
    targetLabel: z.string().optional(),
  }),
  priority: z.enum(['NORMAL', 'URGENT']).default('NORMAL'),
  pinned: z.boolean().default(false),
  expiresAt: z.string().nullable().optional(),
});

export const eventFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(800).default(''),
});

export const institutionSettingsSchema = z.object({
  name: z.string().trim().min(2).max(160),
  logoUrl: z.string().max(300).optional(),
  timezone: z.string().trim().min(3).max(64),
  attendanceThreshold: z.number().int().min(50).max(95),
  excusedCountsAsPresent: z.boolean(),
  qrRotationSeconds: z.number().int().min(10).max(120),
  studentNotesRequireApproval: z.boolean(),
  maxUploadSizeMb: z.number().int().min(1).max(100),
});

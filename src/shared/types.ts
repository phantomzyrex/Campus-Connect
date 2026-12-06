export type UserRole = 'ADMIN' | 'FACULTY' | 'STUDENT';

export type AttendanceSessionStatus = 'OPEN' | 'CLOSED' | 'CANCELLED';
export type AttendanceSessionMode = 'QR_MANUAL' | 'MANUAL_ONLY';
export type AttendanceStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED' | 'PENDING';
export type AttendanceMethod = 'QR' | 'CODE' | 'MANUAL';

export type TimetableExceptionType = 'CANCEL' | 'RESCHEDULE' | 'SUBSTITUTE';
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type NoteStatus = 'PENDING' | 'PUBLISHED' | 'REJECTED' | 'TAKEN_DOWN';
export type EventStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'LIVE'
  | 'COMPLETED'
  | 'CANCELLED';
export type EventRegistrationStatus =
  | 'REGISTERED'
  | 'WAITLISTED'
  | 'CANCELLED'
  | 'CHECKED_IN';
export type AnnouncementPriority = 'NORMAL' | 'URGENT';
export type NotificationCategory =
  | 'TIMETABLE'
  | 'ATTENDANCE'
  | 'NOTES'
  | 'EVENTS'
  | 'ANNOUNCEMENTS'
  | 'LEAVE';

export interface NotificationPrefs {
  inApp: Record<NotificationCategory, boolean>;
  email: Record<NotificationCategory, boolean>;
  push: Record<NotificationCategory, boolean>;
  dailyDigestEnabled: boolean;
  dailyDigestHour: number; // 0..23
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  inApp: {
    TIMETABLE: true,
    ATTENDANCE: true,
    NOTES: true,
    EVENTS: true,
    ANNOUNCEMENTS: true,
    LEAVE: true,
  },
  email: {
    TIMETABLE: true,
    ATTENDANCE: true,
    NOTES: false,
    EVENTS: true,
    ANNOUNCEMENTS: true,
    LEAVE: true,
  },
  push: {
    TIMETABLE: true,
    ATTENDANCE: true,
    NOTES: false,
    EVENTS: true,
    ANNOUNCEMENTS: true,
    LEAVE: true,
  },
  dailyDigestEnabled: false,
  dailyDigestHour: 19,
};

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isOrganizer: boolean;
  mustChangePassword: boolean;
  isActive: boolean;
  phone?: string | null;
  photoKey?: string | null;
  notificationPrefs: NotificationPrefs;
  calendarToken?: string;
  studentProfile?: {
    id: string;
    rollNo: string;
    programId: string;
    programName?: string;
    sectionId: string;
    sectionName?: string;
    departmentId?: string;
    admissionYear: number;
  } | null;
  facultyProfile?: {
    id: string;
    employeeId: string;
    departmentId: string;
    departmentName?: string;
  } | null;
}

export interface InstitutionSettings {
  name: string;
  logoUrl: string;
  timezone: string;
  attendanceThreshold: number;
  excusedCountsAsPresent: boolean;
  qrRotationSeconds: number;
  studentNotesRequireApproval: boolean;
  maxUploadSizeMb: number;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const ACADEMIC_WEEKDAYS = [1, 2, 3, 4, 5, 6] as const;

export const ALLOWED_NOTE_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.pptx',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.zip',
  '.txt',
  '.md',
] as const;

export const ALLOWED_NOTE_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/zip',
  'application/x-zip-compressed',
  'text/plain',
  'text/markdown',
] as const;

export const COURSE_COLOR_TOKENS = [
  { bg: 'bg-blue-50 dark:bg-blue-950/40', border: 'border-blue-200 dark:border-blue-800/70', text: 'text-blue-900 dark:text-blue-100', sub: 'text-blue-700 dark:text-blue-300', dot: '#2563EB' },
  { bg: 'bg-emerald-50 dark:bg-emerald-950/40', border: 'border-emerald-200 dark:border-emerald-800/70', text: 'text-emerald-900 dark:text-emerald-100', sub: 'text-emerald-700 dark:text-emerald-300', dot: '#059669' },
  { bg: 'bg-amber-50 dark:bg-amber-950/40', border: 'border-amber-200 dark:border-amber-800/70', text: 'text-amber-900 dark:text-amber-100', sub: 'text-amber-700 dark:text-amber-300', dot: '#D97706' },
  { bg: 'bg-indigo-50 dark:bg-indigo-950/40', border: 'border-indigo-200 dark:border-indigo-800/70', text: 'text-indigo-900 dark:text-indigo-100', sub: 'text-indigo-700 dark:text-indigo-300', dot: '#4F46E5' },
  { bg: 'bg-teal-50 dark:bg-teal-950/40', border: 'border-teal-200 dark:border-teal-800/70', text: 'text-teal-900 dark:text-teal-100', sub: 'text-teal-700 dark:text-teal-300', dot: '#0D9488' },
  { bg: 'bg-rose-50 dark:bg-rose-950/40', border: 'border-rose-200 dark:border-rose-800/70', text: 'text-rose-900 dark:text-rose-100', sub: 'text-rose-700 dark:text-rose-300', dot: '#E11D48' },
] as const;

export function formatMinutes(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const period = h >= 12 ? 'PM' : 'AM';
  const displayH = h % 12 === 0 ? 12 : h % 12;
  return `${displayH}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatMinutes24(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

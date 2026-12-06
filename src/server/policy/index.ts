import type { UserRole } from '../../shared/types.ts';

export interface PolicyActor {
  id: string;
  role: UserRole;
  isOrganizer: boolean;
  isActive: boolean;
  enrolledCourseIds?: string[];
  teachingCourseIds?: string[];
  teachingSectionIds?: string[];
  sectionId?: string | null;
  departmentId?: string | null;
  volunteerEventIds?: string[];
}

export type PolicyAction =
  | 'admin:manage'
  | 'audit:read'
  | 'settings:update'
  | 'users:manage'
  | 'timetable:read'
  | 'timetable:edit'
  | 'timetable:exception'
  | 'attendance:start'
  | 'attendance:view-session'
  | 'attendance:edit'
  | 'attendance:check-in'
  | 'attendance:read-own'
  | 'attendance:read-student'
  | 'attendance:read-report'
  | 'leave:apply'
  | 'leave:read'
  | 'leave:review'
  | 'notes:read-course'
  | 'notes:read-note'
  | 'notes:upload'
  | 'notes:edit'
  | 'notes:moderate'
  | 'events:read'
  | 'events:create'
  | 'events:manage'
  | 'events:approve'
  | 'events:register'
  | 'events:checkin'
  | 'events:read-ticket'
  | 'announcements:create'
  | 'announcements:read-readers'
  | 'analytics:view-admin'
  | 'analytics:view-faculty'
  | 'search:students'
  | 'socket:subscribe-attendance'
  | 'socket:subscribe-event';

export interface PolicyResource {
  ownerId?: string;
  studentId?: string;
  facultyId?: string;
  creatorId?: string;
  authorId?: string;
  courseId?: string;
  sectionId?: string;
  eventId?: string;
  noteStatus?: string;
  isPublicDepartment?: boolean;
  volunteerUserIds?: string[];
}

/**
 * Central RBAC & ABAC policy layer.
 * Every REST controller and Socket.IO subscription MUST authorize through can().
 */
export function can(
  actor: PolicyActor | null | undefined,
  action: PolicyAction,
  resource: PolicyResource = {}
): boolean {
  if (!actor || !actor.isActive) return false;

  const isAdmin = actor.role === 'ADMIN';
  const isFaculty = actor.role === 'FACULTY';
  const isStudent = actor.role === 'STUDENT';

  switch (action) {
    case 'admin:manage':
    case 'audit:read':
    case 'settings:update':
    case 'users:manage':
    case 'events:approve':
    case 'analytics:view-admin':
      return isAdmin;

    case 'analytics:view-faculty':
    case 'search:students':
      return isAdmin || isFaculty;

    case 'timetable:read':
      return true;

    case 'timetable:edit':
      return isAdmin;

    case 'timetable:exception':
      if (isAdmin) return true;
      if (!isFaculty) return false;
      if (resource.facultyId) return resource.facultyId === actor.id;
      if (resource.courseId) return Boolean(actor.teachingCourseIds?.includes(resource.courseId));
      return true;

    case 'attendance:start':
      if (isAdmin) return true;
      if (!isFaculty) return false;
      if (resource.courseId && actor.teachingCourseIds) {
        return actor.teachingCourseIds.includes(resource.courseId);
      }
      return true;

    case 'attendance:view-session':
    case 'attendance:edit':
    case 'socket:subscribe-attendance':
      if (isAdmin) return true;
      if (!isFaculty) return false;
      if (resource.facultyId) return resource.facultyId === actor.id;
      return false;

    case 'attendance:check-in':
    case 'attendance:read-own':
      return isStudent;

    case 'attendance:read-student':
      if (isAdmin) return true;
      if (isStudent) return resource.studentId === actor.id;
      if (isFaculty) {
        if (resource.courseId && actor.teachingCourseIds) {
          return actor.teachingCourseIds.includes(resource.courseId);
        }
        return true;
      }
      return false;

    case 'attendance:read-report':
      if (isAdmin) return true;
      if (!isFaculty) return false;
      if (resource.courseId && actor.teachingCourseIds) {
        return actor.teachingCourseIds.includes(resource.courseId);
      }
      return true;

    case 'leave:apply':
      return isStudent;

    case 'leave:read':
      if (isAdmin || isFaculty) return true;
      return resource.studentId === actor.id;

    case 'leave:review':
      return isAdmin || isFaculty;

    case 'notes:read-course':
      if (isAdmin) return true;
      if (resource.isPublicDepartment) return true;
      if (isFaculty) {
        return !resource.courseId || Boolean(actor.teachingCourseIds?.includes(resource.courseId));
      }
      if (isStudent) {
        return Boolean(resource.courseId && actor.enrolledCourseIds?.includes(resource.courseId));
      }
      return false;

    case 'notes:read-note': {
      if (isAdmin) return true;
      const isPublished = resource.noteStatus === 'PUBLISHED';
      const isUploader = resource.ownerId === actor.id;
      if (isFaculty) {
        const teachesCourse =
          !resource.courseId || Boolean(actor.teachingCourseIds?.includes(resource.courseId));
        return teachesCourse || resource.isPublicDepartment === true;
      }
      if (isStudent) {
        const enrolled =
          resource.isPublicDepartment === true ||
          Boolean(resource.courseId && actor.enrolledCourseIds?.includes(resource.courseId));
        if (!enrolled) return false;
        return isPublished || isUploader;
      }
      return false;
    }

    case 'notes:upload':
      if (isAdmin) return true;
      if (isFaculty) {
        return !resource.courseId || Boolean(actor.teachingCourseIds?.includes(resource.courseId));
      }
      if (isStudent) {
        return Boolean(resource.courseId && actor.enrolledCourseIds?.includes(resource.courseId));
      }
      return false;

    case 'notes:edit':
      if (isAdmin) return true;
      if (resource.ownerId && resource.ownerId === actor.id) return true;
      if (isFaculty && resource.courseId) {
        return Boolean(actor.teachingCourseIds?.includes(resource.courseId));
      }
      return false;

    case 'notes:moderate':
      if (isAdmin) return true;
      if (!isFaculty) return false;
      if (resource.courseId && actor.teachingCourseIds) {
        return actor.teachingCourseIds.includes(resource.courseId);
      }
      return true;

    case 'events:read':
      return true;

    case 'events:create':
      return isAdmin || isFaculty || actor.isOrganizer;

    case 'events:manage':
    case 'socket:subscribe-event':
      if (isAdmin) return true;
      if (resource.creatorId) return resource.creatorId === actor.id;
      return false;

    case 'events:register':
      return isStudent || isFaculty || isAdmin;

    case 'events:checkin':
      if (isAdmin) return true;
      if (resource.creatorId && resource.creatorId === actor.id) return true;
      if (resource.volunteerUserIds?.includes(actor.id)) return true;
      if (resource.eventId && actor.volunteerEventIds?.includes(resource.eventId)) return true;
      return false;

    case 'events:read-ticket':
      if (isAdmin) return true;
      if (resource.ownerId && resource.ownerId === actor.id) return true;
      if (resource.creatorId && resource.creatorId === actor.id) return true;
      return false;

    case 'announcements:create':
      return isAdmin || isFaculty;

    case 'announcements:read-readers':
      if (isAdmin) return true;
      return Boolean(resource.authorId && resource.authorId === actor.id);

    default:
      return false;
  }
}

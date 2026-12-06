import { WEEKDAYS, formatMinutes } from '../../shared/types.ts';

export interface SlotCandidate {
  id?: string;
  courseId: string;
  courseCode?: string;
  courseName?: string;
  sectionId: string;
  sectionName?: string;
  facultyId: string;
  facultyName?: string;
  roomId: string;
  roomName?: string;
  weekday: number; // 1=Mon .. 6=Sat
  startMinutes: number;
  endMinutes: number;
  termId: string;
}

export interface TimetableConflict {
  type: 'ROOM' | 'FACULTY' | 'SECTION';
  message: string;
  conflictingSlot: SlotCandidate;
}

export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Detects room, faculty, and section double-booking conflicts for a candidate slot.
 * Returns precise errors naming the conflicting course, section, room, and time.
 */
export function detectTimetableConflicts(
  candidate: SlotCandidate,
  existingSlots: SlotCandidate[]
): TimetableConflict[] {
  const conflicts: TimetableConflict[] = [];

  for (const slot of existingSlots) {
    if (candidate.id && slot.id === candidate.id) continue;
    if (slot.termId !== candidate.termId) continue;
    if (slot.weekday !== candidate.weekday) continue;
    if (!intervalsOverlap(candidate.startMinutes, candidate.endMinutes, slot.startMinutes, slot.endMinutes)) {
      continue;
    }

    const dayLabel = WEEKDAYS[slot.weekday] || `Day ${slot.weekday}`;
    const timeLabel = `${formatMinutes(slot.startMinutes)}–${formatMinutes(slot.endMinutes)}`;
    const courseLabel = slot.courseCode ? `${slot.courseCode} (${slot.courseName || ''})`.trim() : slot.courseId;

    if (slot.roomId === candidate.roomId) {
      conflicts.push({
        type: 'ROOM',
        message: `Room conflict: ${slot.roomName || slot.roomId} is already booked on ${dayLabel} ${timeLabel} by ${courseLabel} (${slot.sectionName || slot.sectionId}).`,
        conflictingSlot: slot,
      });
    }

    if (slot.facultyId === candidate.facultyId) {
      conflicts.push({
        type: 'FACULTY',
        message: `Faculty conflict: ${slot.facultyName || slot.facultyId} is already teaching ${courseLabel} on ${dayLabel} ${timeLabel} in ${slot.roomName || slot.roomId}.`,
        conflictingSlot: slot,
      });
    }

    if (slot.sectionId === candidate.sectionId) {
      conflicts.push({
        type: 'SECTION',
        message: `Section conflict: ${slot.sectionName || slot.sectionId} already has ${courseLabel} on ${dayLabel} ${timeLabel} in ${slot.roomName || slot.roomId}.`,
        conflictingSlot: slot,
      });
    }
  }

  return conflicts;
}

export interface FreeSlotSuggestion {
  weekday: number;
  weekdayLabel: string;
  startMinutes: number;
  endMinutes: number;
  timeLabel: string;
  availableRoomIds: string[];
}

/**
 * Finds conflict-free candidate slots across Mon–Fri (or Sat) for a section, faculty, and optional room.
 */
export function findFreeSlots(params: {
  termId: string;
  sectionId: string;
  facultyId: string;
  roomId?: string;
  durationMinutes?: number;
  existingSlots: SlotCandidate[];
  allRoomIds: string[];
  weekdays?: number[];
}): FreeSlotSuggestion[] {
  const duration = params.durationMinutes ?? 60;
  const weekdays = params.weekdays ?? [1, 2, 3, 4, 5];
  const standardStarts = [540, 600, 660, 720, 840, 900, 960]; // 9:00..16:00 skipping 13:00-14:00 lunch
  const suggestions: FreeSlotSuggestion[] = [];

  for (const weekday of weekdays) {
    for (const startMinutes of standardStarts) {
      const endMinutes = startMinutes + duration;
      const roomsToTest = params.roomId ? [params.roomId] : params.allRoomIds;
      const freeRooms: string[] = [];

      for (const rId of roomsToTest) {
        const clashes = detectTimetableConflicts(
          {
            courseId: 'PROBE',
            sectionId: params.sectionId,
            facultyId: params.facultyId,
            roomId: rId,
            weekday,
            startMinutes,
            endMinutes,
            termId: params.termId,
          },
          params.existingSlots
        );
        if (clashes.length === 0) {
          freeRooms.push(rId);
        }
      }

      if (freeRooms.length > 0) {
        suggestions.push({
          weekday,
          weekdayLabel: WEEKDAYS[weekday],
          startMinutes,
          endMinutes,
          timeLabel: `${formatMinutes(startMinutes)} – ${formatMinutes(endMinutes)}`,
          availableRoomIds: freeRooms,
        });
      }
    }
  }

  return suggestions;
}

/**
 * Timezone-safe date/weekday resolver using Intl.DateTimeFormat (immune to local server TZ / DST quirks).
 */
export function getInstitutionNow(timezone: string, now: Date = new Date()): {
  dateStr: string;
  weekday: number; // 0=Sun..6=Sat
  minutesOfDay: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const minute = Number(map.minute);

  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: weekdayMap[map.weekday] ?? now.getUTCDay(),
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * Generates an RFC 5545 .ics iCalendar payload for recurring timetable slots or single events.
 */
export function generateTimetableIcs(params: {
  calendarName: string;
  timezone: string;
  termStartDate: string; // YYYY-MM-DD
  termEndDate: string; // YYYY-MM-DD
  slots: Array<{
    id: string;
    courseCode: string;
    courseName: string;
    roomName: string;
    facultyName: string;
    weekday: number; // 1=Mon..6=Sat
    startMinutes: number;
    endMinutes: number;
  }>;
}): string {
  const rruleDays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const startBase = new Date(`${params.termStartDate}T00:00:00Z`);
  const untilStr = params.termEndDate.replaceAll('-', '') + 'T235959Z';
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CampusConnect//Smart Campus Portal//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(params.calendarName)}`,
    `X-WR-TIMEZONE:${params.timezone}`,
  ];

  for (const slot of params.slots) {
    // Compute first occurrence date on or after termStartDate matching slot.weekday
    const firstDate = new Date(startBase.getTime());
    const delta = (slot.weekday - firstDate.getUTCDay() + 7) % 7;
    firstDate.setUTCDate(firstDate.getUTCDate() + delta);

    const yyyy = firstDate.getUTCFullYear();
    const mm = String(firstDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(firstDate.getUTCDate()).padStart(2, '0');

    const sh = String(Math.floor(slot.startMinutes / 60)).padStart(2, '0');
    const sm = String(slot.startMinutes % 60).padStart(2, '0');
    const eh = String(Math.floor(slot.endMinutes / 60)).padStart(2, '0');
    const em = String(slot.endMinutes % 60).padStart(2, '0');

    lines.push(
      'BEGIN:VEVENT',
      `UID:slot-${slot.id}@campusconnect.edu`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;TZID=${params.timezone}:${yyyy}${mm}${dd}T${sh}${sm}00`,
      `DTEND;TZID=${params.timezone}:${yyyy}${mm}${dd}T${eh}${em}00`,
      `RRULE:FREQ=WEEKLY;BYDAY=${rruleDays[slot.weekday]};UNTIL=${untilStr}`,
      `SUMMARY:${escapeIcsText(`${slot.courseCode}: ${slot.courseName}`)}`,
      `LOCATION:${escapeIcsText(slot.roomName)}`,
      `DESCRIPTION:${escapeIcsText(`Faculty: ${slot.facultyName}`)}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function generateSingleEventIcs(event: {
  id: string;
  title: string;
  description: string;
  venue: string;
  startsAt: string;
  endsAt: string;
}): string {
  const fmtUtc = (iso: string) =>
    new Date(iso).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const dtStamp = fmtUtc(new Date().toISOString());

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CampusConnect//Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:event-${event.id}@campusconnect.edu`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${fmtUtc(event.startsAt)}`,
    `DTEND:${fmtUtc(event.endsAt)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `LOCATION:${escapeIcsText(event.venue)}`,
    `DESCRIPTION:${escapeIcsText(event.description.slice(0, 500))}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\n', '\\n')
    .replaceAll(',', '\\,')
    .replaceAll(';', '\\;');
}

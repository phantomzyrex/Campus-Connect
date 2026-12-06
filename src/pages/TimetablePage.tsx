import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Calendar as CalendarIcon,
  Clock,
  Copy,
  Download,
  DoorOpen,
  Plus,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiDownloadBlob, apiFetch } from '../lib/api.ts';
import { cn, loadOfflineCache, saveOfflineCache, todayIsoDate } from '../lib/utils.ts';
import { ACADEMIC_WEEKDAYS, COURSE_COLOR_TOKENS, formatMinutes, WEEKDAYS } from '../shared/types.ts';
import { useAuthStore } from '../store/authStore.ts';
import { Button, Input, Label, Modal, Select, SkeletonRows } from '../components/ui/Primitives.tsx';

interface SlotItem {
  id: string;
  course_id: string;
  course_code: string;
  course_name: string;
  color_index: number;
  section_id: string;
  section_name: string;
  faculty_id: string;
  faculty_name: string;
  room_id: string;
  room_name: string;
  building: string;
  weekday: number;
  start_minutes: number;
  end_minutes: number;
  term_id: string;
}

interface ExceptionItem {
  id: string;
  slot_id: string;
  date: string;
  type: 'CANCEL' | 'RESCHEDULE' | 'SUBSTITUTE';
  new_start: number | null;
  new_end: number | null;
  new_room_name: string | null;
  substitute_faculty_name: string | null;
  reason: string;
}

interface CatalogData {
  courses: Array<{ id: string; code: string; name: string }>;
  sections: Array<{ id: string; name: string }>;
  rooms: Array<{ id: string; name: string; building: string; capacity: number }>;
  faculty: Array<{ id: string; name: string; employee_id: string }>;
  terms: Array<{ id: string; name: string; is_active: number }>;
}

export const TimetablePage: React.FC = () => {
  const { user } = useAuthStore();
  const [loading, setLoading] = useState(true);
  const [fromOfflineCache, setFromOfflineCache] = useState(false);

  const [viewMode, setViewMode] = useState<'week' | 'day'>('week');
  const [selectedDay, setSelectedDay] = useState<number>(() => {
    const d = new Date().getDay();
    return d === 0 ? 1 : d;
  });
  const [scope, setScope] = useState<'me' | 'section' | 'faculty' | 'room'>('me');
  const [scopeId, setScopeId] = useState('');

  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionItem[]>([]);
  const [holidays, setHolidays] = useState<Array<{ id: string; date: string; name: string; is_working_day: number }>>([]);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);

  // Modals
  const [slotModalOpen, setSlotModalOpen] = useState(false);
  const [slotConflictErr, setSlotConflictErr] = useState<string | null>(null);
  const [slotForm, setSlotForm] = useState({
    courseId: 'crs-cs301',
    sectionId: 'sec-cs-a',
    facultyId: 'usr-fac-1',
    roomId: 'room-lh101',
    weekday: 1,
    startMinutes: 540,
    endMinutes: 600,
    termId: 'term-odd-2026',
  });

  const [excModalSlot, setExcModalSlot] = useState<SlotItem | null>(null);
  const [excForm, setExcForm] = useState({
    date: todayIsoDate(),
    type: 'CANCEL' as 'CANCEL' | 'RESCHEDULE' | 'SUBSTITUTE',
    newStart: 660,
    newEnd: 720,
    newRoomId: '',
    substituteFacultyId: '',
    reason: '',
  });

  // Free rooms now & Free slot finder
  const [toolsOpen, setToolsOpen] = useState<'rooms' | 'slots' | null>(null);
  const [minCapacity, setMinCapacity] = useState(40);
  const [freeRooms, setFreeRooms] = useState<Array<{ id: string; name: string; building: string; capacity: number }>>([]);
  const [freeSlotQuery, setFreeSlotQuery] = useState({ sectionId: 'sec-cs-a', facultyId: 'usr-fac-1', roomId: '' });
  const [freeSlotResults, setFreeSlotResults] = useState<
    Array<{ weekdayLabel: string; timeLabel: string; availableRooms: Array<{ id: string; name: string }> }>
  >([]);

  const loadTimetable = useCallback(async () => {
    setLoading(true);
    try {
      let endpoint = '/timetable/me';
      if (scope === 'section' && scopeId) endpoint = `/timetable/section/${scopeId}`;
      else if (scope === 'faculty' && scopeId) endpoint = `/timetable/faculty/${scopeId}`;
      else if (scope === 'room' && scopeId) endpoint = `/timetable/room/${scopeId}`;

      const data = await apiFetch<{
        slots: SlotItem[];
        exceptions: ExceptionItem[];
        holidays: Array<{ id: string; date: string; name: string; is_working_day: number }>;
      }>(endpoint);
      setSlots(data.slots);
      setExceptions(data.exceptions);
      setHolidays(data.holidays);
      setFromOfflineCache(false);
      if (endpoint === '/timetable/me') {
        saveOfflineCache('timetable_me', data);
      }
    } catch {
      const cached = loadOfflineCache<{
        slots: SlotItem[];
        exceptions: ExceptionItem[];
        holidays: Array<{ id: string; date: string; name: string; is_working_day: number }>;
      }>('timetable_me');
      if (cached) {
        setSlots(cached.data.slots);
        setExceptions(cached.data.exceptions);
        setHolidays(cached.data.holidays);
        setFromOfflineCache(true);
      }
    } finally {
      setLoading(false);
    }
  }, [scope, scopeId]);

  useEffect(() => {
    loadTimetable();
  }, [loadTimetable]);

  useEffect(() => {
    apiFetch<CatalogData>('/catalog')
      .then((cat) => {
        setCatalog(cat);
        if (cat.terms[0]) {
          setSlotForm((f) => ({
            ...f,
            termId: cat.terms.find((t) => t.is_active)?.id || cat.terms[0].id,
            courseId: cat.courses[0]?.id || f.courseId,
            sectionId: cat.sections[0]?.id || f.sectionId,
            facultyId: cat.faculty[0]?.id || f.facultyId,
            roomId: cat.rooms[0]?.id || f.roomId,
          }));
        }
      })
      .catch(() => {});
  }, []);

  const handleCreateSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    setSlotConflictErr(null);
    try {
      await apiFetch('/timetable/slots', {
        method: 'POST',
        body: JSON.stringify(slotForm),
      });
      toast.success('Timetable slot created');
      setSlotModalOpen(false);
      loadTimetable();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create slot';
      setSlotConflictErr(msg);
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    try {
      await apiFetch(`/timetable/slots/${slotId}`, { method: 'DELETE' });
      toast.success('Slot removed');
      loadTimetable();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleCreateException = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!excModalSlot) return;
    try {
      const res = await apiFetch<{ notifiedCount: number }>('/timetable/exceptions', {
        method: 'POST',
        body: JSON.stringify({
          slotId: excModalSlot.id,
          date: excForm.date,
          type: excForm.type,
          ...(excForm.type === 'RESCHEDULE'
            ? {
                newStart: Number(excForm.newStart),
                newEnd: Number(excForm.newEnd),
                newRoomId: excForm.newRoomId || undefined,
              }
            : {}),
          ...(excForm.type === 'SUBSTITUTE'
            ? { substituteFacultyId: excForm.substituteFacultyId || undefined }
            : {}),
          reason: excForm.reason,
        }),
      });
      toast.success(`Exception saved — ${res.notifiedCount} enrolled student(s) notified immediately.`);
      setExcModalSlot(null);
      setExcForm((f) => ({ ...f, reason: '' }));
      loadTimetable();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save class exception');
    }
  };

  const handleCheckFreeRooms = async () => {
    const res = await apiFetch<{ freeRooms: typeof freeRooms }>(`/rooms/free-now?minCapacity=${minCapacity}`);
    setFreeRooms(res.freeRooms);
  };

  const handleFindFreeSlots = async () => {
    const q = new URLSearchParams({
      sectionId: freeSlotQuery.sectionId,
      facultyId: freeSlotQuery.facultyId,
      ...(freeSlotQuery.roomId ? { roomId: freeSlotQuery.roomId } : {}),
    });
    const res = await apiFetch<{ suggestions: typeof freeSlotResults }>(`/timetable/free-slots?${q.toString()}`);
    setFreeSlotResults(res.suggestions);
  };

  const copyFeedUrl = () => {
    if (!user?.calendarToken) return;
    const url = `${window.location.origin}/api/calendar/feed/${user.calendarToken}.ics`;
    navigator.clipboard.writeText(url);
    toast.success('Subscribable calendar feed URL copied');
  };

  const getSlotException = (slotId: string) => exceptions.find((ex) => ex.slot_id === slotId);

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Academic Timetable
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Odd 2026 recurring schedule · Conflict-checked · Offline PWA cached
            {fromOfflineCache ? ' · Showing cached copy' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                viewMode === 'week'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              Week Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode('day')}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                viewMode === 'day'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              )}
            >
              Day View
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setToolsOpen('rooms');
              handleCheckFreeRooms();
            }}
          >
            <DoorOpen className="h-3.5 w-3.5" />
            Free Rooms Now
          </Button>

          <Button variant="outline" size="sm" onClick={() => setToolsOpen('slots')}>
            <Search className="h-3.5 w-3.5" />
            Free-Slot Finder
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => apiDownloadBlob('/timetable/me.ics', 'campusconnect-timetable.ics')}
          >
            <Download className="h-3.5 w-3.5" />
            Export .ics
          </Button>

          <Button variant="outline" size="sm" onClick={copyFeedUrl}>
            <Copy className="h-3.5 w-3.5" />
            Feed URL
          </Button>

          {user?.role === 'ADMIN' && (
            <Button
              size="sm"
              onClick={() => {
                setSlotConflictErr(null);
                setSlotModalOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              Add Slot
            </Button>
          )}
        </div>
      </div>

      {/* View Scope Filter Bar */}
      {catalog && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <span className="text-xs font-medium text-slate-500">Schedule View:</span>
          <Select
            aria-label="Timetable view scope"
            className="w-40 h-9 text-xs"
            value={scope}
            onChange={(e) => {
              const next = e.target.value as typeof scope;
              setScope(next);
              if (next === 'section') setScopeId(catalog.sections[0]?.id || '');
              else if (next === 'faculty') setScopeId(catalog.faculty[0]?.id || '');
              else if (next === 'room') setScopeId(catalog.rooms[0]?.id || '');
              else setScopeId('');
            }}
          >
            <option value="me">My Schedule</option>
            <option value="section">By Section</option>
            <option value="faculty">By Faculty</option>
            <option value="room">By Room</option>
          </Select>

          {scope === 'section' && (
            <Select
              aria-label="Select section"
              className="w-44 h-9 text-xs"
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
            >
              {catalog.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}

          {scope === 'faculty' && (
            <Select
              aria-label="Select faculty"
              className="w-56 h-9 text-xs"
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
            >
              {catalog.faculty.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.employee_id})
                </option>
              ))}
            </Select>
          )}

          {scope === 'room' && (
            <Select
              aria-label="Select room"
              className="w-56 h-9 text-xs"
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
            >
              {catalog.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.building}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}

      {/* Day Selector (for Day View or Mobile) */}
      {viewMode === 'day' && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {ACADEMIC_WEEKDAYS.map((day) => (
            <button
              key={day}
              type="button"
              onClick={() => setSelectedDay(day)}
              className={cn(
                'px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer min-h-[40px]',
                selectedDay === day
                  ? 'bg-blue-700 text-white'
                  : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
              )}
            >
              {WEEKDAYS[day]}
            </button>
          ))}
        </div>
      )}

      {/* Timetable Grid */}
      {loading ? (
        <SkeletonRows rows={5} />
      ) : viewMode === 'week' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-4">
          {ACADEMIC_WEEKDAYS.map((day) => {
            const daySlots = slots.filter((s) => s.weekday === day);
            return (
              <div
                key={day}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col"
              >
                <div className="border-b border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between">
                  <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {WEEKDAYS[day]}
                  </span>
                  <span className="font-mono text-xs text-slate-400 tabular-nums">{daySlots.length}</span>
                </div>
                <div className="p-2.5 space-y-2.5 flex-1">
                  {daySlots.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-6">No classes</p>
                  ) : (
                    daySlots.map((slot) => {
                      const token = COURSE_COLOR_TOKENS[slot.color_index % COURSE_COLOR_TOKENS.length];
                      const exc = getSlotException(slot.id);
                      const isCancelled = exc?.type === 'CANCEL';
                      const canEditException =
                        user?.role === 'ADMIN' || (user?.role === 'FACULTY' && slot.faculty_id === user.id);

                      return (
                        <div
                          key={slot.id}
                          className={cn(
                            'rounded-lg border p-3 transition-colors',
                            isCancelled
                              ? 'border-red-300 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 opacity-85'
                              : `${token.bg} ${token.border}`
                          )}
                        >
                          <div className="flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums">
                            <span className={isCancelled ? 'line-through text-red-700 dark:text-red-300' : token.sub}>
                              {formatMinutes(slot.start_minutes)}–{formatMinutes(slot.end_minutes)}
                            </span>
                            {user?.role === 'ADMIN' && (
                              <button
                                type="button"
                                onClick={() => handleDeleteSlot(slot.id)}
                                aria-label={`Delete ${slot.course_code} slot`}
                                className="text-slate-400 hover:text-red-600 p-0.5 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <div
                            className={cn(
                              'mt-1 text-xs font-bold',
                              isCancelled ? 'line-through text-red-800 dark:text-red-200' : token.text
                            )}
                          >
                            {slot.course_code} · {slot.section_name}
                          </div>
                          <div className="text-xs text-slate-700 dark:text-slate-300 line-clamp-1">
                            {slot.course_name}
                          </div>
                          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {slot.room_name} · {slot.faculty_name}
                          </div>

                          {exc && (
                            <div className="mt-2 border-t border-slate-200/70 dark:border-slate-700/70 pt-1.5 text-[11px] font-medium text-red-700 dark:text-red-300">
                              {exc.type} on {exc.date}: {exc.reason}
                            </div>
                          )}

                          {canEditException && (
                            <button
                              type="button"
                              onClick={() => {
                                setExcModalSlot(slot);
                                setExcForm({
                                  date: todayIsoDate(),
                                  type: 'CANCEL',
                                  newStart: slot.start_minutes + 60,
                                  newEnd: slot.end_minutes + 60,
                                  newRoomId: slot.room_id,
                                  substituteFacultyId: '',
                                  reason: '',
                                });
                              }}
                              className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              <XCircle className="h-3 w-3" />
                              Cancel / Reschedule
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {slots.filter((s) => s.weekday === selectedDay).length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">
              No classes scheduled for {WEEKDAYS[selectedDay]}.
            </p>
          ) : (
            slots
              .filter((s) => s.weekday === selectedDay)
              .map((slot) => {
                const exc = getSlotException(slot.id);
                return (
                  <div key={slot.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-xs text-slate-500 tabular-nums">
                        {formatMinutes(slot.start_minutes)} – {formatMinutes(slot.end_minutes)} · {slot.room_name} (
                        {slot.building})
                      </div>
                      <div className="mt-0.5 text-base font-semibold text-slate-900 dark:text-white">
                        {slot.course_code}: {slot.course_name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {slot.faculty_name} · Section {slot.section_name}
                      </div>
                      {exc && (
                        <div className="mt-1 text-xs font-medium text-red-600 dark:text-red-400">
                          {exc.type} ({exc.date}) — {exc.reason}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {/* Academic Holidays & Special Working Days */}
      {holidays.length > 0 && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3 flex items-center gap-2">
            <CalendarIcon className="h-4 w-4 text-slate-400" />
            Academic Calendar — Holidays & Special Working Days
          </h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {holidays.map((h) => (
              <div
                key={h.id}
                className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs"
              >
                <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">{h.date}</div>
                <div className="mt-0.5 font-medium text-slate-700 dark:text-slate-300">{h.name}</div>
                <div className="mt-1 text-slate-500">
                  {h.is_working_day ? 'Special working day' : 'Institution holiday (attendance blocked)'}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Admin Add Slot Modal with Conflict Detection */}
      <Modal
        open={slotModalOpen}
        onClose={() => setSlotModalOpen(false)}
        title="Schedule Timetable Slot"
        description="Room, faculty, and section conflicts are checked automatically before saving."
      >
        <form onSubmit={handleCreateSlot} className="space-y-4">
          {slotConflictErr && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/50 p-3 text-xs text-red-800 dark:text-red-200"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{slotConflictErr}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="slot-course">Course</Label>
              <Select
                id="slot-course"
                value={slotForm.courseId}
                onChange={(e) => setSlotForm({ ...slotForm, courseId: e.target.value })}
              >
                {catalog?.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="slot-section">Section</Label>
              <Select
                id="slot-section"
                value={slotForm.sectionId}
                onChange={(e) => setSlotForm({ ...slotForm, sectionId: e.target.value })}
              >
                {catalog?.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="slot-faculty">Faculty</Label>
              <Select
                id="slot-faculty"
                value={slotForm.facultyId}
                onChange={(e) => setSlotForm({ ...slotForm, facultyId: e.target.value })}
              >
                {catalog?.faculty.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="slot-room">Room</Label>
              <Select
                id="slot-room"
                value={slotForm.roomId}
                onChange={(e) => setSlotForm({ ...slotForm, roomId: e.target.value })}
              >
                {catalog?.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.capacity} seats)
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label htmlFor="slot-day">Weekday</Label>
              <Select
                id="slot-day"
                value={slotForm.weekday}
                onChange={(e) => setSlotForm({ ...slotForm, weekday: Number(e.target.value) })}
              >
                {ACADEMIC_WEEKDAYS.map((d) => (
                  <option key={d} value={d}>
                    {WEEKDAYS[d]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="slot-start">Start Time</Label>
              <Select
                id="slot-start"
                value={slotForm.startMinutes}
                onChange={(e) =>
                  setSlotForm({
                    ...slotForm,
                    startMinutes: Number(e.target.value),
                    endMinutes: Number(e.target.value) + 60,
                  })
                }
              >
                {[540, 600, 660, 690, 720, 840, 900, 960].map((m) => (
                  <option key={m} value={m}>
                    {formatMinutes(m)}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="slot-end">End Time</Label>
              <Select
                id="slot-end"
                value={slotForm.endMinutes}
                onChange={(e) => setSlotForm({ ...slotForm, endMinutes: Number(e.target.value) })}
              >
                {[600, 660, 720, 750, 780, 900, 960, 1020].map((m) => (
                  <option key={m} value={m}>
                    {formatMinutes(m)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setSlotModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Slot</Button>
          </div>
        </form>
      </Modal>

      {/* Class Exception Modal (Cancel / Reschedule / Substitute) */}
      <Modal
        open={Boolean(excModalSlot)}
        onClose={() => setExcModalSlot(null)}
        title={excModalSlot ? `Modify ${excModalSlot.course_code} (${excModalSlot.section_name})` : 'Class Exception'}
        description="Affected students receive an instant in-app notification."
      >
        <form onSubmit={handleCreateException} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="exc-date">Date</Label>
              <Input
                id="exc-date"
                type="date"
                required
                value={excForm.date}
                onChange={(e) => setExcForm({ ...excForm, date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="exc-type">Exception Type</Label>
              <Select
                id="exc-type"
                value={excForm.type}
                onChange={(e) => setExcForm({ ...excForm, type: e.target.value as typeof excForm.type })}
              >
                <option value="CANCEL">Cancel Class</option>
                <option value="RESCHEDULE">Reschedule</option>
                <option value="SUBSTITUTE">Assign Substitute Faculty</option>
              </Select>
            </div>
          </div>

          {excForm.type === 'RESCHEDULE' && (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label htmlFor="exc-start">New Start</Label>
                <Select
                  id="exc-start"
                  value={excForm.newStart}
                  onChange={(e) => setExcForm({ ...excForm, newStart: Number(e.target.value) })}
                >
                  {[540, 600, 660, 720, 840, 900, 960].map((m) => (
                    <option key={m} value={m}>
                      {formatMinutes(m)}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="exc-end">New End</Label>
                <Select
                  id="exc-end"
                  value={excForm.newEnd}
                  onChange={(e) => setExcForm({ ...excForm, newEnd: Number(e.target.value) })}
                >
                  {[600, 660, 720, 780, 900, 960, 1020].map((m) => (
                    <option key={m} value={m}>
                      {formatMinutes(m)}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="exc-room">New Room</Label>
                <Select
                  id="exc-room"
                  value={excForm.newRoomId}
                  onChange={(e) => setExcForm({ ...excForm, newRoomId: e.target.value })}
                >
                  {catalog?.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}

          {excForm.type === 'SUBSTITUTE' && (
            <div>
              <Label htmlFor="exc-sub">Substitute Faculty</Label>
              <Select
                id="exc-sub"
                value={excForm.substituteFacultyId}
                onChange={(e) => setExcForm({ ...excForm, substituteFacultyId: e.target.value })}
              >
                <option value="">Select faculty member...</option>
                {catalog?.faculty.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </div>
          )}

          <div>
            <Label htmlFor="exc-reason">Reason (shown in student notification)</Label>
            <Input
              id="exc-reason"
              required
              minLength={3}
              value={excForm.reason}
              onChange={(e) => setExcForm({ ...excForm, reason: e.target.value })}
              placeholder="e.g. Faculty attending department seminar"
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setExcModalSlot(null)}>
              Close
            </Button>
            <Button type="submit">Notify Students & Save</Button>
          </div>
        </form>
      </Modal>

      {/* Free Rooms / Free-Slot Finder Modal */}
      <Modal
        open={toolsOpen !== null}
        onClose={() => setToolsOpen(null)}
        title={toolsOpen === 'rooms' ? 'Free Rooms Right Now' : 'Conflict-Free Slot Finder'}
        maxWidth="max-w-xl"
      >
        {toolsOpen === 'rooms' ? (
          <div className="space-y-4">
            <div className="flex items-end gap-3">
              <div className="flex-1">
                <Label htmlFor="min-cap">Minimum Capacity</Label>
                <Input
                  id="min-cap"
                  type="number"
                  min={0}
                  value={minCapacity}
                  onChange={(e) => setMinCapacity(Number(e.target.value))}
                />
              </div>
              <Button onClick={handleCheckFreeRooms}>Check Now</Button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {freeRooms.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">No free rooms match that capacity right now.</p>
              ) : (
                freeRooms.map((r) => (
                  <div key={r.id} className="px-4 py-3 flex items-center justify-between text-sm">
                    <div>
                      <span className="font-semibold">{r.name}</span>
                      <span className="text-xs text-slate-500"> · {r.building}</span>
                    </div>
                    <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400 tabular-nums">
                      Available · {r.capacity} seats
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Section</Label>
                <Select
                  value={freeSlotQuery.sectionId}
                  onChange={(e) => setFreeSlotQuery({ ...freeSlotQuery, sectionId: e.target.value })}
                >
                  {catalog?.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>Faculty</Label>
                <Select
                  value={freeSlotQuery.facultyId}
                  onChange={(e) => setFreeSlotQuery({ ...freeSlotQuery, facultyId: e.target.value })}
                >
                  {catalog?.faculty.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>Room (Optional)</Label>
                <Select
                  value={freeSlotQuery.roomId}
                  onChange={(e) => setFreeSlotQuery({ ...freeSlotQuery, roomId: e.target.value })}
                >
                  <option value="">Any free room</option>
                  {catalog?.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <Button onClick={handleFindFreeSlots} className="w-full">
              <Clock className="h-4 w-4" />
              Find Conflict-Free Slots
            </Button>

            {freeSlotResults.length > 0 && (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
                {freeSlotResults.slice(0, 15).map((s, idx) => (
                  <div key={idx} className="px-4 py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-white">{s.weekdayLabel}</span> ·{' '}
                      <span className="font-mono tabular-nums">{s.timeLabel}</span>
                    </div>
                    <span className="text-slate-500">
                      {s.availableRooms
                        .slice(0, 3)
                        .map((r) => r.name)
                        .join(', ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

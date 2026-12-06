import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Award,
  Calendar,
  CheckCircle2,
  Download,
  MapPin,
  Plus,
  QrCode,
  RefreshCw,
  Star,
  Ticket,
  Users,
  XCircle,
} from 'lucide-react';
import { apiDownloadBlob, apiFetch } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { cn, formatDateTime, loadOfflineCache, saveOfflineCache } from '../lib/utils.ts';
import { useAuthStore } from '../store/authStore.ts';
import {
  Button,
  EmptyState,
  Input,
  Label,
  Modal,
  QrCanvas,
  Select,
  SkeletonRows,
  Textarea,
} from '../components/ui/Primitives.tsx';

interface EventItem {
  id: string;
  creator_id: string;
  creator_name: string;
  title: string;
  description: string;
  category: string;
  poster_url: string | null;
  venue_room_id: string | null;
  room_name: string | null;
  room_building: string | null;
  venue_text: string | null;
  starts_at: string;
  ends_at: string;
  capacity: number;
  active_registered: number;
  waitlist_count: number;
  checked_in_count: number;
  status: string;
  my_registration_status: string | null;
  my_ticket_code: string | null;
  my_certificate_no: string | null;
  isVolunteer: boolean;
}

interface TicketItem {
  id: string;
  event_id: string;
  status: string;
  ticket_code: string;
  waitlist_position: number | null;
  checked_in_at: string | null;
  title: string;
  category: string;
  starts_at: string;
  ends_at: string;
  venue_text: string | null;
  room_name: string | null;
  event_status: string;
  certificate_no: string | null;
}

interface OfflineScanEntry {
  eventId: string;
  ticketCode: string;
  scannedAt: string;
}

const OFFLINE_SCAN_QUEUE_KEY = 'cc_event_offline_scans_v1';

const FALLBACK_POSTERS: Record<string, string> = {
  TECHNICAL: '/src/assets/images/event_hackathon_1796550401398.jpg',
  WORKSHOP: '/src/assets/images/event_robotics_1796550400827.jpg',
  CULTURAL: '/src/assets/images/event_cultural_1796550401673.jpg',
  CAREER: '/src/assets/images/event_career_1796550401235.jpg',
  SEMINAR: '/src/assets/images/event_career_1796550401235.jpg',
  SPORTS: '/src/assets/images/event_cultural_1796550401673.jpg',
};

export const EventsPage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const canCreate = user?.role === 'ADMIN' || user?.role === 'FACULTY' || Boolean(user?.isOrganizer);

  const [tab, setTab] = useState<'discover' | 'tickets' | 'manage'>('discover');
  const [category, setCategory] = useState('');
  const [events, setEvents] = useState<EventItem[]>([]);
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [rooms, setRooms] = useState<Array<{ id: string; name: string; building: string }>>([]);
  const [loading, setLoading] = useState(true);

  // Selected event modal (Discover)
  const [detailEvent, setDetailEvent] = useState<EventItem | null>(null);
  const [feedbackRating, setFeedbackRating] = useState(5);
  const [feedbackComment, setFeedbackComment] = useState('');

  // Create Event modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newEvent, setNewEvent] = useState({
    title: '',
    description: '',
    category: 'TECHNICAL',
    venueRoomId: '',
    venueText: '',
    startsAt: '',
    endsAt: '',
    capacity: 60,
  });

  // Manage & Check-in state
  const [managedId, setManagedId] = useState<string>('');
  const [roster, setRoster] = useState<
    Array<{ id: string; user_id: string; user_name: string; email: string; roll_no: string | null; status: string; ticket_code: string; checked_in_at: string | null }>
  >([]);
  const [scanCode, setScanCode] = useState('');
  const [scanOutcome, setScanOutcome] = useState<{ result: string; message: string } | null>(null);
  const [volunteerEmail, setVolunteerEmail] = useState('');
  const [offlineQueue, setOfflineQueue] = useState<OfflineScanEntry[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(OFFLINE_SCAN_QUEUE_KEY) || '[]');
    } catch {
      return [];
    }
  });

  const loadEvents = useCallback(async () => {
    setLoading(true);
    try {
      const qs = category ? `?category=${encodeURIComponent(category)}` : '';
      const [evRes, tRes, catRes] = await Promise.all([
        apiFetch<{ events: EventItem[] }>(`/events${qs}`),
        apiFetch<{ tickets: TicketItem[] }>('/my/tickets'),
        apiFetch<{ rooms: Array<{ id: string; name: string; building: string }> }>('/catalog'),
      ]);
      setEvents(evRes.events);
      setTickets(tRes.tickets);
      saveOfflineCache('my_tickets', tRes.tickets);
      setRooms(catRes.rooms);
    } catch {
      const cached = loadOfflineCache<TicketItem[]>('my_tickets');
      if (cached) setTickets(cached.data);
    } finally {
      setLoading(false);
    }
  }, [category]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const manageableEvents = events.filter(
    (e) =>
      user?.role === 'ADMIN' ||
      e.creator_id === user?.id ||
      e.isVolunteer
  );

  useEffect(() => {
    if (tab === 'manage' && !managedId && manageableEvents.length > 0) {
      setManagedId(manageableEvents[0].id);
    }
  }, [tab, managedId, manageableEvents]);

  const loadRoster = useCallback(async (eventId: string) => {
    try {
      const res = await apiFetch<{ registrations: typeof roster }>(`/events/${eventId}/registrations`);
      setRoster(res.registrations);
    } catch {
      setRoster([]);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'manage' || !managedId) return;
    void loadRoster(managedId);
    const socket = getSocket();
    if (!socket) return;
    socket.emit('event:subscribe', managedId);
    const refresh = () => {
      void loadRoster(managedId);
      void loadEvents();
    };
    socket.on('event:checkin', refresh);
    socket.on('event:registration', refresh);
    return () => {
      socket.emit('event:unsubscribe', managedId);
      socket.off('event:checkin', refresh);
      socket.off('event:registration', refresh);
    };
  }, [tab, managedId, loadRoster, loadEvents]);

  const handleRegister = async (eventId: string) => {
    try {
      const res = await apiFetch<{ status: string; waitlistPosition: number | null }>(`/events/${eventId}/register`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.success(
        res.status === 'REGISTERED'
          ? 'Seat confirmed! QR ticket added to My Tickets.'
          : `Added to waitlist (#${res.waitlistPosition}). You will be promoted automatically if a seat opens.`
      );
      await loadEvents();
      setDetailEvent(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  const handleCancelReg = async (eventId: string) => {
    try {
      const res = await apiFetch<{ promotedUserId: string | null }>(`/events/${eventId}/register`, {
        method: 'DELETE',
      });
      toast.success(
        res.promotedUserId
          ? 'Registration cancelled. Next waitlisted student was promoted automatically.'
          : 'Registration cancelled.'
      );
      await loadEvents();
      setDetailEvent(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to cancel registration');
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/events', {
        method: 'POST',
        body: JSON.stringify({
          ...newEvent,
          venueRoomId: newEvent.venueRoomId || null,
          startsAt: new Date(newEvent.startsAt).toISOString(),
          endsAt: new Date(newEvent.endsAt).toISOString(),
          capacity: Number(newEvent.capacity),
        }),
      });
      toast.success(
        user?.role === 'ADMIN'
          ? 'Event created and published LIVE'
          : 'Event submitted for admin approval'
      );
      setCreateOpen(false);
      await loadEvents();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create event');
    }
  };

  const handleApproval = async (eventId: string, status: 'APPROVED' | 'LIVE' | 'REJECTED') => {
    try {
      await apiFetch(`/events/${eventId}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      toast.success(`Event marked ${status}`);
      await loadEvents();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Approval update failed');
    }
  };

  const handleTicketCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managedId || !scanCode.trim()) return;
    const code = scanCode.trim().toUpperCase();

    if (!navigator.onLine) {
      const next = [...offlineQueue, { eventId: managedId, ticketCode: code, scannedAt: new Date().toISOString() }];
      setOfflineQueue(next);
      localStorage.setItem(OFFLINE_SCAN_QUEUE_KEY, JSON.stringify(next));
      setScanOutcome({ result: 'QUEUED', message: `Offline: queued ${code} for batch sync when reconnected.` });
      setScanCode('');
      return;
    }

    try {
      const res = await fetch(`/api/events/${managedId}/check-in`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'CampusConnect',
          Authorization: `Bearer ${useAuthStore.getState().accessToken || ''}`,
        },
        body: JSON.stringify({ ticketCode: code }),
      });
      const json = (await res.json()) as { result: string; message: string };
      setScanOutcome(json);
      setScanCode('');
      if (json.result === 'VALID') {
        toast.success(json.message);
        void loadRoster(managedId);
        void loadEvents();
      } else {
        toast.error(json.message);
      }
    } catch {
      toast.error('Network error while checking in ticket');
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (!managedId) return;
    const items = offlineQueue.filter((i) => i.eventId === managedId);
    if (items.length === 0) return;
    try {
      const res = await apiFetch<{ synced: number }>(`/events/${managedId}/check-in/batch`, {
        method: 'POST',
        body: JSON.stringify({ scans: items }),
      });
      const remaining = offlineQueue.filter((i) => i.eventId !== managedId);
      setOfflineQueue(remaining);
      localStorage.setItem(OFFLINE_SCAN_QUEUE_KEY, JSON.stringify(remaining));
      toast.success(`Synced ${res.synced} offline ticket scan(s)`);
      await loadRoster(managedId);
      await loadEvents();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Batch sync failed');
    }
  };

  const handleAddVolunteer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managedId || !volunteerEmail.trim()) return;
    try {
      await apiFetch(`/events/${managedId}/volunteers`, {
        method: 'POST',
        body: JSON.stringify({ email: volunteerEmail.trim() }),
      });
      toast.success('Volunteer assigned to ticket check-in');
      setVolunteerEmail('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to assign volunteer');
    }
  };

  const handleCompleteAndCerts = async (eventId: string, action: 'complete' | 'certs') => {
    try {
      if (action === 'complete') {
        await apiFetch(`/events/${eventId}/complete`, { method: 'POST' });
        toast.success('Event marked COMPLETED');
      } else {
        const res = await apiFetch<{ issuedCount: number; totalCertificates: number }>(`/events/${eventId}/certificates`, {
          method: 'POST',
        });
        toast.success(`Issued ${res.issuedCount} new certificate(s) (${res.totalCertificates} total for checked-in attendees)`);
      }
      await loadEvents();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    }
  };

  const handleFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailEvent) return;
    try {
      await apiFetch(`/events/${detailEvent.id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ rating: feedbackRating, comment: feedbackComment }),
      });
      toast.success('Thank you! Your event feedback has been recorded.');
      setFeedbackComment('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit feedback');
    }
  };

  const managedEvent = manageableEvents.find((e) => e.id === managedId) || null;
  const queuedForManaged = offlineQueue.filter((i) => i.eventId === managedId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Campus Events & Tickets
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Discover workshops and fests, manage QR tickets offline, and issue verified participation certificates.
          </p>
        </div>
        {canCreate && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            Create Event
          </Button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-6 border-b border-slate-200 dark:border-slate-800 text-sm">
        <button
          type="button"
          onClick={() => setTab('discover')}
          className={cn(
            'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
            tab === 'discover'
              ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          )}
        >
          Discover Events
        </button>
        <button
          type="button"
          onClick={() => setTab('tickets')}
          className={cn(
            'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
            tab === 'tickets'
              ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          )}
        >
          My Tickets & Certificates ({tickets.length})
        </button>
        {manageableEvents.length > 0 && (
          <button
            type="button"
            onClick={() => setTab('manage')}
            className={cn(
              'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
              tab === 'manage'
                ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            )}
          >
            Organizer & Check-In ({manageableEvents.length})
          </button>
        )}
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : tab === 'discover' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {['', 'TECHNICAL', 'WORKSHOP', 'CULTURAL', 'CAREER', 'SEMINAR', 'SPORTS'].map((cat) => (
              <button
                key={cat || 'ALL'}
                type="button"
                onClick={() => setCategory(cat)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                  category === cat
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                {cat || 'All Categories'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {events.map((ev) => {
              const seatsLeft = Math.max(0, ev.capacity - ev.active_registered);
              const poster = ev.poster_url || FALLBACK_POSTERS[ev.category] || FALLBACK_POSTERS.TECHNICAL;
              return (
                <div
                  key={ev.id}
                  className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col"
                >
                  <div className="relative h-44 w-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <img
                      src={poster}
                      alt={ev.title}
                      className="h-full w-full object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).src = FALLBACK_POSTERS.TECHNICAL;
                      }}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-transparent to-transparent" />
                    <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between text-white">
                      <span className="font-mono text-xs font-semibold uppercase tracking-wide">
                        {ev.category} · {ev.status}
                      </span>
                      <span className="font-mono text-xs tabular-nums">
                        {ev.active_registered}/{ev.capacity} seats
                      </span>
                    </div>
                  </div>
                  <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">{ev.title}</h3>
                      <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                        {ev.description}
                      </p>
                      <div className="mt-3 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <div className="flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5" />
                          <span>{formatDateTime(ev.starts_at)}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5" />
                          <span>{ev.room_name || ev.venue_text || 'Main Campus'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                        {ev.my_registration_status
                          ? `Your status: ${ev.my_registration_status}`
                          : seatsLeft > 0
                          ? `${seatsLeft} seat(s) left`
                          : `Full · ${ev.waitlist_count} waitlisted`}
                      </span>
                      <div className="flex items-center gap-2">
                        {user?.role === 'ADMIN' && ev.status === 'PENDING_APPROVAL' && (
                          <Button size="sm" onClick={() => void handleApproval(ev.id, 'LIVE')}>
                            Approve & Go Live
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => setDetailEvent(ev)}>
                          Details
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : tab === 'tickets' ? (
        tickets.length === 0 ? (
          <EmptyState
            title="No active event tickets"
            description="Register for an upcoming workshop or fest to get your offline-ready QR ticket."
          />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {tickets.map((t) => (
              <div
                key={t.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row items-center gap-5"
              >
                <QrCanvas value={t.ticket_code} size={148} className="shrink-0" />
                <div className="min-w-0 flex-1 space-y-2 text-center sm:text-left">
                  <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                    {t.category} · {t.status}
                    {t.waitlist_position ? ` (#${t.waitlist_position})` : ''}
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.title}</h3>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {formatDateTime(t.starts_at)} · {t.room_name || t.venue_text || 'Main Campus'}
                  </div>
                  <div className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-200 select-all">
                    {t.ticket_code}
                  </div>
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => apiDownloadBlob(`/events/${t.event_id}/ics`, `${t.event_id}.ics`)}
                    >
                      <Calendar className="h-3.5 w-3.5" />
                      Add to Calendar
                    </Button>
                    {t.certificate_no && (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            apiDownloadBlob(
                              `/certificates/${encodeURIComponent(t.certificate_no!)}/pdf`,
                              `${t.certificate_no}.pdf`
                            )
                          }
                        >
                          <Award className="h-3.5 w-3.5" />
                          Certificate PDF
                        </Button>
                        <Link
                          to={`/verify/${encodeURIComponent(t.certificate_no)}`}
                          className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                        >
                          Verify ID
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-4 space-y-2.5">
            {manageableEvents.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => setManagedId(ev.id)}
                className={cn(
                  'w-full text-left rounded-xl border p-4 transition-colors cursor-pointer',
                  managedId === ev.id
                    ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                )}
              >
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="font-semibold text-blue-700 dark:text-blue-400">{ev.status}</span>
                  <span className="tabular-nums text-slate-500">
                    {ev.checked_in_count}/{ev.active_registered} in
                  </span>
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{ev.title}</div>
                <div className="mt-1 text-xs text-slate-500">{formatDateTime(ev.starts_at)}</div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-8 space-y-5">
            {managedEvent && (
              <>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                        {managedEvent.category} · {managedEvent.status}
                      </div>
                      <h2 className="text-lg font-bold text-slate-900 dark:text-white">{managedEvent.title}</h2>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {user?.role === 'ADMIN' && managedEvent.status === 'PENDING_APPROVAL' && (
                        <>
                          <Button size="sm" onClick={() => void handleApproval(managedEvent.id, 'LIVE')}>
                            Approve & Publish
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => void handleApproval(managedEvent.id, 'REJECTED')}>
                            Reject
                          </Button>
                        </>
                      )}
                      {managedEvent.status !== 'COMPLETED' && (
                        <Button size="sm" variant="outline" onClick={() => void handleCompleteAndCerts(managedEvent.id, 'complete')}>
                          Mark Completed
                        </Button>
                      )}
                      {managedEvent.status === 'COMPLETED' && (
                        <Button size="sm" onClick={() => void handleCompleteAndCerts(managedEvent.id, 'certs')}>
                          <Award className="h-4 w-4" />
                          Issue Certificates
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Live Counters */}
                  <div className="grid grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800 pt-4">
                    <div>
                      <div className="text-xs text-slate-500">Registered</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                        {managedEvent.active_registered}/{managedEvent.capacity}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500">Checked In</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {managedEvent.checked_in_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500">Waitlisted</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
                        {managedEvent.waitlist_count}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Volunteer Ticket Check-In Scanner + Offline Queue */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                      <QrCode className="h-4 w-4 text-blue-700 dark:text-blue-400" />
                      Ticket Check-In Scanner (Offline-Resilient)
                    </div>
                    {queuedForManaged.length > 0 && (
                      <Button size="sm" variant="secondary" onClick={handleSyncOfflineQueue}>
                        <RefreshCw className="h-3.5 w-3.5" />
                        Sync Offline Scans ({queuedForManaged.length})
                      </Button>
                    )}
                  </div>

                  <form onSubmit={handleTicketCheckIn} className="flex gap-2">
                    <Input
                      value={scanCode}
                      onChange={(e) => setScanCode(e.target.value)}
                      placeholder="Scan or enter HMAC ticket code (e.g., TKT-...)"
                      className="font-mono text-xs"
                    />
                    <Button type="submit">Validate & Check In</Button>
                  </form>

                  {scanOutcome && (
                    <div
                      className={cn(
                        'rounded-lg border p-3.5 flex items-center gap-2.5 text-sm font-medium',
                        scanOutcome.result === 'VALID'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
                      )}
                    >
                      {scanOutcome.result === 'VALID' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0" />
                      )}
                      <span>
                        <strong>{scanOutcome.result}:</strong> {scanOutcome.message}
                      </span>
                    </div>
                  )}

                  {/* Assign volunteer */}
                  <form onSubmit={handleAddVolunteer} className="flex gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
                    <Input
                      value={volunteerEmail}
                      onChange={(e) => setVolunteerEmail(e.target.value)}
                      placeholder="Assign check-in volunteer by email (e.g., student@campus.edu)"
                    />
                    <Button type="submit" variant="outline" size="sm">
                      Add Volunteer
                    </Button>
                  </form>
                </div>

                {/* Attendee Roster */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-3 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Registrations Roster ({roster.length})
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {roster.map((r) => (
                      <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs">
                        <div>
                          <div className="font-semibold text-slate-900 dark:text-white">{r.user_name}</div>
                          <div className="font-mono text-slate-500">
                            {r.roll_no || r.email} · {r.ticket_code}
                          </div>
                        </div>
                        <span
                          className={cn(
                            'font-semibold',
                            r.status === 'CHECKED_IN'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : r.status === 'WAITLISTED'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-600 dark:text-slate-300'
                          )}
                        >
                          {r.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Event Detail & Registration Modal */}
      <Modal
        open={Boolean(detailEvent)}
        onClose={() => setDetailEvent(null)}
        title={detailEvent?.title || ''}
        description={
          detailEvent
            ? `${detailEvent.category} · Organized by ${detailEvent.creator_name} · ${formatDateTime(detailEvent.starts_at)}`
            : undefined
        }
      >
        {detailEvent && (
          <div className="space-y-4">
            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              {detailEvent.description}
            </p>
            <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 text-xs">
              <div>
                <div className="text-slate-500">Venue</div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {detailEvent.room_name || detailEvent.venue_text || 'Main Campus'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Seats Filled</div>
                <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {detailEvent.active_registered} / {detailEvent.capacity}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {detailEvent.status !== 'COMPLETED' &&
                (!detailEvent.my_registration_status || detailEvent.my_registration_status === 'CANCELLED') && (
                  <Button onClick={() => void handleRegister(detailEvent.id)}>
                    <Ticket className="h-4 w-4" />
                    {detailEvent.active_registered < detailEvent.capacity ? 'Register Now' : 'Join Waitlist'}
                  </Button>
                )}
              {(detailEvent.my_registration_status === 'REGISTERED' ||
                detailEvent.my_registration_status === 'WAITLISTED') && (
                <Button variant="danger" onClick={() => void handleCancelReg(detailEvent.id)}>
                  Cancel Registration
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => apiDownloadBlob(`/events/${detailEvent.id}/ics`, `${detailEvent.id}.ics`)}
              >
                <Download className="h-4 w-4" />
                Download .ics
              </Button>
            </div>

            {detailEvent.my_registration_status === 'CHECKED_IN' && (
              <form onSubmit={handleFeedback} className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                  <Star className="h-4 w-4 text-amber-500" />
                  Submit Attendee Feedback
                </div>
                <div className="flex items-center gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setFeedbackRating(n)}
                      className={cn(
                        'h-8 w-8 rounded-lg font-mono text-xs font-semibold border cursor-pointer',
                        feedbackRating >= n
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'border-slate-200 dark:border-slate-700 text-slate-500'
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <Textarea
                  rows={2}
                  value={feedbackComment}
                  onChange={(e) => setFeedbackComment(e.target.value)}
                  placeholder="Share what worked well or what could improve…"
                />
                <Button size="sm" type="submit">
                  Submit Feedback
                </Button>
              </form>
            )}
          </div>
        )}
      </Modal>

      {/* Create Event Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Campus Event"
        description="Venue room selection automatically checks for clashes against timetable slots and other events."
      >
        <form onSubmit={handleCreateEvent} className="space-y-4">
          <div>
            <Label>Event Title</Label>
            <Input
              value={newEvent.title}
              onChange={(e) => setNewEvent((p) => ({ ...p, title: e.target.value }))}
              placeholder="e.g., Cloud Native Systems Workshop"
              required
            />
          </div>
          <div>
            <Label>Description</Label>
            <Textarea
              rows={3}
              value={newEvent.description}
              onChange={(e) => setNewEvent((p) => ({ ...p, description: e.target.value }))}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Category</Label>
              <Select
                value={newEvent.category}
                onChange={(e) => setNewEvent((p) => ({ ...p, category: e.target.value }))}
              >
                <option value="TECHNICAL">TECHNICAL</option>
                <option value="WORKSHOP">WORKSHOP</option>
                <option value="CULTURAL">CULTURAL</option>
                <option value="CAREER">CAREER</option>
                <option value="SEMINAR">SEMINAR</option>
                <option value="SPORTS">SPORTS</option>
              </Select>
            </div>
            <div>
              <Label>Capacity</Label>
              <Input
                type="number"
                min={2}
                max={2000}
                value={newEvent.capacity}
                onChange={(e) => setNewEvent((p) => ({ ...p, capacity: Number(e.target.value) }))}
                required
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Campus Room (Clash-Checked)</Label>
              <Select
                value={newEvent.venueRoomId}
                onChange={(e) => setNewEvent((p) => ({ ...p, venueRoomId: e.target.value }))}
              >
                <option value="">Custom outdoor / open venue</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.building})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Venue Label</Label>
              <Input
                value={newEvent.venueText}
                onChange={(e) => setNewEvent((p) => ({ ...p, venueText: e.target.value }))}
                placeholder="e.g., Main Auditorium"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Starts At</Label>
              <Input
                type="datetime-local"
                value={newEvent.startsAt}
                onChange={(e) => setNewEvent((p) => ({ ...p, startsAt: e.target.value }))}
                required
              />
            </div>
            <div>
              <Label>Ends At</Label>
              <Input
                type="datetime-local"
                value={newEvent.endsAt}
                onChange={(e) => setNewEvent((p) => ({ ...p, endsAt: e.target.value }))}
                required
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Submit Event</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

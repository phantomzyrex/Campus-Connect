import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Eye, Megaphone, Pin, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { cn, formatDateTime } from '../lib/utils.ts';
import { useAuthStore } from '../store/authStore.ts';
import {
  Button,
  EmptyState,
  Input,
  Label,
  Modal,
  Select,
  SkeletonRows,
  Textarea,
} from '../components/ui/Primitives.tsx';

interface AnnouncementItem {
  id: string;
  author_id: string;
  author_name: string;
  author_role: string;
  title: string;
  body: string;
  target: { scope: string; targetId?: string; targetLabel?: string };
  priority: 'NORMAL' | 'URGENT';
  pinned: boolean;
  read_count: number;
  isRead: boolean;
  canViewReaders: boolean;
  created_at: string;
}

interface ReadersResponse {
  announcementId: string;
  title: string;
  targetedTotal: number;
  readCount: number;
  unreadCount: number;
  readers: Array<{ user_id: string; name: string; email: string; role: string; roll_no: string | null; read_at: string }>;
  unreadUsers: Array<{ user_id: string; name: string; email: string; role: string; roll_no: string | null }>;
}

export const AnnouncementsPage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const canCreate = user?.role === 'ADMIN' || user?.role === 'FACULTY';

  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [composeOpen, setComposeOpen] = useState(false);
  const [readersData, setReadersData] = useState<ReadersResponse | null>(null);

  const [catalog, setCatalog] = useState<{
    departments: Array<{ id: string; code: string; name: string }>;
    sections: Array<{ id: string; name: string }>;
    courses: Array<{ id: string; code: string; name: string }>;
  } | null>(null);

  const [form, setForm] = useState({
    title: '',
    body: '',
    scope: 'ALL' as 'ALL' | 'DEPARTMENT' | 'SECTION' | 'COURSE',
    targetId: '',
    priority: 'NORMAL' as 'NORMAL' | 'URGENT',
    pinned: false,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [annRes, catRes] = await Promise.all([
        apiFetch<{ announcements: AnnouncementItem[] }>('/announcements'),
        apiFetch<NonNullable<typeof catalog>>('/catalog'),
      ]);
      setItems(annRes.announcements);
      setCatalog(catRes);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load announcements');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const socket = getSocket();
    if (!socket) return;
    const onNew = () => void load();
    socket.on('announcement:new', onNew);
    return () => {
      socket.off('announcement:new', onNew);
    };
  }, [load]);

  const handleMarkRead = async (id: string) => {
    try {
      await apiFetch(`/announcements/${id}/read`, { method: 'POST' });
      setItems((prev) =>
        prev.map((a) => (a.id === id && !a.isRead ? { ...a, isRead: true, read_count: a.read_count + 1 } : a))
      );
    } catch {
      // ignore
    }
  };

  const handleOpenReaders = async (id: string) => {
    try {
      const res = await apiFetch<ReadersResponse>(`/announcements/${id}/readers`);
      setReadersData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to fetch read receipts');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let targetLabel = 'Entire Campus';
      if (form.scope === 'DEPARTMENT') {
        targetLabel = catalog?.departments.find((d) => d.id === form.targetId)?.name || 'Department';
      } else if (form.scope === 'SECTION') {
        targetLabel = catalog?.sections.find((s) => s.id === form.targetId)?.name || 'Section';
      } else if (form.scope === 'COURSE') {
        targetLabel = catalog?.courses.find((c) => c.id === form.targetId)?.code || 'Course';
      }

      await apiFetch('/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          body: form.body,
          priority: form.priority,
          pinned: form.pinned,
          target: {
            scope: form.scope,
            targetId: form.scope === 'ALL' ? undefined : form.targetId,
            targetLabel,
          },
        }),
      });
      toast.success('Announcement published and notifications dispatched');
      setComposeOpen(false);
      setForm({ title: '', body: '', scope: 'ALL', targetId: '', priority: 'NORMAL', pinned: false });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post announcement');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/announcements/${id}`, { method: 'DELETE' });
      toast.success('Announcement deleted');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Campus Announcements
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Official academic notices, exam schedules, and section alerts with delivery read receipts.
          </p>
        </div>
        {canCreate && (
          <Button onClick={() => setComposeOpen(true)}>
            <Plus className="h-4 w-4" />
            Post Announcement
          </Button>
        )}
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : items.length === 0 ? (
        <EmptyState title="No active notices" description="You are caught up on all campus announcements." />
      ) : (
        <div className="space-y-3">
          {items.map((a) => (
            <article
              key={a.id}
              className={cn(
                'rounded-xl border bg-white dark:bg-slate-900 p-5 transition-colors',
                a.priority === 'URGENT'
                  ? 'border-red-300 dark:border-red-900/70'
                  : 'border-slate-200 dark:border-slate-800'
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {a.pinned && (
                      <span className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400">
                        <Pin className="h-3.5 w-3.5" />
                        Pinned
                      </span>
                    )}
                    {a.priority === 'URGENT' && (
                      <span className="font-mono font-semibold text-red-600 dark:text-red-400">URGENT</span>
                    )}
                    <span className="text-slate-500 dark:text-slate-400">
                      Audience: {a.target.targetLabel || a.target.scope} · By {a.author_name} ({a.author_role}) ·{' '}
                      {formatDateTime(a.created_at)}
                    </span>
                  </div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">{a.title}</h2>
                </div>

                <div className="flex items-center gap-2">
                  {!a.isRead ? (
                    <Button size="sm" variant="outline" onClick={() => void handleMarkRead(a.id)}>
                      <Check className="h-3.5 w-3.5" />
                      Acknowledge Read
                    </Button>
                  ) : (
                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Read</span>
                  )}
                  {a.canViewReaders && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => void handleOpenReaders(a.id)}>
                        <Eye className="h-3.5 w-3.5" />
                        Readers ({a.read_count})
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Delete announcement"
                        onClick={() => void handleDelete(a.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-500" />
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <p className="mt-3 text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                {a.body}
              </p>
            </article>
          ))}
        </div>
      )}

      {/* Compose Announcement Modal */}
      <Modal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        title="Publish Campus Announcement"
        description="Targeted users receive real-time in-app notifications immediately."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <Label>Headline</Label>
            <Input
              value={form.title}
              onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
              placeholder="e.g., Mid-Semester Exam Seating Chart Published"
              required
            />
          </div>
          <div>
            <Label>Message Body</Label>
            <Textarea
              rows={4}
              value={form.body}
              onChange={(e) => setForm((p) => ({ ...p, body: e.target.value }))}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Target Scope</Label>
              <Select
                value={form.scope}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    scope: e.target.value as typeof form.scope,
                    targetId: '',
                  }))
                }
              >
                <option value="ALL">Entire Institution</option>
                <option value="DEPARTMENT">Specific Department</option>
                <option value="SECTION">Specific Section</option>
                <option value="COURSE">Specific Course</option>
              </Select>
            </div>
            <div>
              <Label>Priority</Label>
              <Select
                value={form.priority}
                onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value as 'NORMAL' | 'URGENT' }))}
              >
                <option value="NORMAL">Normal</option>
                <option value="URGENT">Urgent</option>
              </Select>
            </div>
          </div>

          {form.scope !== 'ALL' && (
            <div>
              <Label>Target Audience</Label>
              <Select
                value={form.targetId}
                onChange={(e) => setForm((p) => ({ ...p, targetId: e.target.value }))}
                required
              >
                <option value="">Select target…</option>
                {form.scope === 'DEPARTMENT' &&
                  catalog?.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.code} — {d.name}
                    </option>
                  ))}
                {form.scope === 'SECTION' &&
                  catalog?.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                {form.scope === 'COURSE' &&
                  catalog?.courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.name}
                    </option>
                  ))}
              </Select>
            </div>
          )}

          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={form.pinned}
              onChange={(e) => setForm((p) => ({ ...p, pinned: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300"
            />
            Pin announcement to top of notice board
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setComposeOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">
              <Megaphone className="h-4 w-4" />
              Publish Notice
            </Button>
          </div>
        </form>
      </Modal>

      {/* Read Receipts Modal */}
      <Modal
        open={Boolean(readersData)}
        onClose={() => setReadersData(null)}
        title="Announcement Read Receipts"
        description={readersData?.title}
        maxWidth="max-w-2xl"
      >
        {readersData && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 text-center">
              <div>
                <div className="text-xs text-slate-500">Targeted</div>
                <div className="font-mono text-lg font-bold tabular-nums">{readersData.targetedTotal}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Read</div>
                <div className="font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {readersData.readCount}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Unread</div>
                <div className="font-mono text-lg font-bold tabular-nums text-amber-700 dark:text-amber-400">
                  {readersData.unreadCount}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Read By ({readersData.readers.length})
                </h3>
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                  {readersData.readers.map((r) => (
                    <div key={r.user_id} className="px-3 py-2 text-xs">
                      <div className="font-medium text-slate-900 dark:text-white">{r.name}</div>
                      <div className="text-slate-500 font-mono">
                        {r.roll_no || r.role} · {formatDateTime(r.read_at)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Pending Read ({readersData.unreadUsers.length})
                </h3>
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                  {readersData.unreadUsers.map((u) => (
                    <div key={u.user_id} className="px-3 py-2 text-xs">
                      <div className="font-medium text-slate-900 dark:text-white">{u.name}</div>
                      <div className="text-slate-500 font-mono">{u.roll_no || u.email}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

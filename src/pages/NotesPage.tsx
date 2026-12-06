import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Bookmark,
  Check,
  Download,
  ExternalLink,
  FileText,
  Flag,
  FolderOpen,
  MessageSquare,
  Search,
  ThumbsUp,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { cn, formatBytes, formatDateTime, formatShortDate } from '../lib/utils.ts';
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

interface NoteItem {
  id: string;
  course_id: string;
  course_code: string;
  course_name: string;
  folder_id: string | null;
  folder_title: string | null;
  uploader_id: string;
  uploader_name: string;
  uploader_role: string;
  title: string;
  description: string;
  tags: string[];
  file_key: string | null;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: number;
  external_url: string | null;
  status: string;
  version: number;
  downloads: number;
  vote_count: number;
  comment_count: number;
  userVoted: boolean;
  userBookmarked: boolean;
  created_at: string;
}

interface NoteDetailResponse {
  note: NoteItem;
  versions: Array<{ id: string; version: number; original_filename: string; size_bytes: number; created_at: string }>;
  comments: Array<{
    id: string;
    user_name: string;
    user_role: string;
    parent_id: string | null;
    text: string;
    created_at: string;
  }>;
}

export const NotesPage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const canModerate = user?.role === 'FACULTY' || user?.role === 'ADMIN';

  const [tab, setTab] = useState<'library' | 'my' | 'moderation'>('library');
  const [courses, setCourses] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [selectedCourse, setSelectedCourse] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Selected note detail & in-browser preview
  const [activeNote, setActiveNote] = useState<NoteDetailResponse | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCourseId, setUploadCourseId] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [uploadExternalUrl, setUploadExternalUrl] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Report modal
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');

  // My uploads & Moderation data
  const [myData, setMyData] = useState<{
    notes: NoteItem[];
    storage: { usedBytes: number; quotaBytes: number };
  } | null>(null);
  const [modQueue, setModQueue] = useState<{
    queue: Array<NoteItem & { open_reports: number }>;
    reports: Array<{ id: string; note_id: string; note_title: string; reporter_name: string; reason: string; created_at: string }>;
  } | null>(null);

  useEffect(() => {
    apiFetch<{ courses: Array<{ id: string; code: string; name: string }> }>('/catalog')
      .then((res) => {
        setCourses(res.courses);
        if (res.courses.length > 0) setUploadCourseId(res.courses[0].id);
      })
      .catch(() => {});
  }, []);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (sort) qs.set('sort', sort);
      if (bookmarkedOnly) qs.set('bookmarked', '1');
      const res = await apiFetch<{ notes: NoteItem[] }>(`/courses/${selectedCourse}/notes?${qs.toString()}`);
      setNotes(res.notes);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load notes');
    } finally {
      setLoading(false);
    }
  }, [selectedCourse, search, sort, bookmarkedOnly]);

  const loadMyUploads = useCallback(async () => {
    try {
      const res = await apiFetch<NonNullable<typeof myData>>('/my/notes');
      setMyData(res);
    } catch {
      // ignore
    }
  }, []);

  const loadModeration = useCallback(async () => {
    if (!canModerate) return;
    try {
      const res = await apiFetch<NonNullable<typeof modQueue>>('/moderation/notes');
      setModQueue(res);
    } catch {
      // ignore
    }
  }, [canModerate]);

  useEffect(() => {
    if (tab === 'library') void loadLibrary();
    else if (tab === 'my') void loadMyUploads();
    else if (tab === 'moderation') void loadModeration();
  }, [tab, loadLibrary, loadMyUploads, loadModeration]);

  const openNoteDetail = async (id: string) => {
    try {
      const detail = await apiFetch<NoteDetailResponse>(`/notes/${id}`);
      setActiveNote(detail);
      setPreviewUrl(null);
      if (detail.note.file_key) {
        const dl = await apiFetch<{ url?: string }>(`/notes/${id}/download?inline=1`);
        if (dl.url) setPreviewUrl(dl.url);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to open note');
    }
  };

  const handleDownload = async (id: string) => {
    try {
      const dl = await apiFetch<{ url?: string; externalUrl?: string; filename?: string }>(`/notes/${id}/download`);
      if (dl.url) {
        const a = document.createElement('a');
        a.href = dl.url;
        a.download = dl.filename || 'note';
        document.body.appendChild(a);
        a.click();
        a.remove();
        void loadLibrary();
      } else if (dl.externalUrl) {
        window.location.href = dl.externalUrl;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download failed');
    }
  };

  const handleVote = async (id: string) => {
    try {
      const res = await apiFetch<{ voted: boolean; voteCount: number }>(`/notes/${id}/vote`, { method: 'POST' });
      setNotes((prev) =>
        prev.map((n) => (n.id === id ? { ...n, userVoted: res.voted, vote_count: res.voteCount } : n))
      );
      if (activeNote?.note.id === id) {
        setActiveNote((prev) =>
          prev ? { ...prev, note: { ...prev.note, userVoted: res.voted, vote_count: res.voteCount } } : null
        );
      }
    } catch {
      // ignore
    }
  };

  const handleBookmark = async (id: string) => {
    try {
      const res = await apiFetch<{ bookmarked: boolean }>(`/notes/${id}/bookmark`, { method: 'POST' });
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, userBookmarked: res.bookmarked } : n)));
      if (activeNote?.note.id === id) {
        setActiveNote((prev) =>
          prev ? { ...prev, note: { ...prev.note, userBookmarked: res.bookmarked } } : null
        );
      }
      toast.success(res.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks');
    } catch {
      // ignore
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadCourseId) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('title', uploadTitle);
      fd.append('description', uploadDesc);
      fd.append('tags', uploadTags);
      if (uploadExternalUrl.trim()) fd.append('externalUrl', uploadExternalUrl.trim());
      if (uploadFile) fd.append('file', uploadFile);

      const res = await apiFetch<{ message: string }>(`/courses/${uploadCourseId}/notes`, {
        method: 'POST',
        body: fd,
      });
      toast.success(res.message);
      setUploadOpen(false);
      setUploadTitle('');
      setUploadDesc('');
      setUploadTags('');
      setUploadExternalUrl('');
      setUploadFile(null);
      await loadLibrary();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNote || !commentText.trim()) return;
    try {
      await apiFetch(`/notes/${activeNote.note.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ text: commentText.trim(), parentId: replyTo }),
      });
      setCommentText('');
      setReplyTo(null);
      await openNoteDetail(activeNote.note.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to post comment');
    }
  };

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTargetId || !reportReason.trim()) return;
    try {
      await apiFetch(`/notes/${reportTargetId}/report`, {
        method: 'POST',
        body: JSON.stringify({ reason: reportReason.trim() }),
      });
      toast.success('Note flagged for faculty review');
      setReportTargetId(null);
      setReportReason('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit report');
    }
  };

  const handleModerate = async (noteId: string, action: 'APPROVE' | 'REJECT' | 'TAKE_DOWN' | 'RESTORE') => {
    try {
      await apiFetch(`/moderation/notes/${noteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      });
      toast.success(`Note updated (${action})`);
      await loadModeration();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Moderation failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Study Notes & Course Library
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Access verified lecture slides, lab guides, and peer study notes scoped to your courses.
          </p>
        </div>
        <Button onClick={() => setUploadOpen(true)}>
          <Upload className="h-4 w-4" />
          Upload Note
        </Button>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-6 border-b border-slate-200 dark:border-slate-800 text-sm">
        <button
          type="button"
          onClick={() => setTab('library')}
          className={cn(
            'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
            tab === 'library'
              ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          )}
        >
          Course Library
        </button>
        <button
          type="button"
          onClick={() => setTab('my')}
          className={cn(
            'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
            tab === 'my'
              ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          )}
        >
          My Uploads & Quota
        </button>
        {canModerate && (
          <button
            type="button"
            onClick={() => setTab('moderation')}
            className={cn(
              'pb-3 font-medium border-b-2 -mb-px cursor-pointer',
              tab === 'moderation'
                ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            )}
          >
            Moderation Queue
          </button>
        )}
      </div>

      {tab === 'library' && (
        <>
          {/* Filters */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-4 relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, tag, or filename…"
                className="pl-9"
              />
            </div>
            <div className="md:col-span-3">
              <Select value={selectedCourse} onChange={(e) => setSelectedCourse(e.target.value)} aria-label="Course filter">
                <option value="all">All accessible courses</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="md:col-span-3">
              <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort notes">
                <option value="newest">Newest first</option>
                <option value="downloads">Most downloaded</option>
                <option value="top">Top upvoted</option>
              </Select>
            </div>
            <div className="md:col-span-2 flex items-center">
              <Button
                variant={bookmarkedOnly ? 'secondary' : 'outline'}
                className="w-full"
                onClick={() => setBookmarkedOnly((v) => !v)}
              >
                <Bookmark className="h-4 w-4" />
                Saved
              </Button>
            </div>
          </div>

          {/* Split Library + Preview */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className={cn('space-y-3', activeNote ? 'lg:col-span-5' : 'lg:col-span-12')}>
              {loading ? (
                <SkeletonRows rows={4} />
              ) : notes.length === 0 ? (
                <EmptyState
                  title="No study notes match your filter"
                  description="Try clearing the search query or upload the first note for this course."
                />
              ) : (
                <div className={cn('grid gap-3', activeNote ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3')}>
                  {notes.map((n) => (
                    <div
                      key={n.id}
                      onClick={() => void openNoteDetail(n.id)}
                      className={cn(
                        'rounded-xl border p-4 transition-colors cursor-pointer bg-white dark:bg-slate-900',
                        activeNote?.note.id === n.id
                          ? 'border-blue-600 ring-1 ring-blue-600/20'
                          : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                          {n.course_code}
                          {n.folder_title ? ` · ${n.folder_title}` : ''}
                        </div>
                        {n.status !== 'PUBLISHED' && (
                          <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                            {n.status}
                          </span>
                        )}
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-white line-clamp-2">
                        {n.title}
                      </h3>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                        {n.description || 'No summary provided.'}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>
                          {n.uploader_name} · v{n.version} · {formatBytes(n.size_bytes)}
                        </span>
                        <span className="font-mono tabular-nums">
                          {n.vote_count}↑ · {n.downloads}↓
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {activeNote && (
              <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                      {activeNote.note.course_code} · Version {activeNote.note.version} · {formatShortDate(activeNote.note.created_at)}
                    </div>
                    <h2 className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                      {activeNote.note.title}
                    </h2>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {activeNote.note.description}
                    </p>
                    {activeNote.note.tags.length > 0 && (
                      <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                        Tags: {activeNote.note.tags.join(' · ')}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveNote(null)}
                    aria-label="Close preview"
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Action bar */}
                <div className="flex flex-wrap items-center gap-2 border-y border-slate-100 dark:border-slate-800 py-3">
                  <Button size="sm" onClick={() => void handleDownload(activeNote.note.id)}>
                    {activeNote.note.file_key ? <Download className="h-4 w-4" /> : <ExternalLink className="h-4 w-4" />}
                    {activeNote.note.file_key ? 'Download Signed File' : 'Open Resource'}
                  </Button>
                  <Button
                    size="sm"
                    variant={activeNote.note.userVoted ? 'secondary' : 'outline'}
                    onClick={() => void handleVote(activeNote.note.id)}
                  >
                    <ThumbsUp className="h-3.5 w-3.5" />
                    Helpful ({activeNote.note.vote_count})
                  </Button>
                  <Button
                    size="sm"
                    variant={activeNote.note.userBookmarked ? 'secondary' : 'outline'}
                    onClick={() => void handleBookmark(activeNote.note.id)}
                  >
                    <Bookmark className="h-3.5 w-3.5" />
                    {activeNote.note.userBookmarked ? 'Bookmarked' : 'Bookmark'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setReportTargetId(activeNote.note.id)}
                  >
                    <Flag className="h-3.5 w-3.5" />
                    Report
                  </Button>
                </div>

                {/* In-browser PDF / Image Preview */}
                {previewUrl && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-slate-950">
                    {activeNote.note.mime_type?.startsWith('image/') ? (
                      <img src={previewUrl} alt={activeNote.note.title} className="max-h-96 w-full object-contain" />
                    ) : activeNote.note.mime_type === 'application/pdf' ? (
                      <iframe
                        src={previewUrl}
                        title={activeNote.note.title}
                        className="h-96 w-full"
                      />
                    ) : (
                      <div className="p-6 text-center text-xs text-slate-500">
                        <FileText className="h-6 w-6 mx-auto mb-2 text-slate-400" />
                        Inline preview available for PDF and image files. Use Download above for{' '}
                        <span className="font-mono">{activeNote.note.original_filename}</span>.
                      </div>
                    )}
                  </div>
                )}

                {/* Version history (faculty & uploader) */}
                {activeNote.versions.length > 0 && (
                  <div className="space-y-1.5">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Version History</h3>
                    {activeNote.versions.map((v) => (
                      <div key={v.id} className="flex items-center justify-between text-xs text-slate-500">
                        <span className="font-mono">
                          v{v.version} · {v.original_filename}
                        </span>
                        <span className="tabular-nums">
                          {formatBytes(v.size_bytes)} · {formatShortDate(v.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Threaded Q&A Comments */}
                <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <MessageSquare className="h-4 w-4" />
                    Questions & Clarifications ({activeNote.comments.length})
                  </div>

                  <div className="space-y-2.5 max-h-60 overflow-y-auto">
                    {activeNote.comments.map((c) => (
                      <div
                        key={c.id}
                        className={cn(
                          'rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs',
                          c.parent_id ? 'ml-6 bg-slate-50 dark:bg-slate-800/40' : ''
                        )}
                      >
                        <div className="flex items-center justify-between text-slate-500">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {c.user_name} · <span className="font-normal">{c.user_role}</span>
                          </span>
                          <span>{formatDateTime(c.created_at)}</span>
                        </div>
                        <p className="mt-1 text-slate-700 dark:text-slate-300">{c.text}</p>
                        {!c.parent_id && (
                          <button
                            type="button"
                            onClick={() => setReplyTo(c.id)}
                            className="mt-1.5 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline"
                          >
                            Reply
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  <form onSubmit={handlePostComment} className="space-y-2">
                    {replyTo && (
                      <div className="flex items-center justify-between text-xs text-blue-700 dark:text-blue-400">
                        <span>Replying to thread…</span>
                        <button type="button" onClick={() => setReplyTo(null)} className="underline">
                          Cancel reply
                        </button>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Input
                        value={commentText}
                        onChange={(e) => setCommentText(e.target.value)}
                        placeholder="Ask a question or share an exam tip…"
                      />
                      <Button type="submit" size="sm" disabled={!commentText.trim()}>
                        Post
                      </Button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'my' && myData && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold text-slate-900 dark:text-white">Personal Upload Quota</span>
              <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                {formatBytes(myData.storage.usedBytes)} / {formatBytes(myData.storage.quotaBytes)}
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-blue-700 dark:bg-blue-500"
                style={{
                  width: `${Math.min(100, (myData.storage.usedBytes / myData.storage.quotaBytes) * 100)}%`,
                }}
              />
            </div>
          </div>

          {myData.notes.length === 0 ? (
            <EmptyState title="No uploads yet" description="Share study guides or lab sheets with your classmates." />
          ) : (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
              {myData.notes.map((n) => (
                <div key={n.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div>
                    <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                      {n.course_code} · v{n.version}
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">{n.title}</div>
                    <div className="text-xs text-slate-500">
                      {formatBytes(n.size_bytes)} · {n.downloads} downloads · {n.vote_count} upvotes
                    </div>
                  </div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">{n.status}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'moderation' && canModerate && modQueue && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4 text-sm font-semibold text-slate-900 dark:text-white">
              Pending & Reported Notes ({modQueue.queue.length})
            </div>
            {modQueue.queue.length === 0 ? (
              <div className="p-6">
                <EmptyState title="Moderation queue is clear" description="No pending student uploads or open reports." />
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {modQueue.queue.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                    <div>
                      <div className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-400">
                        {item.course_code} · {item.status}
                        {item.open_reports > 0 ? ` · ${item.open_reports} open report(s)` : ''}
                      </div>
                      <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">{item.title}</div>
                      <div className="text-xs text-slate-500">
                        Uploaded by {item.uploader_name} · {formatShortDate(item.created_at)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" onClick={() => void handleModerate(item.id, 'APPROVE')}>
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => void handleModerate(item.id, 'REJECT')}>
                        Reject
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void handleModerate(item.id, 'TAKE_DOWN')}>
                        Take Down
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Upload Note Modal */}
      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Study Note"
        description="PDF, DOCX, PPTX, Markdown, PNG/JPG, or ZIP (validated server-side by extension, MIME, and magic bytes)."
      >
        <form onSubmit={handleUpload} className="space-y-4">
          <div>
            <Label>Course</Label>
            <Select value={uploadCourseId} onChange={(e) => setUploadCourseId(e.target.value)} required>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Title</Label>
            <Input
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              placeholder="e.g., Unit 3 — B+ Trees & Indexing Summary"
              required
            />
          </div>
          <div>
            <Label>Description</Label>
            <Textarea
              rows={3}
              value={uploadDesc}
              onChange={(e) => setUploadDesc(e.target.value)}
              placeholder="Briefly explain what topics or exam questions this note covers."
            />
          </div>
          <div>
            <Label>Tags (comma-separated)</Label>
            <Input
              value={uploadTags}
              onChange={(e) => setUploadTags(e.target.value)}
              placeholder="midterm, indexing, slides"
            />
          </div>
          <div>
            <Label>Attach File (optional if sharing a link)</Label>
            <Input
              type="file"
              accept=".pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.md,.txt,.zip"
              onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              className="py-2"
            />
          </div>
          <div>
            <Label>External Resource URL (optional)</Label>
            <Input
              type="url"
              value={uploadExternalUrl}
              onChange={(e) => setUploadExternalUrl(e.target.value)}
              placeholder="https://..."
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setUploadOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={uploading}>
              {uploading ? 'Uploading…' : 'Submit Note'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Report Modal */}
      <Modal
        open={Boolean(reportTargetId)}
        onClose={() => setReportTargetId(null)}
        title="Report Study Material"
        description="Reported notes are routed to course faculty and administrators."
      >
        <form onSubmit={handleReport} className="space-y-4">
          <div>
            <Label>Reason</Label>
            <Textarea
              rows={3}
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="Explain why this file should be reviewed (e.g., copyright, off-topic, unreadable scan)."
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setReportTargetId(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger">
              Submit Report
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

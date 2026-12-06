import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, FileText, Plus, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { cn, formatDateTime, todayIsoDate } from '../lib/utils.ts';
import { useAuthStore } from '../store/authStore.ts';
import {
  Button,
  EmptyState,
  Input,
  Label,
  Modal,
  SkeletonRows,
  Textarea,
} from '../components/ui/Primitives.tsx';

interface LeaveItem {
  id: string;
  student_id: string;
  student_name?: string;
  roll_no?: string;
  section_name?: string;
  from_date: string;
  to_date: string;
  reason: string;
  attachment_name: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewer_name: string | null;
  review_comment: string | null;
  created_at: string;
}

export const LeavePage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const isStudent = user?.role === 'STUDENT';

  const [requests, setRequests] = useState<LeaveItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [applyOpen, setApplyOpen] = useState(false);

  const [fromDate, setFromDate] = useState(todayIsoDate());
  const [toDate, setToDate] = useState(todayIsoDate());
  const [reason, setReason] = useState('');
  const [attachmentName, setAttachmentName] = useState('');

  const [reviewCommentById, setReviewCommentById] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const endpoint = isStudent ? '/leave/me' : '/leave/pending';
      const res = await apiFetch<{ requests: LeaveItem[] }>(endpoint);
      setRequests(res.requests);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load leave requests');
    } finally {
      setLoading(false);
    }
  }, [isStudent]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/leave', {
        method: 'POST',
        body: JSON.stringify({
          fromDate,
          toDate,
          reason,
          attachmentName: attachmentName || undefined,
        }),
      });
      toast.success('Leave application submitted to faculty');
      setApplyOpen(false);
      setReason('');
      setAttachmentName('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit leave');
    }
  };

  const handleReview = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    try {
      const res = await apiFetch<{ excusedSessionsCount: number }>(`/leave/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          reviewComment: reviewCommentById[id] || undefined,
        }),
      });
      toast.success(
        status === 'APPROVED'
          ? `Leave approved. ${res.excusedSessionsCount} affected class session(s) automatically marked EXCUSED.`
          : 'Leave request rejected.'
      );
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Review failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Leave & Excused Absence
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {isStudent
              ? 'Apply for medical or academic leave. Approved requests automatically convert missed sessions to EXCUSED.'
              : 'Review student leave applications. Approving automatically updates attendance records for covered dates to EXCUSED.'}
          </p>
        </div>
        {isStudent && (
          <Button onClick={() => setApplyOpen(true)}>
            <Plus className="h-4 w-4" />
            Apply for Leave
          </Button>
        )}
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : requests.length === 0 ? (
        <EmptyState
          title="No leave requests"
          description={
            isStudent
              ? 'You have not submitted any leave applications yet.'
              : 'There are no pending or recent leave requests to review.'
          }
        />
      ) : (
        <div className="space-y-3">
          {requests.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 tabular-nums">
                    {r.from_date} → {r.to_date}
                    {r.roll_no ? ` · ${r.roll_no}` : ''}
                    {r.section_name ? ` · ${r.section_name}` : ''}
                  </div>
                  {r.student_name && (
                    <h2 className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">
                      {r.student_name}
                    </h2>
                  )}
                  <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{r.reason}</p>
                  {r.attachment_name && (
                    <div className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-slate-500">
                      <FileText className="h-3.5 w-3.5" />
                      Supporting document: <span className="font-mono">{r.attachment_name}</span>
                    </div>
                  )}
                </div>

                <div className="text-right">
                  <span
                    className={cn(
                      'text-xs font-semibold',
                      r.status === 'APPROVED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : r.status === 'REJECTED'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-700 dark:text-amber-400'
                    )}
                  >
                    {r.status}
                  </span>
                  <div className="mt-1 text-xs text-slate-400">{formatDateTime(r.created_at)}</div>
                </div>
              </div>

              {r.review_comment && (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2 text-xs text-slate-600 dark:text-slate-300">
                  Reviewer note ({r.reviewer_name || 'Faculty'}): {r.review_comment}
                </div>
              )}

              {!isStudent && r.status === 'PENDING' && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                  <Input
                    value={reviewCommentById[r.id] || ''}
                    onChange={(e) => setReviewCommentById((p) => ({ ...p, [r.id]: e.target.value }))}
                    placeholder="Optional review note (e.g., Medical certificate verified)"
                    className="flex-1 min-w-52"
                  />
                  <Button size="sm" onClick={() => void handleReview(r.id, 'APPROVED')}>
                    <Check className="h-3.5 w-3.5" />
                    Approve & Mark Excused
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void handleReview(r.id, 'REJECTED')}>
                    <X className="h-3.5 w-3.5" />
                    Reject
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Modal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        title="Apply for Academic / Medical Leave"
        description="Once approved, missed sessions across the selected dates automatically become EXCUSED."
      >
        <form onSubmit={handleApply} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>From Date</Label>
              <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} required />
            </div>
            <div>
              <Label>To Date</Label>
              <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} required />
            </div>
          </div>
          <div>
            <Label>Reason</Label>
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain your reason for absence (medical, inter-college event, family emergency)…"
              required
            />
          </div>
          <div>
            <Label>Supporting Document Reference (optional)</Label>
            <Input
              value={attachmentName}
              onChange={(e) => setAttachmentName(e.target.value)}
              placeholder="e.g., clinic_certificate_2026.pdf"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setApplyOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Submit Application</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, CheckCircle2, ShieldCheck, Square } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { getSocket } from '../lib/socket.ts';
import { Button, QrCanvas } from '../components/ui/Primitives.tsx';

interface QrPayload {
  token: string;
  sixDigitCode: string;
  step: number;
  expiresAtMs?: number;
  expiresAt?: string;
  validForSeconds?: number;
  rotationSeconds: number;
}

interface ProjectorResponse {
  qr: QrPayload;
  meta: {
    courseCode: string;
    courseName: string;
    sectionName: string;
    roomName: string;
    counter: number;
  };
}

export const ProjectorPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  const [qr, setQr] = useState<QrPayload | null>(null);
  const [meta, setMeta] = useState<ProjectorResponse['meta'] | null>(null);
  const [totalEnrolled, setTotalEnrolled] = useState<number>(30);
  const [remainingSec, setRemainingSec] = useState<number>(20);
  const [recentCheckin, setRecentCheckin] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  const fetchQr = useCallback(async () => {
    if (!sessionId) return;
    try {
      const [qrRes, detailRes] = await Promise.all([
        apiFetch<ProjectorResponse>(`/attendance/sessions/${sessionId}/qr`),
        apiFetch<{ summary: { totalEnrolled: number; checkedIn: number } }>(`/attendance/sessions/${sessionId}`),
      ]);
      setQr(qrRes.qr);
      setMeta({ ...qrRes.meta, counter: detailRes.summary.checkedIn });
      setTotalEnrolled(detailRes.summary.totalEnrolled);
    } catch {
      setClosed(true);
    }
  }, [sessionId]);

  useEffect(() => {
    void fetchQr();
  }, [fetchQr]);

  // Socket.IO live QR rotation + real-time check-in counter
  useEffect(() => {
    if (!sessionId) return;
    const socket = getSocket();
    if (socket) {
      socket.emit('attendance:subscribe', sessionId);
      const onRotate = (payload: { sessionId: string; qr: QrPayload }) => {
        if (payload.sessionId === sessionId) {
          setQr(payload.qr);
        }
      };
      const onCheckin = (payload: { sessionId?: string; studentName?: string; rollNo?: string; counter?: number }) => {
        if (payload.sessionId && payload.sessionId !== sessionId) return;
        if (typeof payload.counter === 'number') {
          setMeta((prev) => (prev ? { ...prev, counter: payload.counter! } : prev));
        }
        if (payload.studentName) {
          setRecentCheckin(`${payload.studentName}${payload.rollNo ? ` (${payload.rollNo})` : ''} checked in`);
        }
      };
      const onClosed = (payload: { sessionId: string }) => {
        if (payload.sessionId === sessionId) setClosed(true);
      };

      socket.on('qr:rotate', onRotate);
      socket.on('attendance:checkin', onCheckin);
      socket.on('attendance:closed', onClosed);

      return () => {
        socket.emit('attendance:unsubscribe', sessionId);
        socket.off('qr:rotate', onRotate);
        socket.off('attendance:checkin', onCheckin);
        socket.off('attendance:closed', onClosed);
      };
    }
  }, [sessionId]);

  // Countdown ring + fallback poll when expiresAtMs elapses
  useEffect(() => {
    if (!qr || closed) return;
    const targetMs =
      typeof qr.expiresAtMs === 'number' && Number.isFinite(qr.expiresAtMs)
        ? qr.expiresAtMs
        : qr.expiresAt && !Number.isNaN(new Date(qr.expiresAt).getTime())
        ? new Date(qr.expiresAt).getTime()
        : Date.now() + (qr.validForSeconds || qr.rotationSeconds || 20) * 1000;

    const tick = () => {
      const diff = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
      setRemainingSec(Number.isFinite(diff) ? diff : 0);
      if (diff <= 0) {
        void fetchQr();
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [qr, closed, fetchQr]);

  const handleClose = async () => {
    if (!sessionId) return;
    try {
      await apiFetch(`/attendance/sessions/${sessionId}/close`, { method: 'POST' });
      toast.success('Attendance session closed');
      navigate('/attendance');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to close session');
    }
  };

  const rotSec = qr?.rotationSeconds && qr.rotationSeconds > 0 ? qr.rotationSeconds : 20;
  const progressRatio = qr ? Math.max(0, Math.min(1, remainingSec / rotSec)) : 0;
  const ringCircumference = 2 * Math.PI * 26;

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-between p-6 md:p-10">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="flex items-center gap-4">
          <Button variant="outline" size="sm" onClick={() => navigate('/attendance')}>
            <ArrowLeft className="h-4 w-4" />
            Exit Projector
          </Button>
          {meta && (
            <div>
              <div className="font-mono text-xs font-semibold text-blue-400">
                {meta.courseCode} · {meta.sectionName} · {meta.roomName}
              </div>
              <h1 className="text-xl md:text-2xl font-bold tracking-tight">{meta.courseName}</h1>
            </div>
          )}
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs text-slate-400">Live Check-Ins</div>
            <div className="font-mono text-2xl font-bold tabular-nums text-emerald-400">
              {meta?.counter ?? 0} / {totalEnrolled}
            </div>
          </div>
          {!closed && (
            <Button variant="danger" onClick={handleClose}>
              <Square className="h-4 w-4" />
              Close Session
            </Button>
          )}
        </div>
      </div>

      {/* Main Projector Stage */}
      <div className="my-auto py-8 flex flex-col items-center justify-center text-center">
        {closed ? (
          <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8">
            <h2 className="text-xl font-bold">Attendance Session Closed</h2>
            <p className="mt-2 text-sm text-slate-400">
              QR check-in has ended for this class. Return to the console to review records or export sheets.
            </p>
            <Button className="mt-5" onClick={() => navigate('/attendance')}>
              Return to Attendance Console
            </Button>
          </div>
        ) : qr ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center max-w-5xl w-full">
            <div className="lg:col-span-6 flex flex-col items-center">
              <div className="rounded-2xl bg-white p-5 shadow-2xl">
                <QrCanvas
                  value={`${window.location.origin}/scan?token=${encodeURIComponent(qr.token)}`}
                  size={320}
                  className="border-0 p-0"
                />
              </div>
              <div className="mt-4 flex items-center gap-2 text-xs text-slate-400">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                HMAC-SHA256 Signed · Rotates every {qr.rotationSeconds}s
              </div>
            </div>

            <div className="lg:col-span-6 text-left space-y-6">
              <div>
                <div className="text-sm font-medium text-slate-400">Fallback 6-Digit Code</div>
                <div className="mt-2 font-mono text-6xl md:text-7xl font-bold tracking-[0.2em] tabular-nums text-white">
                  {qr.sixDigitCode}
                </div>
                <p className="mt-2 text-sm text-slate-400">
                  Open CampusConnect on your phone, tap Scan QR, or enter this 6-digit code before it rotates.
                </p>
              </div>

              <div className="flex items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/80 p-4">
                <div className="relative h-16 w-16 shrink-0 flex items-center justify-center">
                  <svg width="64" height="64" className="-rotate-90" aria-hidden="true">
                    <circle cx="32" cy="32" r="26" fill="none" stroke="#1E293B" strokeWidth="5" />
                    <circle
                      cx="32"
                      cy="32"
                      r="26"
                      fill="none"
                      stroke="#3B82F6"
                      strokeWidth="5"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringCircumference * (1 - progressRatio)}
                      strokeLinecap="round"
                    />
                  </svg>
                  <span className="absolute font-mono text-lg font-bold tabular-nums">{remainingSec}s</span>
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Next QR rotation</div>
                  <div className="text-xs text-slate-400">
                    Previous step stays valid for 1 grace window to absorb classroom network latency.
                  </div>
                </div>
              </div>

              {recentCheckin && (
                <div className="flex items-center gap-2.5 rounded-xl border border-emerald-800/70 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{recentCheckin}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-slate-400 text-sm">Loading projector QR code…</div>
        )}
      </div>

      {/* Footer note */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4 text-xs text-slate-500">
        <span>CampusConnect Smart Attendance · Anti-proxy protection active</span>
        <span className="font-mono">Session ID: {sessionId}</span>
      </div>
    </div>
  );
};

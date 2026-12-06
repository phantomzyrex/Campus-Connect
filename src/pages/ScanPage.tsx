import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Hash,
  MapPin,
  QrCode,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { cn, getBrowserDeviceFingerprint, getBrowserDeviceLabel } from '../lib/utils.ts';
import { Button, Input, Label } from '../components/ui/Primitives.tsx';

interface CheckInResult {
  outcome: 'SUCCESS' | 'PENDING' | 'ERROR';
  title: string;
  message: string;
  course?: string;
  status?: string;
  flags?: string[];
  distanceMeters?: number | null;
}

export const ScanPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const [mode, setMode] = useState<'camera' | 'code'>('camera');
  const [sixDigit, setSixDigit] = useState('');
  const [tokenInput, setTokenInput] = useState(searchParams.get('token') || '');
  const [attachGeo, setAttachGeo] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoStatus, setGeoStatus] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<CheckInResult | null>(null);

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const submitCheckIn = useCallback(
    async (payload: { token?: string; code?: string }) => {
      if (submitting) return;
      setSubmitting(true);
      setResult(null);
      try {
        const res = await apiFetch<{
          ok: boolean;
          courseCode: string;
          courseName: string;
          message: string;
          record: {
            status: string;
            flags: string[];
            distanceMeters: number | null;
          };
        }>('/attendance/check-in', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            lat: attachGeo ? coords?.lat : undefined,
            lng: attachGeo ? coords?.lng : undefined,
            deviceFingerprint: getBrowserDeviceFingerprint(),
            deviceLabel: getBrowserDeviceLabel(),
          }),
        });

        const isPending = res.record.status === 'PENDING';
        setResult({
          outcome: isPending ? 'PENDING' : 'SUCCESS',
          title: isPending ? 'Held for Faculty Review' : `Marked ${res.record.status}`,
          message: res.message,
          course: `${res.courseCode} — ${res.courseName}`,
          status: res.record.status,
          flags: res.record.flags,
          distanceMeters: res.record.distanceMeters,
        });
        stopCamera();
        toast.success(res.message);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Check-in failed';
        setResult({
          outcome: 'ERROR',
          title: 'Check-In Rejected',
          message: msg,
        });
        toast.error(msg);
      } finally {
        setSubmitting(false);
      }
    },
    [attachGeo, coords, submitting, stopCamera]
  );

  // Auto-submit if opened via QR URL query param (?token=...)
  useEffect(() => {
    const urlToken = searchParams.get('token');
    if (urlToken && !result && !submitting) {
      setTokenInput(urlToken);
      void submitCheckIn({ token: urlToken });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const startCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);

      // Use native BarcodeDetector if available in Chromium/Android browsers
      const Detector = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
      if (Detector && videoRef.current) {
        const detector = new Detector({ formats: ['qr_code'] });
        const scanLoop = async () => {
          if (!streamRef.current || !videoRef.current) return;
          try {
            const codes = await detector.detect(videoRef.current);
            if (codes.length > 0 && codes[0].rawValue) {
              stopCamera();
              await submitCheckIn({ token: codes[0].rawValue });
              return;
            }
          } catch {
            // ignore transient frame error
          }
          if (streamRef.current) {
            window.setTimeout(scanLoop, 350);
          }
        };
        window.setTimeout(scanLoop, 400);
      }
    } catch {
      setCameraError(
        'Camera access unavailable (requires HTTPS or permission). Use the 6-digit projector code or paste the QR token below.'
      );
      setCameraActive(false);
    }
  };

  const requestLocation = () => {
    if (!navigator.geolocation) {
      setGeoStatus('Geolocation is not supported by this browser.');
      return;
    }
    setGeoStatus('Verifying classroom proximity…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setAttachGeo(true);
        setGeoStatus('Location ready (checked in-flight, never stored).');
      },
      () => {
        setGeoStatus('Location permission denied. You can still check in if geofence is optional.');
        setAttachGeo(false);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Attendance Check-In
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Scan the rotating classroom QR code or enter the 6-digit fallback code shown on the projector.
        </p>
      </div>

      {/* Mode Switch */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5">
        <button
          type="button"
          onClick={() => setMode('camera')}
          className={cn(
            'flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium transition-colors cursor-pointer',
            mode === 'camera'
              ? 'bg-blue-700 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          )}
        >
          <QrCode className="h-4 w-4" />
          Scan QR / Token
        </button>
        <button
          type="button"
          onClick={() => {
            stopCamera();
            setMode('code');
          }}
          className={cn(
            'flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium transition-colors cursor-pointer',
            mode === 'code'
              ? 'bg-blue-700 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          )}
        >
          <Hash className="h-4 w-4" />
          6-Digit Code
        </button>
      </div>

      {/* Optional Classroom Location Card */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <MapPin className="h-4 w-4 text-blue-700 dark:text-blue-400 mt-0.5 shrink-0" />
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-white">
              Classroom Geofence Verification
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {geoStatus || 'Raw GPS coordinates are checked in-flight and never stored.'}
            </div>
          </div>
        </div>
        <Button size="sm" variant={attachGeo ? 'secondary' : 'outline'} onClick={requestLocation}>
          {attachGeo ? 'Location Attached' : 'Attach Location'}
        </Button>
      </div>

      {/* Scanner or Code Form */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
        {mode === 'camera' ? (
          <>
            <div className="relative overflow-hidden rounded-xl bg-slate-950 aspect-video flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={cn('h-full w-full object-cover', !cameraActive && 'hidden')}
              />
              {!cameraActive && (
                <div className="p-6 text-center text-slate-300 space-y-3">
                  <Camera className="h-8 w-8 mx-auto text-blue-400" />
                  <p className="text-sm font-medium">Point your phone camera at the projector QR</p>
                  <Button onClick={startCamera}>Enable Camera Scanner</Button>
                </div>
              )}
              {cameraActive && (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900"
                >
                  <CameraOff className="h-3.5 w-3.5" />
                  Stop Camera
                </button>
              )}
            </div>

            {cameraError && (
              <p className="text-xs text-amber-700 dark:text-amber-400">{cameraError}</p>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (tokenInput.trim()) void submitCheckIn({ token: tokenInput.trim() });
              }}
              className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-4"
            >
              <Label htmlFor="qr-token-input">Or paste signed QR token / scan link</Label>
              <div className="flex gap-2">
                <Input
                  id="qr-token-input"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="att-xxx.12345.signature"
                  className="font-mono text-xs"
                />
                <Button type="submit" disabled={submitting || !tokenInput.trim()}>
                  Verify
                </Button>
              </div>
            </form>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (sixDigit.trim().length === 6) void submitCheckIn({ code: sixDigit.trim() });
            }}
            className="space-y-4"
          >
            <div>
              <Label htmlFor="six-digit-code">6-Digit Projector Code</Label>
              <Input
                id="six-digit-code"
                inputMode="numeric"
                maxLength={6}
                value={sixDigit}
                onChange={(e) => setSixDigit(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="h-14 text-center font-mono text-3xl font-bold tracking-[0.3em] tabular-nums"
                required
              />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={submitting || sixDigit.length !== 6}>
              {submitting ? 'Verifying…' : 'Mark Attendance'}
            </Button>
          </form>
        )}

        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>Device-bound check-in active ({getBrowserDeviceLabel()}).</span>
        </div>
      </div>

      {/* Clear Outcome Banner */}
      {result && (
        <div
          role="status"
          className={cn(
            'rounded-xl border p-5 space-y-2',
            result.outcome === 'SUCCESS'
              ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40'
              : result.outcome === 'PENDING'
              ? 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40'
              : 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40'
          )}
        >
          <div className="flex items-center gap-2.5">
            {result.outcome === 'SUCCESS' ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            ) : result.outcome === 'PENDING' ? (
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            ) : (
              <XCircle className="h-5 w-5 text-red-600 dark:text-red-400" />
            )}
            <h2 className="text-base font-bold text-slate-900 dark:text-white">{result.title}</h2>
          </div>
          {result.course && (
            <div className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-300">
              {result.course}
            </div>
          )}
          <p className="text-sm text-slate-700 dark:text-slate-300">{result.message}</p>
          {result.flags && result.flags.length > 0 && (
            <div className="text-xs font-mono text-amber-800 dark:text-amber-300">
              Flags: {result.flags.join(', ')}
            </div>
          )}
          <div className="pt-2">
            <Link to="/attendance" className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline">
              View My Attendance Standing →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
};

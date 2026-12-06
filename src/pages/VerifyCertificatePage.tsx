import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Award, CheckCircle2, Download, GraduationCap, Search, XCircle } from 'lucide-react';
import { formatShortDate } from '../lib/utils.ts';
import { Button, Input } from '../components/ui/Primitives.tsx';

interface VerifyPayload {
  verified: boolean;
  institutionName?: string;
  message?: string;
  certificate?: {
    certificate_no: string;
    issued_at: string;
    recipient_name: string;
    roll_no: string | null;
    event_title: string;
    category: string;
    starts_at: string;
    venue_text: string | null;
  };
}

export const VerifyCertificatePage: React.FC = () => {
  const { certificateNo } = useParams<{ certificateNo: string }>();
  const navigate = useNavigate();
  const [lookupInput, setLookupInput] = useState(certificateNo || 'CC-2026-CAR-0001');
  const [data, setData] = useState<VerifyPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!certificateNo) {
      setLoading(false);
      return;
    }
    setLookupInput(certificateNo);
    setLoading(true);
    fetch(`/api/certificates/verify/${encodeURIComponent(certificateNo)}`)
      .then((r) => r.json())
      .then((json: VerifyPayload) => setData(json))
      .catch(() => setData({ verified: false, message: 'Unable to reach verification service.' }))
      .finally(() => setLoading(false));
  }, [certificateNo]);

  const handleLookup = (e: React.FormEvent) => {
    e.preventDefault();
    if (lookupInput.trim()) {
      navigate(`/verify/${encodeURIComponent(lookupInput.trim())}`);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-xl space-y-6">
        <div className="flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2.5 text-slate-900 dark:text-white">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-700 text-white">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-bold leading-none">CampusConnect</div>
              <div className="text-xs text-slate-500">Public Certificate Registry</div>
            </div>
          </Link>
          <Link to="/login" className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline">
            Portal Sign In →
          </Link>
        </div>

        <form onSubmit={handleLookup} className="flex gap-2">
          <Input
            value={lookupInput}
            onChange={(e) => setLookupInput(e.target.value)}
            placeholder="Enter Certificate ID (e.g., CC-2026-CAR-0001)"
            className="font-mono"
          />
          <Button type="submit">
            <Search className="h-4 w-4" />
            Verify
          </Button>
        </form>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 shadow-sm">
          {loading ? (
            <div className="py-8 text-center text-sm text-slate-500">Verifying cryptographic certificate record…</div>
          ) : data?.verified && data.certificate ? (
            <div className="space-y-6">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-mono font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                    Authentic Credential Verified
                  </div>
                  <h1 className="mt-0.5 text-xl font-bold text-slate-900 dark:text-white">
                    {data.institutionName}
                  </h1>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-5 space-y-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Recipient</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {data.certificate.recipient_name}
                    {data.certificate.roll_no ? ` (${data.certificate.roll_no})` : ''}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Event</span>
                  <span className="font-semibold text-slate-900 dark:text-white text-right">
                    {data.certificate.event_title}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Event Date</span>
                  <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200">
                    {formatShortDate(data.certificate.starts_at)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Certificate No.</span>
                  <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                    {data.certificate.certificate_no}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Issued On</span>
                  <span className="font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200">
                    {formatShortDate(data.certificate.issued_at)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <Award className="h-4 w-4 text-blue-600" />
                  Issued exclusively to verified checked-in attendees
                </span>
                <a
                  href={`/api/certificates/${encodeURIComponent(data.certificate.certificate_no)}/pdf`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PDF
                </a>
              </div>
            </div>
          ) : (
            <div className="py-6 text-center space-y-2">
              <XCircle className="h-9 w-9 text-red-500 mx-auto" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Certificate Not Found</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {data?.message || 'Double-check the certificate number printed on the PDF.'}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

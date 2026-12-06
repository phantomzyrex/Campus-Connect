import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { Button, Input, SkeletonRows } from '../components/ui/Primitives.tsx';

interface AttendanceAnalytics {
  dailyTrend: Array<{ date: string; rate: number; total: number }>;
  courseComparison: Array<{ code: string; name: string; rate: number; flagged: number }>;
  proxyFlags: Array<{ flag: string; count: number }>;
  weekdayHeatmap: Array<{ day: string; rate: number; total: number }>;
}

interface NotesAnalytics {
  byCourse: Array<{ code: string; name: string; uploads: number; downloads: number }>;
  topContributors: Array<{ name: string; role: string; uploads: number; downloads: number }>;
}

interface EventsAnalytics {
  events: Array<{
    id: string;
    title: string;
    category: string;
    status: string;
    capacity: number;
    registered: number;
    checked_in: number;
    conversionRate: number;
    noShowRate: number;
  }>;
  notifDelivery: Array<{ category: string; sent: number; read_count: number }>;
}

export const AnalyticsPage: React.FC = () => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [att, setAtt] = useState<AttendanceAnalytics | null>(null);
  const [notes, setNotes] = useState<NotesAnalytics | null>(null);
  const [events, setEvents] = useState<EventsAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const [a, n, e] = await Promise.all([
        apiFetch<AttendanceAnalytics>(`/analytics/attendance?${qs.toString()}`),
        apiFetch<NotesAnalytics>('/analytics/notes'),
        apiFetch<EventsAnalytics>('/analytics/events'),
      ]);
      setAtt(a);
      setNotes(n);
      setEvents(e);
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportCsv = () => {
    if (!att) return;
    const rows = [
      'Course Code,Course Name,Attendance Rate %,Flagged Check-ins',
      ...att.courseComparison.map((c) => `"${c.code}","${c.name}",${c.rate},${c.flagged}`),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'campusconnect-analytics.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (loading || !att || !notes || !events) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <SkeletonRows rows={6} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Institutional Analytics
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Attendance trends, anti-proxy flag audit, notes engagement, and event check-in conversion rates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="From date"
            className="w-36"
          />
          <Input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-label="To date"
            className="w-36"
          />
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
            Daily Attendance Trend (%)
          </h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={att.dailyTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.4} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(v: string) => v.slice(5)} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Area
                  type="monotone"
                  dataKey="rate"
                  stroke="#1D4ED8"
                  fill="#3B82F6"
                  fillOpacity={0.18}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
            Course Attendance Comparison (%)
          </h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={att.courseComparison}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.4} />
                <XAxis dataKey="code" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="rate" fill="#0F766E" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Weekday Heatmap + Proxy Flags */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
            Attendance by Weekday
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {att.weekdayHeatmap.map((w) => (
              <div
                key={w.day}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 text-center"
              >
                <div className="text-xs font-medium text-slate-500">{w.day}</div>
                <div className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {w.rate}%
                </div>
                <div className="text-[11px] font-mono text-slate-400 tabular-nums">{w.total} recs</div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
            Anti-Proxy Detection Flags
          </h2>
          {att.proxyFlags.length === 0 ? (
            <p className="text-xs text-slate-500">No proxy anomalies triggered in the selected window.</p>
          ) : (
            <div className="space-y-2.5">
              {att.proxyFlags.map((pf) => (
                <div key={pf.flag} className="flex items-center justify-between text-sm">
                  <span className="font-mono text-xs text-slate-700 dark:text-slate-300">{pf.flag}</span>
                  <span className="font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                    {pf.count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Events Conversion & Notes Engagement */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4 text-sm font-semibold text-slate-900 dark:text-white">
            Event Registration & Check-In Conversion
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="px-5 py-3 font-medium">Event</th>
                  <th className="px-4 py-3 font-medium text-right">Reg</th>
                  <th className="px-4 py-3 font-medium text-right">Check-In</th>
                  <th className="px-5 py-3 font-medium text-right">Conversion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {events.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">
                      {ev.title}{' '}
                      <span className="text-slate-400 font-normal">· {ev.status}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {ev.registered}/{ev.capacity}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{ev.checked_in}</td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                      {ev.conversionRate}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4 text-sm font-semibold text-slate-900 dark:text-white">
            Top Study Notes Contributors
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="px-5 py-3 font-medium">Contributor</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium text-right">Uploads</th>
                  <th className="px-5 py-3 font-medium text-right">Downloads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {notes.topContributors.map((c, idx) => (
                  <tr key={`${c.name}-${idx}`}>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-white">{c.name}</td>
                    <td className="px-4 py-3 text-slate-500">{c.role}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{c.uploads}</td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums">{c.downloads}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};

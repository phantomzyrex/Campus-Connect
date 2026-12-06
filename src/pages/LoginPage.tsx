import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, KeyRound, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api.ts';
import { getBrowserDeviceFingerprint, getBrowserDeviceLabel } from '../lib/utils.ts';
import type { AuthUser, InstitutionSettings } from '../shared/types.ts';
import { useAuthStore } from '../store/authStore.ts';
import { Button, Input, Label, Modal } from '../components/ui/Primitives.tsx';

const DEMO_USERS = [
  {
    role: 'Student',
    name: 'Aarav Patel',
    detail: 'CS-5A · Roll 24CSA001',
    email: 'aarav.patel@campus.edu',
    pass: 'Student@123',
  },
  {
    role: 'Faculty',
    name: 'Prof. Ananya Sharma',
    detail: 'CSE · CS301 & CS305',
    email: 'ananya.sharma@campus.edu',
    pass: 'Faculty@123',
  },
  {
    role: 'Admin',
    name: 'Dr. Vikramaditya Rao',
    detail: 'Academic & System Admin',
    email: 'admin@campus.edu',
    pass: 'Admin@123',
  },
  {
    role: 'Event Organizer',
    name: 'Priya Nair',
    detail: 'Student Club Lead · CS-5A',
    email: 'priya.nair@campus.edu',
    pass: 'Organizer@123',
  },
];

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);

  const [email, setEmail] = useState('aarav.patel@campus.edu');
  const [password, setPassword] = useState('Student@123');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Forgot/Reset password modal
  const [resetOpen, setResetOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [resetNewPwd, setResetNewPwd] = useState('');
  const [resetStep, setResetStep] = useState<'request' | 'confirm'>('request');

  const submitLogin = async (loginEmail: string, loginPass: string) => {
    setErrorMsg(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ accessToken: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: loginEmail,
          password: loginPass,
          deviceFingerprint: getBrowserDeviceFingerprint(),
          deviceLabel: getBrowserDeviceLabel(),
        }),
      });
      setSession(data.accessToken, data.user);
      // Load institution settings
      const me = await apiFetch<{ user: AuthUser; settings: InstitutionSettings }>('/auth/me');
      setSession(data.accessToken, me.user, me.settings);
      toast.success(`Signed in as ${me.user.name}`);
      navigate('/');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed';
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitLogin(email, password);
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ message: string; devPreviewResetToken?: string }>('/auth/forgot', {
        method: 'POST',
        body: JSON.stringify({ email: forgotEmail }),
      });
      toast.success(res.message);
      if (res.devPreviewResetToken) {
        setResetToken(res.devPreviewResetToken);
      }
      setResetStep('confirm');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Unable to send reset request');
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/auth/reset', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword: resetNewPwd }),
      });
      toast.success('Password reset complete. Sign in with your new password.');
      setResetOpen(false);
      setResetStep('request');
      setResetNewPwd('');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Password reset failed');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 grid lg:grid-cols-2">
      {/* Left Brand Editorial Panel */}
      <div className="hidden lg:flex flex-col justify-between bg-slate-900 text-white p-12 relative overflow-hidden">
        <div className="relative z-10">
          <div className="flex items-center gap-3">
            <img src="/icon.svg" alt="CampusConnect" className="h-9 w-9 rounded-lg" />
            <span className="font-display text-xl font-bold tracking-tight">CampusConnect</span>
          </div>
          <h1 className="mt-12 font-display text-4xl font-bold leading-tight tracking-tight max-w-lg">
            Daily academic operations, verified attendance, and campus life in one portal.
          </h1>
          <p className="mt-4 text-slate-300 text-base leading-relaxed max-w-md">
            Built for Horizon Institute of Technology — rotating HMAC QR check-ins, conflict-checked timetables, curated course notes, and offline-ready event tickets.
          </p>
        </div>

        <div className="relative z-10 grid grid-cols-3 gap-6 border-t border-slate-800 pt-8">
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums text-white">20s</div>
            <div className="mt-1 text-xs text-slate-400">HMAC QR rotation window with replay guard</div>
          </div>
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums text-white">75%</div>
            <div className="mt-1 text-xs text-slate-400">Live shortage projections & leave integration</div>
          </div>
          <div>
            <div className="font-mono text-2xl font-bold tabular-nums text-white">PWA</div>
            <div className="mt-1 text-xs text-slate-400">Offline timetable & signed event tickets</div>
          </div>
        </div>
      </div>

      {/* Right Sign-In Form */}
      <div className="flex flex-col justify-center px-6 py-12 sm:px-12 lg:px-16">
        <div className="mx-auto w-full max-w-md">
          <div className="flex items-center gap-2.5 lg:hidden mb-8">
            <img src="/icon.svg" alt="CampusConnect" className="h-8 w-8 rounded-lg" />
            <span className="font-display text-lg font-bold text-slate-900 dark:text-white">
              CampusConnect
            </span>
          </div>

          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Sign in to your account
          </h2>
          <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
            Use your institutional email and password, or choose a demo role below.
          </p>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <div>
              <Label htmlFor="login-email">Institutional Email</Label>
              <Input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@campus.edu"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <Label htmlFor="login-password" className="mb-0">
                  Password
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    setForgotEmail(email);
                    setResetStep('request');
                    setResetOpen(true);
                  }}
                  className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <Input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
              >
                {errorMsg}
              </div>
            )}

            <Button type="submit" disabled={loading} className="w-full h-11">
              <span>{loading ? 'Signing in...' : 'Sign in'}</span>
              <ArrowRight className="h-4 w-4" />
            </Button>
          </form>

          {/* Demo Accounts Quick Switch */}
          <div className="mt-8 border-t border-slate-200 dark:border-slate-800 pt-6">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Seeded Demo Accounts (One-Click Sign In)
              </span>
              <ShieldCheck className="h-4 w-4 text-slate-400" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {DEMO_USERS.map((demo) => (
                <button
                  key={demo.email}
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setEmail(demo.email);
                    setPassword(demo.pass);
                    submitLogin(demo.email, demo.pass);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 text-left hover:border-blue-600 dark:hover:border-blue-500 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between text-xs font-semibold text-blue-700 dark:text-blue-400">
                    <span>{demo.role}</span>
                  </div>
                  <div className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {demo.name}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {demo.detail}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-6 flex items-center justify-between text-xs text-slate-500">
            <Link to="/verify/CC-2026-CAR-0001" className="hover:text-blue-700 dark:hover:text-blue-400 underline">
              Public Certificate Verifier
            </Link>
            <span>Horizon Institute · Odd 2026</span>
          </div>
        </div>
      </div>

      {/* Forgot / Reset Password Modal */}
      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset your password"
        description="Request a password reset token and set a new password."
      >
        {resetStep === 'request' ? (
          <form onSubmit={handleForgotSubmit} className="space-y-4">
            <div>
              <Label htmlFor="forgot-email">Account Email</Label>
              <Input
                id="forgot-email"
                type="email"
                required
                value={forgotEmail}
                onChange={(e) => setForgotEmail(e.target.value)}
              />
            </div>
            <Button type="submit" className="w-full">
              <KeyRound className="h-4 w-4" />
              Send reset token
            </Button>
          </form>
        ) : (
          <form onSubmit={handleResetConfirm} className="space-y-4">
            <div>
              <Label htmlFor="reset-token">Reset Token</Label>
              <Input
                id="reset-token"
                required
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                placeholder="Paste reset token"
              />
            </div>
            <div>
              <Label htmlFor="reset-new-pwd">New Password (min 8 characters)</Label>
              <Input
                id="reset-new-pwd"
                type="password"
                required
                minLength={8}
                value={resetNewPwd}
                onChange={(e) => setResetNewPwd(e.target.value)}
              />
            </div>
            <Button type="submit" className="w-full">
              Confirm Password Reset
            </Button>
          </form>
        )}
      </Modal>
    </div>
  );
};

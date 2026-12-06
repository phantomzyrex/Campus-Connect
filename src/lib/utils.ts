import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Generates or retrieves a stable non-PII browser device token (hashed server-side before storage).
 */
export function getBrowserDeviceFingerprint(): string {
  const key = 'cc_device_fp_v1';
  try {
    let fp = localStorage.getItem(key);
    if (!fp) {
      fp = `web-${crypto.randomUUID()}`;
      localStorage.setItem(key, fp);
    }
    return fp;
  } catch {
    return 'web-ephemeral-device';
  }
}

export function getBrowserDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android Mobile Browser';
  if (/iPhone|iPad/i.test(ua)) return 'iOS Safari PWA';
  if (/Mac/i.test(ua)) return 'macOS Desktop Browser';
  if (/Windows/i.test(ua)) return 'Windows Desktop Browser';
  return 'Linux Desktop Browser';
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** exp).toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function saveOfflineCache<T>(key: string, data: T): void {
  try {
    localStorage.setItem(`cc_offline_${key}`, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore storage quota
  }
}

export function loadOfflineCache<T>(key: string): { savedAt: number; data: T } | null {
  try {
    const raw = localStorage.getItem(`cc_offline_${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as { savedAt: number; data: T };
  } catch {
    return null;
  }
}

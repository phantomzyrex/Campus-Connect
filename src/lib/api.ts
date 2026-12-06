import { useAuthStore } from '../store/authStore.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let refreshInFlight: Promise<boolean> | null = null;

export async function attemptSessionRefresh(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const res = await fetch('/api/auth/refresh?silent=1', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'CampusConnect' },
      });
      if (!res.ok) {
        useAuthStore.getState().clearSession();
        return false;
      }
      const data = await res.json();
      if (!data?.accessToken || !data?.user) {
        useAuthStore.getState().clearSession();
        return false;
      }
      useAuthStore.getState().setSession(data.accessToken, data.user);
      // Fetch institution settings
      const meRes = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${data.accessToken}` },
      });
      if (meRes.ok) {
        const meData = await meRes.json();
        if (meData.settings) useAuthStore.getState().setSettings(meData.settings);
      }
      return true;
    } catch {
      useAuthStore.getState().setInitialized(true);
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit & { skipAuthRetry?: boolean } = {}
): Promise<T> {
  const { skipAuthRetry, headers, body, ...rest } = options;
  const token = useAuthStore.getState().accessToken;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  const finalHeaders: Record<string, string> = {
    'X-Requested-With': 'CampusConnect',
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(headers as Record<string, string>),
  };

  if (token) {
    finalHeaders.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path.startsWith('/api') ? path : `/api${path}`, {
    ...rest,
    body,
    headers: finalHeaders,
    credentials: 'include',
  });

  if (res.status === 401 && !skipAuthRetry && !path.includes('/auth/login')) {
    const refreshed = await attemptSessionRefresh();
    if (refreshed) {
      return apiFetch<T>(path, { ...options, skipAuthRetry: true });
    }
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const errJson = await res.json().catch(() => null);
      const errObj = errJson?.error;
      throw new ApiError(
        res.status,
        errObj?.code || 'REQUEST_FAILED',
        errObj?.message || `Request failed (${res.status})`,
        errObj?.details
      );
    }
    throw new ApiError(res.status, 'REQUEST_FAILED', `Request failed (${res.status})`);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export async function apiDownloadBlob(path: string, filename: string): Promise<void> {
  const token = useAuthStore.getState().accessToken;
  const res = await fetch(path.startsWith('/api') ? path : `/api${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
  });
  if (!res.ok) throw new Error('Download failed');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

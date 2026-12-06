import { create } from 'zustand';
import type { AuthUser, InstitutionSettings } from '../shared/types.ts';

interface AuthState {
  accessToken: string | null; // Strictly held in memory (never localStorage)
  user: AuthUser | null;
  settings: InstitutionSettings | null;
  initialized: boolean;
  theme: 'light' | 'dark';
  unreadCount: number;
  setSession: (accessToken: string, user: AuthUser, settings?: InstitutionSettings | null) => void;
  setUser: (user: AuthUser) => void;
  setSettings: (settings: InstitutionSettings) => void;
  clearSession: () => void;
  setInitialized: (val: boolean) => void;
  setUnreadCount: (count: number) => void;
  incrementUnread: () => void;
  toggleTheme: () => void;
  initTheme: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  settings: null,
  initialized: false,
  theme: 'light',
  unreadCount: 0,

  setSession: (accessToken, user, settings) =>
    set((state) => ({
      accessToken,
      user,
      settings: settings !== undefined ? settings : state.settings,
      initialized: true,
    })),

  setUser: (user) => set({ user }),
  setSettings: (settings) => set({ settings }),

  clearSession: () =>
    set({
      accessToken: null,
      user: null,
      unreadCount: 0,
      initialized: true,
    }),

  setInitialized: (initialized) => set({ initialized }),
  setUnreadCount: (unreadCount) => set({ unreadCount }),
  incrementUnread: () => set((s) => ({ unreadCount: s.unreadCount + 1 })),

  toggleTheme: () => {
    const next = get().theme === 'light' ? 'dark' : 'light';
    set({ theme: next });
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', next === 'dark');
    }
    try {
      localStorage.setItem('cc_theme', next);
    } catch {
      // ignore
    }
  },

  initTheme: () => {
    let saved: 'light' | 'dark' = 'light';
    try {
      const val = localStorage.getItem('cc_theme');
      if (val === 'dark' || val === 'light') saved = val;
    } catch {
      // ignore
    }
    set({ theme: saved });
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', saved === 'dark');
    }
  },
}));

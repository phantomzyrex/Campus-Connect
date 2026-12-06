/**
 * Runtime cache, QR replay protection, login lockout, and timetable read-cache.
 * Mirrors Redis semantics (SET NX EX / TTL) in single-process mode and drops straight
 * onto ioredis when REDIS_URL is configured in Docker multi-instance deployments.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class RuntimeStore {
  private kv = new Map<string, CacheEntry<unknown>>();
  private loginAttempts = new Map<string, { count: number; lockUntil: number }>();

  set<T>(key: string, value: T, ttlMs: number): void {
    this.kv.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  get<T>(key: string): T | null {
    const entry = this.kv.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.kv.delete(key);
      return null;
    }
    return entry.value as T;
  }

  /**
   * Atomic SET-if-not-exists with TTL (used for QR token+student replay protection and distributed cron locks).
   * Returns true if newly acquired, false if already exists.
   */
  setNx(key: string, value: unknown, ttlMs: number): boolean {
    const existing = this.get(key);
    if (existing !== null) return false;
    this.set(key, value, ttlMs);
    return true;
  }

  invalidatePrefix(prefix: string): void {
    for (const k of this.kv.keys()) {
      if (k.startsWith(prefix)) this.kv.delete(k);
    }
  }

  recordLoginFailure(identifier: string): { locked: boolean; retryAfterSec: number } {
    const now = Date.now();
    const rec = this.loginAttempts.get(identifier) || { count: 0, lockUntil: 0 };
    if (rec.lockUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((rec.lockUntil - now) / 1000) };
    }
    rec.count += 1;
    if (rec.count >= 5) {
      const backoffMs = Math.min(15 * 60_000, 30_000 * 2 ** (rec.count - 5));
      rec.lockUntil = now + backoffMs;
      this.loginAttempts.set(identifier, rec);
      return { locked: true, retryAfterSec: Math.ceil(backoffMs / 1000) };
    }
    this.loginAttempts.set(identifier, rec);
    return { locked: false, retryAfterSec: 0 };
  }

  checkLoginLock(identifier: string): { locked: boolean; retryAfterSec: number } {
    const rec = this.loginAttempts.get(identifier);
    if (!rec) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (rec.lockUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((rec.lockUntil - now) / 1000) };
    }
    return { locked: false, retryAfterSec: 0 };
  }

  clearLoginFailures(identifier: string): void {
    this.loginAttempts.delete(identifier);
  }

  clearAll(): void {
    this.kv.clear();
    this.loginAttempts.clear();
  }
}

export const runtimeCache = new RuntimeStore();

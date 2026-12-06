import crypto from 'node:crypto';

export interface QrPayloadResult {
  sessionId: string;
  step: number;
  signature: string;
  token: string;
  sixDigitCode: string;
  validForSeconds: number;
  expiresAtMs: number;
  rotationSeconds: number;
}

export interface QrVerifyResult {
  valid: boolean;
  reason?: 'INVALID_FORMAT' | 'SESSION_MISMATCH' | 'EXPIRED' | 'INVALID_SIGNATURE';
  matchedStep?: number;
}

/**
 * Generates a high-entropy per-session HMAC secret.
 */
export function generateSessionSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Computes the deterministic discrete time-step for a given timestamp and rotation interval.
 */
export function computeTimeStep(nowMs: number, rotationSeconds: number): number {
  const intervalMs = Math.max(5, rotationSeconds) * 1000;
  return Math.floor(nowMs / intervalMs);
}

/**
 * Computes HMAC-SHA256 signature (hex, 32 chars / 128-bit truncated) for sessionId + step.
 */
export function signStep(sessionId: string, step: number, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`cc-att:${sessionId}:${step}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Derives a rotating 6-digit fallback code from the HMAC of the same sessionId + step.
 */
export function deriveSixDigitCode(sessionId: string, step: number, secret: string): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`cc-code:${sessionId}:${step}`)
    .digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * Builds the live rotating QR payload + 6-digit fallback code for the projector view.
 */
export function buildQrPayload(
  sessionId: string,
  secret: string,
  rotationSeconds: number,
  nowMs: number = Date.now()
): QrPayloadResult {
  const intervalMs = Math.max(5, rotationSeconds) * 1000;
  const step = computeTimeStep(nowMs, rotationSeconds);
  const signature = signStep(sessionId, step, secret);
  const sixDigitCode = deriveSixDigitCode(sessionId, step, secret);
  const expiresAtMs = (step + 1) * intervalMs;
  const validForSeconds = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));
  const token = `${sessionId}.${step}.${signature}`;

  return {
    sessionId,
    step,
    signature,
    token,
    sixDigitCode,
    validForSeconds,
    expiresAtMs,
    rotationSeconds,
  };
}

/**
 * Constant-time hex/string comparison that resists timing side-channels.
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a scanned QR token (or URL containing `?token=...`) against the current or previous time-step ONLY.
 */
export function verifyQrToken(
  rawToken: string,
  expectedSessionId: string,
  secret: string,
  rotationSeconds: number,
  nowMs: number = Date.now()
): QrVerifyResult {
  const extracted = extractTokenString(rawToken);
  const parts = extracted.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }

  const [sessionId, stepStr, sig] = parts;
  if (sessionId !== expectedSessionId) {
    return { valid: false, reason: 'SESSION_MISMATCH' };
  }

  const step = Number(stepStr);
  if (!Number.isInteger(step) || step < 0) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }

  const currentStep = computeTimeStep(nowMs, rotationSeconds);
  // Accept ONLY current step and immediately previous step
  if (step < currentStep - 1 || step > currentStep) {
    return { valid: false, reason: 'EXPIRED' };
  }

  const expectedSig = signStep(sessionId, step, secret);
  if (!safeEqual(sig, expectedSig)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  return { valid: true, matchedStep: step };
}

/**
 * Verifies a 6-digit fallback code against current or previous time-step ONLY.
 */
export function verifySixDigitCode(
  code: string,
  sessionId: string,
  secret: string,
  rotationSeconds: number,
  nowMs: number = Date.now()
): { valid: boolean; matchedStep?: number } {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return { valid: false };
  const currentStep = computeTimeStep(nowMs, rotationSeconds);
  for (const step of [currentStep, currentStep - 1]) {
    if (step < 0) continue;
    const expected = deriveSixDigitCode(sessionId, step, secret);
    if (safeEqual(normalized, expected)) {
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false };
}

/**
 * Extracts raw token from either a bare `sessionId.step.sig` string or a check-in URL.
 */
export function extractTokenString(input: string): string {
  const trimmed = input.trim();
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const t = url.searchParams.get('token');
      if (t) return t.trim();
    }
  } catch {
    // Fall through to raw token
  }
  return trimmed;
}

/**
 * Generates an unforgeable HMAC-signed event ticket code.
 */
export function generateEventTicketCode(
  eventId: string,
  userId: string,
  masterKey: string
): string {
  const nonce = crypto.randomBytes(4).toString('hex').toUpperCase();
  const payload = `${eventId}:${userId}:${nonce}`;
  const sig = crypto
    .createHmac('sha256', masterKey)
    .update(`cc-ticket:${payload}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `EVT-${nonce}-${sig}`;
}

/**
 * Verifies a signed event ticket format and HMAC signature.
 */
export function verifyEventTicketSignature(
  ticketCode: string,
  eventId: string,
  userId: string,
  masterKey: string
): boolean {
  const parts = ticketCode.trim().split('-');
  if (parts.length !== 3 || parts[0] !== 'EVT') return false;
  const [, nonce, sig] = parts;
  const expected = crypto
    .createHmac('sha256', masterKey)
    .update(`cc-ticket:${eventId}:${userId}:${nonce}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return safeEqual(sig, expected);
}

/**
 * Hashes a device fingerprint using SHA-256 so raw hardware traits are never persisted.
 */
export function hashDeviceFingerprint(rawFingerprint: string, salt: string): string {
  return crypto
    .createHmac('sha256', salt)
    .update(rawFingerprint.trim())
    .digest('hex');
}

/**
 * Haversine distance in meters between two WGS-84 coordinates.
 * Privacy rule: compute distance transiently at check-in and discard raw coordinates.
 */
export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Evaluates a geofence check without storing coordinates.
 */
export function evaluateGeofence(
  roomLat: number,
  roomLng: number,
  radiusMeters: number,
  studentLat?: number,
  studentLng?: number
): { provided: boolean; passed: boolean; distanceMeters: number | null } {
  if (typeof studentLat !== 'number' || typeof studentLng !== 'number') {
    return { provided: false, passed: false, distanceMeters: null };
  }
  const distanceMeters = calculateDistanceMeters(roomLat, roomLng, studentLat, studentLng);
  return {
    provided: true,
    passed: distanceMeters <= radiusMeters,
    distanceMeters,
  };
}

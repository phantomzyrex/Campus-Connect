# Rotating QR Attendance Protocol & Anti-Proxy Pipeline

## 1. Cryptographic Rotating Token

When faculty start an attendance session, the server generates a 256-bit random session secret (`secret`).
At any Unix timestamp `t` (in seconds) with rotation interval `R` (default 20s):

```text
step = floor(t / R)
sig  = HMAC-SHA256(secret, "{sessionId}:{step}").hex[0..15]
token = "{sessionId}.{step}.{sig}"
sixDigitCode = (HMAC-SHA256(secret, "code:{sessionId}:{step}").uint32BE % 1_000_000).padStart(6, '0')
```

- **Verification Window**: Accepts `step` and `step - 1` (previous grace window) using constant-time comparison (`crypto.timingSafeEqual`). Tokens from `step - 2` or earlier are rejected with `400 QR_EXPIRED`.
- **Replay Protection**: Every accepted `(sessionId, step, studentId)` tuple is atomically recorded with `SET NX EX (3 * R)` preventing duplicate reuse.

## 2. Anti-Proxy Verification Layers

1. **Enrollment Check**: Student must belong to the session's `(courseId, sectionId)`.
2. **Geofence (Privacy-Preserving)**: Computes Haversine distance between submitted coordinates and room centroid. Stores **only** `geo_passed` (boolean) and `distance_meters` (number). Raw latitude/longitude are never persisted.
3. **Device Binding**: Student's browser device fingerprint is hashed via `HMAC-SHA256(QR_MASTER_KEY, fp)`. First check-in registers the primary device. Subsequent check-ins from an unrecognized device are held as `PENDING` with flag `UNREGISTERED_DEVICE` for faculty review.
4. **Shared-Device Detection**: If two different students check in to the same session using the same `device_hash`, both records are flagged `SHARED_DEVICE` and held for review.
5. **Timing Anomaly Detection**: Flags clusters of check-ins arriving within 2 seconds from 3+ distinct network prefixes (`TIMING_ANOMALY`).

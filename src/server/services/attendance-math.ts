import type { AttendanceStatus } from '../../shared/types.ts';

export interface AttendanceCounts {
  present: number;
  late: number;
  excused: number;
  absent: number;
  pending: number;
  totalSessions: number;
  attendedEffective: number;
  denominatorEffective: number;
  percentage: number;
  canMiss: number;
  mustAttend: number;
  health: 'GOOD' | 'WARNING' | 'SHORTAGE';
}

/**
 * Pure attendance calculator:
 * - PRESENT and LATE always count as attended.
 * - EXCUSED either counts as attended (numerator & denominator) or is excluded from denominator per policy.
 * - PENDING is held pending review (does not count as present yet).
 * - Calculates exact "classes I can still miss while staying >= threshold" and "consecutive classes needed to reach >= threshold".
 */
export function calculateAttendanceMetrics(
  statuses: AttendanceStatus[],
  thresholdPercent: number = 75,
  excusedCountsAsPresent: boolean = true
): AttendanceCounts {
  let present = 0;
  let late = 0;
  let excused = 0;
  let absent = 0;
  let pending = 0;

  for (const s of statuses) {
    if (s === 'PRESENT') present++;
    else if (s === 'LATE') late++;
    else if (s === 'EXCUSED') excused++;
    else if (s === 'ABSENT') absent++;
    else if (s === 'PENDING') pending++;
  }

  const totalSessions = statuses.length;
  const attendedEffective = present + late + (excusedCountsAsPresent ? excused : 0);
  const denominatorEffective = excusedCountsAsPresent
    ? totalSessions
    : Math.max(0, totalSessions - excused);

  const percentage =
    denominatorEffective === 0
      ? 100
      : Number(((attendedEffective / denominatorEffective) * 100).toFixed(1));

  const targetRatio = Math.min(0.99, Math.max(0.01, thresholdPercent / 100));

  let canMiss = 0;
  let mustAttend = 0;

  if (denominatorEffective === 0) {
    canMiss = 0;
    mustAttend = 0;
  } else if (attendedEffective / denominatorEffective >= targetRatio) {
    // Largest integer m >= 0 such that attended / (denom + m) >= targetRatio
    // attended >= targetRatio * (denom + m) => m <= (attended / targetRatio) - denom
    canMiss = Math.max(0, Math.floor(attendedEffective / targetRatio - denominatorEffective + 1e-9));
    mustAttend = 0;
  } else {
    // Smallest integer k >= 1 such that (attended + k) / (denom + k) >= targetRatio
    // attended + k >= targetRatio * denom + targetRatio * k
    // k * (1 - targetRatio) >= targetRatio * denom - attended
    const needed = (targetRatio * denominatorEffective - attendedEffective) / (1 - targetRatio);
    mustAttend = Math.max(1, Math.ceil(needed - 1e-9));
    canMiss = 0;
  }

  let health: 'GOOD' | 'WARNING' | 'SHORTAGE' = 'GOOD';
  if (denominatorEffective > 0) {
    if (percentage < thresholdPercent) {
      health = 'SHORTAGE';
    } else if (percentage < thresholdPercent + 3) {
      health = 'WARNING';
    }
  }

  return {
    present,
    late,
    excused,
    absent,
    pending,
    totalSessions,
    attendedEffective,
    denominatorEffective,
    percentage,
    canMiss,
    mustAttend,
    health,
  };
}

export interface TimingCheckSample {
  studentId: string;
  checkedInAtMs: number;
  ipPrefix: string;
}

/**
 * Flags a timing anomaly when >= 5 distinct network prefixes check in within a 3-second burst.
 */
export function detectTimingAnomaly(
  recentSamples: TimingCheckSample[],
  nowMs: number,
  currentIpPrefix: string,
  windowMs: number = 3000,
  distinctPrefixThreshold: number = 5
): boolean {
  const withinWindow = recentSamples.filter((s) => Math.abs(nowMs - s.checkedInAtMs) <= windowMs);
  const prefixes = new Set(withinWindow.map((s) => s.ipPrefix));
  prefixes.add(currentIpPrefix);
  return prefixes.size >= distinctPrefixThreshold;
}

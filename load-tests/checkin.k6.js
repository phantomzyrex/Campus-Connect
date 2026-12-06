import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * CampusConnect Load Test (k6)
 * Simulates 200 concurrent student check-in bursts alongside timetable & notes reads.
 * Usage: k6 run -e BASE_URL=http://localhost:3000 -e SESSION_TOKEN=<qr_token> load-tests/checkin.k6.js
 */
export const options = {
  scenarios: {
    attendance_burst: {
      executor: 'ramping-vus',
      startVUs: 20,
      stages: [
        { duration: '15s', target: 200 },
        { duration: '30s', target: 200 },
        { duration: '10s', target: 0 },
      ],
      exec: 'studentBurst',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.02'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const STUDENT_EMAIL = __ENV.STUDENT_EMAIL || 'aarav.patel@campus.edu';
const STUDENT_PASSWORD = __ENV.STUDENT_PASSWORD || 'Student@123';

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ email: STUDENT_EMAIL, password: STUDENT_PASSWORD }),
    { headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'CampusConnect' } }
  );
  check(loginRes, { 'setup login ok': (r) => r.status === 200 });
  const body = loginRes.json();
  return { token: body.accessToken };
}

export function studentBurst(data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
    'Content-Type': 'application/json',
    'X-Requested-With': 'CampusConnect',
  };

  const tt = http.get(`${BASE_URL}/api/timetable/my`, { headers });
  check(tt, { 'timetable 200': (r) => r.status === 200 });

  const notes = http.get(`${BASE_URL}/api/courses/all/notes`, { headers });
  check(notes, { 'notes 200': (r) => r.status === 200 });

  if (__ENV.SESSION_TOKEN) {
    const chk = http.post(
      `${BASE_URL}/api/attendance/check-in`,
      JSON.stringify({ token: __ENV.SESSION_TOKEN, deviceFingerprint: `k6-vu-${__VU}` }),
      { headers }
    );
    check(chk, { 'check-in handled cleanly': (r) => r.status === 201 || r.status === 409 });
  }

  sleep(0.5);
}

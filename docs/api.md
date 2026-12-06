# CampusConnect API Reference

All endpoints are mounted under `/api`. Errors follow a uniform envelope:
```json
{ "error": { "code": "ERROR_CODE", "message": "Human readable message", "details": {} } }
```

## Auth & Profile
- `POST /api/auth/login` — Login with email/password; sets HttpOnly refresh cookie + returns memory `accessToken`.
- `POST /api/auth/refresh` — Rotates refresh cookie and returns fresh `accessToken`.
- `POST /api/auth/logout` — Revokes active session and clears refresh cookie.
- `POST /api/auth/forgot` / `POST /api/auth/reset` — Password reset flow.
- `POST /api/auth/change-password` — Update password (clears `mustChangePassword`).
- `GET /api/auth/me`, `PATCH /api/me/profile`, `GET/DELETE /api/me/devices`, `GET/DELETE /api/me/sessions`, `GET /api/me/export`, `POST /api/me/deactivate`.

## Academic Catalog & Admin
- `GET /api/catalog` — Departments, programs, terms, sections, rooms, courses, faculty, holidays.
- `POST/DELETE /api/departments`, `POST /api/programs|terms|courses|sections|rooms|holidays`.
- `GET/POST/PATCH /api/users`, `POST /api/devices/:userId/reset`.
- `POST /api/import/:entity` — Bulk CSV import with row-level validation report.
- `GET/PUT /api/settings`, `GET /api/audit-logs`.

## Timetable
- `GET /api/timetable/my`, `GET /api/timetable/section/:id`, `GET /api/timetable/free-rooms`, `GET /api/timetable/free-slots`.
- `POST/DELETE /api/timetable/slots` — Validates Room, Faculty, and Section clashes (returns `409 TIMETABLE_CONFLICT`).
- `POST /api/timetable/exceptions` — Cancel/Reschedule/Substitute with instant notifications.
- `GET /api/timetable/export.ics` & `GET /api/timetable/feed/:calendarToken.ics`.

## QR Attendance & Leave
- `GET/POST /api/attendance/sessions`, `GET /api/attendance/sessions/:id`, `GET /api/attendance/sessions/:id/qr`, `POST /api/attendance/sessions/:id/close`.
- `POST /api/attendance/check-in` — Rotating QR or 6-digit code check-in.
- `PATCH /api/attendance/records/:id` — Manual edit (post-close requires reason + writes AuditLog).
- `POST /api/attendance/sessions/:id/mark-all`, `POST /api/attendance/records/:id/approve-pending`.
- `GET /api/attendance/me`, `GET /api/attendance/student/:id` (IDOR protected), `GET /api/attendance/courses/:id/report`, `GET /api/attendance/defaulters`, `GET /api/attendance/export.csv`, `GET /api/attendance/export.pdf`.
- `POST /api/leave`, `GET /api/leave/me`, `GET /api/leave/pending`, `PATCH /api/leave/:id`.

## Notes, Events, Announcements & Analytics
- `GET/POST /api/courses/:id/notes`, `GET /api/notes/:id`, `GET /api/notes/:id/download` (presigned URL), `POST /api/notes/:id/versions|vote|bookmark|report|comments`, `GET /api/my/notes`, `GET/PATCH /api/moderation/notes`.
- `GET/POST /api/events`, `PATCH /api/events/:id/approval`, `POST/DELETE /api/events/:id/register`, `GET /api/my/tickets`, `GET /api/tickets/:id` (IDOR protected), `POST /api/events/:id/check-in`, `POST /api/events/:id/check-in/batch`, `POST /api/events/:id/complete`, `POST /api/events/:id/certificates`, `GET /api/certificates/:certNo/pdf`, `GET /api/certificates/verify/:certNo` (public).
- `GET/POST/DELETE /api/announcements`, `POST /api/announcements/:id/read`, `GET /api/announcements/:id/readers`.
- `GET /api/notifications`, `GET /api/search`, `GET /api/analytics/overview|attendance|notes|events`, `GET /api/health`.

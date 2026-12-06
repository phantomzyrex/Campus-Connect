# CampusConnect Threat Model & Security Controls

| Threat | Attack Vector | Mitigation Implemented |
| :--- | :--- | :--- |
| **Proxy Attendance via QR Photo Sharing** | Student sends screenshot of projector QR to remote friend | 20s rotating HMAC-SHA256 tokens, single-grace-step expiry, replay-key `SET NX`, optional classroom geofence, primary device binding, shared-device detection, and network timing anomaly flags. |
| **IDOR (Horizontal Privilege Escalation)** | Student requests another student's attendance, ticket, or pending note by ID | Central `can(actor, action, resource)` policy checks ownership & enrollment on `/attendance/student/:id`, `/tickets/:id`, and `/notes/:id`. |
| **XSS Token Exfiltration** | Malicious script reads `localStorage` for JWTs | Access token kept exclusively in Zustand memory; refresh token stored in `HttpOnly; SameSite=Lax` cookie with refresh rotation and `X-Requested-With` CSRF guard. |
| **Malicious File Upload / Path Traversal** | Attacker uploads `.exe` disguised as `.pdf` or uses `../` in file keys | Server checks extension whitelist, MIME type, file size, leading magic bytes (`%PDF`, PNG, JPEG, ZIP), generates UUID keys, and verifies `path.resolve` stays inside `UPLOADS_DIR`. |
| **Event Seat Overselling** | 20 concurrent requests for the final seat | Registration runs inside `BEGIN IMMEDIATE` ACID transaction counting active seats atomically before inserting `REGISTERED` vs `WAITLISTED`. |
| **Brute-Force Login** | Credential stuffing on `/api/auth/login` | Per-email+IP exponential lockout backoff + Helmet security headers + rate limiting. |
| **Location Surveillance** | Storing student GPS coordinates | Raw latitude/longitude are evaluated in memory and discarded; database stores only `geo_passed` and `distance_meters`. |

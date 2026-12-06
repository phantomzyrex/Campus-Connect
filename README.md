# CampusConnect — Smart Campus Portal

CampusConnect is a production-grade smart campus portal unifying role-based timetables, anti-proxy rotating QR attendance, study notes sharing, campus event ticketing & verifiable certificates, leave workflows, targeted announcements, and institutional analytics.

## Features by Role
- **Students (Mobile-First PWA)**: Today's live timetable + offline cache + `.ics` subscription, rotating QR & 6-digit attendance check-in, per-course attendance rings with "can miss / must attend" projections & calendar heatmap, enrolled-course study notes with inline PDF preview & Q&A, offline-ready QR event tickets, PDF certificates, leave applications, and real-time notifications.
- **Faculty**: One-click QR attendance sessions with full-screen Projector View, live Socket.IO check-in roster, anti-proxy flag review (geofence, device binding, shared device, timing anomaly), manual mark/bulk mark + audited post-close edits, timetable cancel/reschedule exceptions, notes moderation queue, leave approval (auto-marks sessions `EXCUSED`), section announcements with read receipts, and analytics.
- **Administrators**: Academic structure CRUD (departments, programs, terms, courses, sections, rooms with GPS radii, holidays), user & device binding management, bulk CSV import with row-level error reporting, event approvals, institution settings, immutable audit logs, and institution-wide analytics.
- **Event Organizers (Student Club Leads)**: Create clash-checked events, assign volunteers, run offline-resilient QR ticket check-in scanners with batch sync, track live registration/check-in conversion, and issue verifiable PDF certificates.

## Demo Accounts (Seeded Automatically)
| Role | Email | Password |
| :--- | :--- | :--- |
| **Admin** | `admin@campus.edu` | `Admin@123` |
| **Faculty** | `ananya.sharma@campus.edu` | `Faculty@123` |
| **Student** | `aarav.patel@campus.edu` | `Student@123` |
| **Event Organizer** | `priya.nair@campus.edu` | `Organizer@123` |

Public certificate verification sample: `/verify/CC-2026-CAR-0001`

## Local Setup
```bash
npm install
npm test
npm run dev
```
The portal starts on `http://localhost:3000` with an automatically seeded relational database (`data/campusconnect.db`).

## Docker Compose Deployment
```bash
docker-compose up --build
```
Starts `server`, `web` (Nginx proxy on `:8080`), `postgres`, `redis`, `minio` (`:9001` console), and `mailhog` (`:8025` inbox).

> **HTTPS Requirement**: Browser camera scanning (`getUserMedia`) and classroom geofencing (`navigator.geolocation`) require HTTPS outside `localhost`. Terminate TLS at your reverse proxy (Nginx/Caddy/Cloud Load Balancer) in production.

## Load Testing
```bash
k6 run -e BASE_URL=http://localhost:3000 load-tests/checkin.k6.js
```

## Documentation
- `docs/architecture.md` — System topology & security architecture
- `docs/qr-attendance.md` — Rotating HMAC-SHA256 QR protocol & anti-proxy checks
- `docs/api.md` — REST endpoint catalog
- `docs/threat-model.md` — Threat matrix & mitigations
- `docs/data-model.md` — Relational entities & full-text search indexes

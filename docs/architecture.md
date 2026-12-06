# CampusConnect Architecture

## System Overview

CampusConnect is a full-stack smart campus portal built with React 19 + Vite + TypeScript + Tailwind CSS (installable PWA) on the frontend and Node.js 22 + Express + Socket.IO on the backend.

```mermaid
graph TD
  Browser[PWA Client: React + Vite + Workbox] -->|HTTPS / REST + Cookies| API[Express API + Central Policy Layer]
  Browser -->|WebSocket JWT Auth| WS[Socket.IO Server]
  API --> DB[(Relational DB: SQLite WAL / PostgreSQL Prisma)]
  API --> Cache[(Runtime TTL Store / Redis)]
  API --> Files[(Signed Local Object Store / MinIO S3)]
  WS --> Cache
  Cron[Scheduled Jobs: Reminders, Auto-Close, Shortage Alerts] --> DB
  Cron --> WS
```

## Core Architectural Decisions

1. **Central Policy Layer (`src/server/policy/index.ts`)**: Every REST endpoint and Socket.IO room subscription delegates authorization to `can(actor, action, resource)`. No inline role checks are scattered across controllers.
2. **Memory-Only Access Tokens + Rotating HttpOnly Refresh Cookies**: Access JWTs (15m) live strictly in Zustand memory, mitigating XSS token theft. Refresh tokens (7d) live in `HttpOnly; SameSite=Lax` cookies and rotate on every `/api/auth/refresh` call with an `X-Requested-With` CSRF guard.
3. **ACID Atomic Transactions**: Event registrations, waitlist promotions, attendance closures, and leave approvals run inside `BEGIN IMMEDIATE` transactions to prevent overselling or race conditions under concurrent load.
4. **Offline-First PWA**: `vite-plugin-pwa` caches the shell and timetable/ticket API responses, while client localStorage caches tickets and queues volunteer ticket check-in scans offline for batch synchronization.

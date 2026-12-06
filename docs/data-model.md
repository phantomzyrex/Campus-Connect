# CampusConnect Data Model

The relational schema spans 28 normalized tables covering:
- **Identity & Security**: `users`, `student_profiles`, `faculty_profiles`, `devices`, `user_sessions`, `password_resets`, `audit_logs`.
- **Academic Structure**: `institution_settings`, `departments`, `programs`, `terms`, `sections`, `courses`, `rooms`, `enrollments`, `course_assignments`, `holidays`.
- **Timetable**: `timetable_slots`, `timetable_exceptions`.
- **Attendance & Leave**: `attendance_sessions`, `attendance_records`, `leave_requests`.
- **Notes**: `note_folders`, `notes`, `note_versions`, `note_votes`, `note_bookmarks`, `note_comments`, `note_reports`.
- **Events & Certificates**: `events`, `event_registrations`, `event_volunteers`, `certificates`, `event_feedback`.
- **Communications**: `announcements`, `announcement_reads`, `notifications`, `push_subscriptions`.

## PostgreSQL Full-Text Search (Production)
When deploying with `prisma/schema.prisma` against PostgreSQL 16, add a GIN index over `notes(title, description)` and `events(title, description)`:
```sql
CREATE INDEX idx_notes_fts ON "Note" USING GIN (to_tsvector('english', title || ' ' || description));
CREATE INDEX idx_events_fts ON "Event" USING GIN (to_tsvector('english', title || ' ' || description));
```

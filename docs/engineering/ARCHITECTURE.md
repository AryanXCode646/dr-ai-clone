# System Architecture

- **Frontend:** React 18 + TypeScript + Material UI + Tailwind CSS (`src/`).
- **Backend:** Express + TypeScript + Mongoose (`dr-ai-backend/src/`).
- **Persistence:** MongoDB (readiness checked via `/api/health/ready`; DB-backed routes return `503` when disconnected).
- **Appointment Reservation Consistency:**
  - `Appointment` quantizes `[scheduledStart, scheduledEnd)` into 1-minute epoch `slotBuckets`.
  - Compound partial unique indexes on `(doctorId, slotBuckets)` and `(patient, slotBuckets)` (for active statuses `scheduled`, `confirmed`, `in_progress`) atomically prevent overlapping bookings at the storage engine level.
- **Image Intake (`POST /api/chat/upload-image`):**
  - Verifies Base64 encoding, `3.75 MB` max size, and JPEG/PNG/WEBP magic bytes in memory.
  - Explicitly returns `persisted: false` and `reviewMode: 'demo_clinician_intake'`. No disk/cloud storage or automated vision diagnosis is performed.
- **Real vs. Simulated:**
  - Auth, RBAC, appointment persistence, prescription persistence, and deterministic AI safety screening are implemented.
  - Telehealth remote participants and unconfigured email delivery are simulated/explicitly disabled.

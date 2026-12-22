# Security Engineering Overview

> [!NOTE]
> Dr.AI is an engineering and educational prototype. It is not clinically validated and holds no healthcare or security certifications.

## Implemented Controls

- **Environment & Secret Enforcement** (`dr-ai-backend/src/config/env.ts`):
  - Production rejects `DEMO_MODE=true`.
  - Production requires `JWT_SECRET` (at least 32 characters; known insecure placeholders rejected) and `MONGODB_URI`.
- **Region-Aware Emergency Guidance** (`dr-ai-backend/src/config/emergency.ts`, `src/config/emergency.ts`):
  - Controlled explicitly via `EMERGENCY_REGION` (backend) and `VITE_EMERGENCY_REGION` (frontend): `IN` (`112`, verified MHA ERSS), `US` (`911`), `GB` (`999`), `EU` (`112`).
  - Never inferred from IP address, browser locale, or geolocation.
  - Unknown or unset regions render generic `"Contact your local emergency services immediately..."` guidance with **no invented telephone number**.
  - LLM output cannot override or inject emergency telephone numbers; deterministic emergency screening runs before provider calls.
- **Demo Account Restrictions & Seed Ownership** (`dr-ai-backend/src/seed/seed.ts`):
  - Demo seeding is disabled in production and opt-in only via `DEMO_MODE=true` in non-production environments.
  - `Doctor.userId` and `Appointment.doctorAccountId` both reference the real demo doctor account (`ObjectId`); seeding is idempotent and never uses mutable names for authorization.
  - Demo administrator seeding requires `SEED_DEMO_ADMIN=true` and `DEMO_ADMIN_PASSWORD` (at least 12 characters).
- **Password Reset & Server-Side Session Revocation** (`dr-ai-backend/src/routes/auth.ts`, `dr-ai-backend/src/models/User.ts`, `dr-ai-backend/src/middleware/auth.ts`):
  - Reset tokens are stored as SHA-256 hashes with a 1-hour expiry and cleared on use.
  - `UnconfiguredEmailService` redacts outgoing content and reports `delivered: false`.
  - JWT verification enforces `HS256` and validates `tokenVersion` against MongoDB.
  - Both `POST /api/auth/logout` and password resets atomically increment `tokenVersion` (`$inc: { tokenVersion: 1 }`), immediately revoking **all** active sessions for that user account without an unbounded in-memory blacklist.
  - Frontend `AuthContext.logout()` captures the active token before clearing `localStorage` so logout revocation does not race client cleanup, and still clears local state if the network request fails.
- **Authorization & RBAC** (`dr-ai-backend/src/routes/appointments.ts`, `dr-ai-backend/src/routes/prescriptions.ts`):
  - Doctor authorization uses immutable database identifiers (`doctorAccountId` and `doctorId`) instead of mutable display names (`doctorName`).
  - Patients cannot issue prescriptions or modify appointment clinical states.
  - Ambiguous legacy records lacking `doctorAccountId` remain inaccessible to non-admin doctors (fail-closed).
- **API & Input Hardening** (`dr-ai-backend/src/app.ts`):
  - Helmet security headers, explicit production CORS allowlist, `5mb` JSON body limit, `noSqlInjectionSanitizer`, rate limiting, and structured request logging with correlation IDs.

## Accessibility Verification Status

- Automated `@axe-core/playwright` WCAG 2.2 AA scans (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) report **0 critical, 0 serious, 0 moderate, 0 minor violations** across `/`, `/login`, `/signup`, `/chat`, `/video-consult`, and `/profile`.
- Reduced-motion preference (`@media (prefers-reduced-motion: reduce)`) is respected in `src/index.css`.
- Automated scans do **not** constitute WCAG certification; manual screen-reader testing (NVDA/VoiceOver), full dialog focus-trap audits, and touch-target verification remain required.

## Dependency Security Status

- **Root all (`npm audit`):** **0** known advisories.
- **Root production (`npm audit --omit=dev`):** **0** known advisories.
- **Backend production (`npm --prefix dr-ai-backend audit --omit=dev`):** **0** known advisories (`mongoose@9.13.6` with `mongodb@7.9.1`).
- **Backend full audit (including `devDependencies`):** **18** moderate entries cascading from **4 unique GHSA identifiers** in Jest/ts-jest dev tooling (`GHSA-3g3m-2fjr-6pw4`, `GHSA-qxr8-q827-836c`, `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`). Upstream `jest@30.5.2` and `test-exclude@8.0.0` (latest) still declare `glob@^13.0.6` and `minimatch@^10.2.2`, while patched releases (`glob@14.0.6`, `minimatch@11.0.8`) are semver-major bumps. Not shipped to production; tracked explicitly without `--force` or incompatible overrides.

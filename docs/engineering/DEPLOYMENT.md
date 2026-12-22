# Deployment & Environment

## Node.js Baseline
- Required engine: `>=26.0.0` (pinned in `.nvmrc`, `package.json`, and `dr-ai-backend/package.json`; verified on `v26.15.1`).
- CI (`.github/workflows/ci.yml`) runs on Node.js `26`.

## Required Production Environment Variables (Backend)
- `NODE_ENV=production`
- `MONGODB_URI` (required)
- `JWT_SECRET` (required, ≥32 chars, not a known placeholder)
- `CORS_ORIGIN` (explicit comma-separated origin allowlist)
- `DEMO_MODE` (must NOT be `true`)
- Optional:
  - `EMERGENCY_REGION`: Explicit region code for emergency dispatch number (`IN` → `112`, `US` → `911`, `GB` → `999`, `EU` → `112`). Unset/unknown displays generic local emergency guidance with no invented number.
  - `OPENAI_API_KEY`, `OPENAI_MODEL`
  - `EMAIL_WEBHOOK_URL`, `EMAIL_API_KEY`, `EMAIL_FROM`

## Frontend Environment Variables
- `VITE_API_URL`: Backend API base URL (default: `http://localhost:5000/api`)
- `VITE_DEMO_MODE`: Set `true` only for non-production demo mode (strictly disabled in production builds)
- `VITE_EMERGENCY_REGION`: Explicit region code matching backend `EMERGENCY_REGION` (`IN`, `US`, `GB`, `EU`, or empty for generic guidance). Never inferred from IP or geolocation.

> [!IMPORTANT]
> Never store secrets, database credentials, or API keys in `VITE_`-prefixed variables, as Vite embeds them into client-side JavaScript bundles.

## Verification Commands
```bash
npm test
npm run build
npm run build:backend
npm --prefix dr-ai-backend test -- --detectOpenHandles --runInBand
npm run evaluate:ai
npx playwright test --reporter=list
npm audit --omit=dev
npm --prefix dr-ai-backend audit --omit=dev
```

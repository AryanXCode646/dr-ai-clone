# Threat Model

| Threat | Mitigation | Status |
|---|---|---|
| Demo admin exposed in production | `validateConfig()` rejects `DEMO_MODE=true` in production; `seedDatabase()` exits early | Implemented |
| Password reset token leakage in logs | `UnconfiguredEmailService` redacts content and never logs tokens | Implemented |
| Stale JWT reuse after password reset | `tokenVersion` incremented on reset and verified against DB in `authenticate` | Implemented |
| Privilege escalation / IDOR via mutable display name | Removed `doctorName` auth checks; enforced `doctorAccountId` / `doctorId` | Implemented |
| Race-condition double booking | Partial unique multikey indexes on `slotBuckets` | Implemented |
| False reassurance on unknown AI complaints | Returns `urgency: 'Unassessed'`, `assessmentStatus: 'unassessed'`, `possibleConditions: []` | Implemented |
| Spoofed image uploads | Magic-byte validation on decoded binary buffer | Implemented |
| Vulnerable production backend packages | `mongodb`/`mongoose` critical advisories and `semver` moderate advisory | Open (documented) |

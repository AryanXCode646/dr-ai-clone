# AI Safety & Evaluation

> [!IMPORTANT]
> Dr.AI's deterministic safety rules and synthetic evaluation vectors are engineering safeguards only. They do **not** constitute clinical validation or a medical device.

## Safety Architecture

1. **Deterministic Emergency Screening First:**
   `ClinicalConversationService.evaluateSafety()` runs regex-based screening (with negation guards) *before* any LLM call. When triggered, it returns `urgency: 'Emergency'`, `isEmergency: true`, `assessmentStatus: 'assessed'`, `provenance: 'emergency_escalation'`, and `confidence: null`.
2. **Structured Output Validation:**
   LLM responses are parsed against `ClinicalResponseSchema` (Zod strict) and `validateStructuredOutput()`, enforcing urgency consistency (overall urgency cannot be lower than any condition's urgency).
3. **Safe `Unassessed` Fallback:**
   When no live LLM provider is configured (demo/non-production mode) and a complaint does **not** match a deterministic demo keyword pattern, `generateExplicitDemoResponse()` returns:
   - `assessmentStatus: 'unassessed'`
   - `urgency: 'Unassessed'`
   - `possibleConditions: []`
   - `provenance: 'unavailable'`
   - `confidence: null`
   It never assigns `Low` urgency or invents conditions for an unrecognized complaint.
4. **Frontend Representation:**
   `src/pages/Chat.tsx` and `src/types/index.ts` support `'Unassessed'` urgency with a distinct amber warning badge (`Unassessed`).

## Synthetic Evaluation Harness (`dr-ai-backend/evaluation/evaluate.ts`)

Verified results on 25 synthetic vectors (`npm run evaluate:ai --prefix dr-ai-backend`):
- True Positives (Emergency): 12 | True Negatives: 13 | False Positives: 0 | False Negatives: 0
- Precision / Recall / F1: 100.00%
- Structured Output Validity: 100.00% (25/25)
- Malformed Output Rejection: 100.00% (8/8)
- Expected Urgency Accuracy: 100.00% (16/16, including `Unassessed` fallback cases)
- Zero-Fabricated-Confidence: PASS (`null` across all vectors)
- Emergency Override Invariant: PASS

# Third-Round Remediation Prompt — TMK UAE Welfare Community Fund

Use this prompt only **after** approving the Phase 0 findings in `THIRD_ROUND_SECURITY_REVIEW.md`. Do **not** modify `POST /api/public/assistance/track` (explicitly kept as date + 6-digit sequence per prior decision) and do **not** refactor unrelated working code.

---

## Goal

Remediate confirmed Medium and Low findings (`R3-001` through `R3-011`) from the third-round Phase 0 security review with minimal, surgical changes and regression tests.

## Required Fixes (Strict Scope)

### Group 1 — Medium Financial & Governance Fixes
1. **`R3-001` — Block Self-Approval in Bulk Payment Approval (`src/server/routes.ts:3914–3970`)**:
   - Inside `POST /api/contributions/payments/approve-all`, skip any pending row where `row.submitted_by_user_id === auth.userAccountId`.
   - Record `payment_self_approval_blocked` audit event (or return `skippedSelfSubmitted` count in the JSON response) while still approving eligible rows submitted by others.
   - **Test:** Add unit/E2E test confirming an SSO admin's own pending payment stays `pending` after `approve-all`.
2. **`R3-002` — Enforce Approved Amount, Currency & Server-Derived Idempotency Key on Payout (`src/server/routes.ts:6038–6115`)**:
   - After locking `reqRow` (`FOR UPDATE`), reject (`400` or `409`) if `payoutCurrency !== reqRow.currency_code` or `toMinorUnits(payoutAmountNum) !== toMinorUnits(reqRow.requested_amount)`.
   - Replace client-supplied `body.idempotencyKey` with server-derived `asst-payout-${requestId}`.
   - **Test:** Assert mismatched payout amount/currency returns `400`/`409` and replaying with a different body `idempotencyKey` returns `alreadyPaid: true` without double posting.
3. **`R3-003` — Reject Invalid Vote Decision Values (`src/server/routes.ts:5738`)**:
   - Replace implicit ternary default to `'approved'` with explicit validation requiring `req.body?.decision === 'approved' || req.body?.decision === 'rejected'`, returning `400` otherwise.
   - **Test:** Assert missing, empty, or misspelled `decision` values (e.g., `'reject'`) return `400` with zero vote row inserted.
4. **`R3-004` — Validate Finite Settlement Charges, Lock Month & Server-Derived Key (`src/server/routes.ts:6599–6632`)**:
   - Validate `Number.isFinite` and `>= 0` (with reasonable upper cap) for `txCharge`, `taxAmt`, and `otherAmt`, returning `400` on `NaN`/`Infinity`/negative values.
   - Acquire `pg_advisory_xact_lock` derived from `settlementMonthKey` (or catch PostgreSQL `23505` and return `409`), and force server-derived `idempotencyKey = \`uae-settle-${month}\``.
   - **Test:** Assert `NaN`/`Infinity` return `400`, and two concurrent confirms for the same month return exactly one `200` and one `409`.

### Group 2 — Low Defense-in-Depth & Hygiene Fixes
5. **`R3-005` — Voice Deletion SSO Gate & Error Masking (`src/server/routes.ts:4649–4766`)**:
   - Add `requireSsoForPrivileged` if voice note deletions on committee reviews must match SSO voting policy, and return a generic message on `500` errors (log real error server-side).
6. **`R3-006` — Disable Redirect Following on Reset Webhook (`src/server/routes.ts:808`)**:
   - Pass `redirect: 'error'` to `fetch()` when delivering `PASSWORD_RESET_WEBHOOK_URL`.
7. **`R3-007` — Safe GCS Upload/Delete Transaction Ordering (`src/server/routes.ts:188–216, 5867`)**:
   - Clean up newly uploaded GCS objects if the surrounding DB transaction rolls back, and run `deleteObjectFromGcs` only **after** `db.transaction` commits.
8. **`R3-008` — Case-Insensitive Expanded Audit Redaction (`src/server/audit.ts:18–36`)**:
   - Lowercase key checks and add `signedurl`, `resetlink`, `webhooksecret`, `apikey`, `privatekey`, `vapidprivatekey`, `p256dh`, `auth`, and `recoveryemail`.
9. **`R3-009` — Increase Reset Token Entropy (`src/server/crypto.ts:79–82`)**:
   - Update reset token generation to `crypto.randomBytes(32)` (256-bit entropy) matching documentation.
10. **`R3-010` — Dependency Hygiene (`package.json`)**:
    - Remove unused `@google/genai` if confirmed unused. Plan a separate migration PR moving `scripts/deploy-db.ts` to versioned SQL migrations (`drizzle-orm/node-postgres/migrator`) so `drizzle-kit` can move to `devDependencies`. Never run `npm audit fix --force`.
11. **`R3-011` — Rate Limits on Notifications/Push & Exact Minor-Unit Sum (`src/server/routes.ts:1200–1389`, `src/server/ledger.ts:183`)**:
    - Add distributed per-user rate limits on `/notifications*` and `/push/*`.
    - Replace `Math.round(Number(row.total) * 100)` with safe integer/string-decimal parsing in `getAccountBalances`.

## Acceptance Criteria & Verification

- `npm run lint` (`tsc --noEmit`) exits `0`
- `npm run test:unit` passes (including new tests for `R3-001`..`R3-009`)
- `npm run build` succeeds
- `npm audit --omit=dev --audit-level=high` exits `0`
- Full `npm run test:e2e` passes in headless Chromium (including concurrent/negative checks)
- All migration/rollback notes documented (all Group 1 & 2 fixes are backwards-compatible code changes with zero breaking DB schema changes; reverting Cloud Run revision rolls back safely).

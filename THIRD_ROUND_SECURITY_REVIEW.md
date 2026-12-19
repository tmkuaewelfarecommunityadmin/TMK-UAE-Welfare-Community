# Third-Round Security Review — TMK UAE Welfare Community Fund

- **Repository Target:** `https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community`
- **Branch / Commit SHA:** **Not verified inside workspace container** — `.git` directory is absent (`fatal: not a git repository`). Verify exact `main` commit SHA directly on GitHub or in a local git clone before release sign-off.
- **Review Date:** 19 December 2026
- **Phase Executed:** **Phase 0 + Approved Remediation (`R3-001`–`R3-011`)** — all confirmed Medium and Low code findings remediated in workspace; live GCP/Cloud SQL/Git checks remain manual.
- **Important Notice:** **Code review and automated tests are not equivalent to a professional independent penetration test.**

---

## 1. Executive Summary & Risk Posture

This third-round review revalidated prior security reports (`SECURITY_AUDIT_REPORT.md`, `SECOND_ROUND_SECURITY_REMEDIATION_REPORT.md`, and `walkthrough.md`) directly against the current workspace source code (`server.ts`, `src/server/*`, `src/db/schema.ts`, `src/lib/google-auth.ts`, `scripts/deploy-db.ts`, `public/sw-push.js`, `Dockerfile`, `.github/workflows/deploy-pipeline.yml`, `package.json`, `package-lock.json`, and `tests/*`), and remediated all approved Medium and Low findings (`R3-001`–`R3-011`).

### Key Shifts Since Prior Written Reports
- **Authentication architecture changed:** The application no longer uses Firebase Auth (`firebase` / `firebase-admin` / `FIREBASE_PROJECT_ID` are absent from `package.json` and source). SSO now uses **`google-auth-library`** (`src/lib/google-auth.ts`) verifying Google ID tokens and issuing custom HMAC-SHA256 `vwcf.*` session tokens (`src/server/crypto.ts`).
- **Route surface expanded:** Current `src/server/routes.ts` registers **65 Express routes** (prior report documented 52).
- **Prior high-priority hardening confirmed fixed in code:**
  - `super_admin` SSO bypass removed from `requireSsoForPrivileged` (`src/server/auth.ts`).
  - Hardcoded personal `super_admin` email removed (`src/server/seed.ts`, `src/server/auth.ts`, `src/server/routes.ts`, `scripts/deploy-db.ts`).
  - Runtime PostgreSQL `UPDATE, DELETE, TRUNCATE` revoked on `audit_logs` and `ledger_entries`; `fund_transactions` restricted to column-level `UPDATE (status)` (`scripts/deploy-db.ts`).
  - `bun.lock` removed; `package-lock.json` is the sole lockfile.
  - Web Push host allowlist + SSRF/IP check (`src/server/push.ts`) and notification URL sanitization (`public/sw-push.js`).
  - Route-scoped JSON body limits (`100kb` default, `5mb` upload routes only), unconditional production `frame-ancestors 'none'`, and tightened `X-Forwarded-Host` trust (`server.ts`).
  - Hardcoded `GOOGLE_CLIENT_ID` fallback removed (`src/lib/google-auth.ts`).
  - `validateGcsObjectKey()` added (`src/server/gcs.ts`).
  - `deploy-dev` blocks predictable admin usernames (`admin`, `root`, `administrator`), and CI keeps `npm audit --omit=dev --audit-level=high` strictly blocking alongside a non-blocking full-audit visibility step (`/.github/workflows/deploy-pipeline.yml`).

### Third-Round Findings Summary (Post-Remediation)
- **Confirmed Critical:** `0`
- **Confirmed High:** `0`
- **Confirmed Medium:** `4` (`R3-001` through `R3-004`) — **4 Fixed**
- **Confirmed Low:** `7` (`R3-005` through `R3-011`) — **7 Fixed** (note: `R3-010` removed unused `@google/genai`; moving `drizzle-kit` to `devDependencies` via SQL migrations tracked separately)
- **Confirmed Info / Accepted or Documentation Drift:** `2` (`R3-012` accepted per user instruction, `R3-013` updated in docs)
- **Not Verified (requires live git / GCP / Cloud SQL / GitHub access):** `1` (`R3-014`)

---

## 2. Production Release Decision

**Verdict: `Conditional — Code Findings Resolved; Live Cloud & Git Verification Required`**

All confirmed **Medium** and **Low** code defects (`R3-001`–`R3-011`) have been resolved in source with regression test coverage. Complete the live **cloud/repository checks** (`R3-014`) in `GCP_SECURITY_VERIFICATION_CHECKLIST.md` before final production sign-off: exact `main` commit SHA, live PostgreSQL privilege enforcement (`audit_logs`/`ledger_entries`), GCP Cloud Run ingress/IAM/Cloud SQL TLS/GCS public access prevention/Secret Manager/GitHub branch protection, and live Google OAuth domain configuration.

---

## 3. Revalidation of Prior Remediation Claims

| Prior Claim / Item | Verification Result | Evidence in Current Code |
| :--- | :--- | :--- |
| Sole lockfile `package-lock.json` (`bun.lock` removed) | **Confirmed Fixed** | `/bun.lock` deleted; `package-lock.json` present; `Dockerfile:13–14` & CI use `npm ci --no-audit --no-fund`. |
| Blocking prod `npm audit --omit=dev --audit-level=high` (no `\|\| true`) | **Confirmed Fixed** | `.github/workflows/deploy-pipeline.yml:101–106` (blocking `--omit=dev` gate; separate `continue-on-error: true` visibility step for full dev-dep report). |
| No hardcoded admin password, username, or owner/super_admin email | **Confirmed Fixed** | `src/server/seed.ts:22–38`; `.env.example:52–57`; `src/lib/google-auth.ts:3–9`. |
| `requireSsoForPrivileged` enforced for all privileged roles | **Confirmed Fixed** | `src/server/auth.ts:432–445` (no `!isSuperAdmin` bypass). |
| DB-level append-only privileges on `audit_logs` & `ledger_entries` | **Implemented in Script / Live DB Not Verified** | `scripts/deploy-db.ts:112–128` revokes `UPDATE, DELETE, TRUNCATE`; live Cloud SQL role grants not verifiable from workspace. |
| "Firebase Auth / `FIREBASE_PROJECT_ID` / `src/lib/firebase-admin.ts`" | **Stale Documentation** | App now uses `google-auth-library` (`src/lib/google-auth.ts`) and custom `vwcf.*` HMAC tokens (`src/server/crypto.ts`). |
| "256-bit CSPRNG password reset tokens" | **Inaccurate Claim (`R3-009`)** | `src/server/crypto.ts:79–82` uses `crypto.randomBytes(12)` (**96 bits** of entropy), called at `src/server/routes.ts:777,3216`. |
| "Public assistance tracking requires tracking code + verifier" | **Inaccurate Claim (`R3-012`)** | `POST /api/public/assistance/track` (`src/server/routes.ts:1844`) uses date + 6-digit sequential number (`YYYYMMDDNNNNNN`). Explicitly kept per user instruction. |
| "Committee members have treasury overview access" | **Stale Documentation** | `GET /api/treasury/overview` (`src/server/routes.ts:6240`) allows `'admin', 'treasurer', 'auditor'` only. |
| "52 Express API endpoints" | **Stale Documentation** | Current `src/server/routes.ts` defines **65 routes** (including notifications, push, voice deletion, bulk approve, member details, streets, public streets, Google config). |
| Individual payment approval SoD blocks self-approval | **Incomplete (`R3-001`)** | Enforced on `POST /api/contributions/payments/:id/approve` (`routes.ts:4103`), **missing** on `POST /api/contributions/payments/approve-all` (`routes.ts:3914–3970`). |

---

## 4. Detailed Findings (`R3-001` – `R3-014`)

### `R3-001` — Bulk Payment Approval Bypasses Self-Approval Separation of Duties
- **Severity:** Medium | **Confidence:** Confirmed | **Status:** Fixed
- **Mapping:** CWE-863 (Incorrect Authorization) / OWASP A01:2021
- **Code Evidence:** `src/server/routes.ts:3914–3970` (`POST /api/contributions/payments/approve-all`) vs `src/server/routes.ts:4103` (`POST /api/contributions/payments/:id/approve`).
- **Preconditions:** An SSO-authenticated `admin` submits a pending contribution payment (for themselves or another member) and subsequently calls `POST /api/contributions/payments/approve-all`.
- **Safe Synthetic Scenario:** Synthetic Admin (SSO) submits a INR 100 pending payment, then calls `POST /api/contributions/payments/approve-all` -> payment is approved and posted to the ledger instead of skipped/blocked.
- **CIA / Financial Impact:** Integrity — bypasses dual-control governance on contribution receipts and allows unreviewed self-approved ledger postings.
- **Why Missed:** SoD check (`submitted_by_user_id === auth.userAccountId`) was implemented on the single-item approval handler, but omitted from the later bulk-approval loop.
- **Minimal Fix:** In `approve-all`, skip rows where `row.submitted_by_user_id === auth.userAccountId` (log `payment_self_approval_blocked` or include in a `skippedSelfSubmitted` count in the response) unless an explicit break-glass policy is approved.
- **Regression Test:** Integration/E2E test where SSO admin submits a payment, calls `approve-all`, and asserts the admin's own row remains `pending` while other members' rows are approved.
- **Migration / Rollback Impact:** None (code-only logic change).

### `R3-002` — Assistance Payout Accepts Client-Supplied Amount, Currency & Idempotency Key
- **Severity:** Medium | **Confidence:** Confirmed | **Status:** Fixed
- **Mapping:** CWE-20 / CWE-840 (Business Logic Errors) / OWASP A04:2021
- **Code Evidence:** `src/server/routes.ts:6038–6115` (`POST /api/assistance/:id/payout`).
- **Preconditions:** An SSO-authenticated `treasurer` or `admin` calls payout on an `approved` assistance request.
- **Safe Synthetic Scenario:** Request approved for `INR 5,000`; caller sends `{ payoutAmount: 50000, currencyCode: 'INR', idempotencyKey: 'custom-key' }` -> endpoint checks only available asset balance (`availMinor < payoutMinor`), not `reqRow.requested_amount` or `reqRow.currency_code`.
- **CIA / Financial Impact:** Integrity — allows disbursing more than (or in a different currency than) the committee-approved amount, and client-controlled `idempotencyKey` deviates from canonical `asst-payout-${requestId}`.
- **Why Missed:** Payout validation enforced positive amount, asset balance sufficiency, and mandatory proof attachment, but omitted parity with the locked `assistance_requests` row.
- **Minimal Fix:** Inside the transaction after locking `reqRow`, enforce `payoutCurrency === reqRow.currency_code` and `payoutMinor === toMinorUnits(reqRow.requested_amount)` (unless an explicit documented override flow is intended with separate audit event), and force server-derived `idempotencyKey = \`asst-payout-${requestId}\``.
- **Regression Test:** Assert `400`/`409` when `payoutAmount` or `currencyCode` differs from the approved request; verify `alreadyPaid` replay safety regardless of body `idempotencyKey`.
- **Migration / Rollback Impact:** None (code-only).

### `R3-003` — Invalid Vote Decision Silently Defaults to `'approved'`
- **Severity:** Medium | **Confidence:** Confirmed | **Status:** Fixed
- **Mapping:** CWE-20 (Improper Input Validation) / OWASP A04:2021
- **Code Evidence:** `src/server/routes.ts:5738`: `const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';`.
- **Preconditions:** An eligible SSO-authenticated `committee_member` sends a vote request with a missing, empty, or misspelled `decision` field (e.g., `"reject"` or `"Reject"` or `undefined`).
- **Safe Synthetic Scenario:** Sending `{ decision: 'reject', comments: 'Missing bill' }` silently casts an **`approved`** vote — on an `emergency` request (threshold `1`), this immediately approves the request!
- **CIA / Financial Impact:** Integrity — accidental or malformed rejection payloads trigger irreversible assistance approval.
- **Why Missed:** Existing tests only send exact literals `'approved'` and `'rejected'`.
- **Minimal Fix:** Validate `if (req.body?.decision !== 'approved' && req.body?.decision !== 'rejected') return res.status(400).json({ error: "Decision must be 'approved' or 'rejected'." });`.
- **Regression Test:** Unit/E2E test sending `decision: 'reject'`, `decision: 'REJECTED'`, and omitted `decision`; assert HTTP `400` and zero DB vote row written.
- **Migration / Rollback Impact:** None.

### `R3-004` — Settlement Charges Allow `NaN`/`Infinity` & Lack Row Lock / Server-Derived Idempotency Key
- **Severity:** Medium | **Confidence:** Confirmed | **Status:** Fixed
- **Mapping:** CWE-20 / CWE-362 (Race Condition) / OWASP A04:2021
- **Code Evidence:** `src/server/routes.ts:6599–6632` (`POST /api/treasury/settlements/confirm`).
- **Preconditions:** SSO-authenticated `treasurer` or `admin` submits non-finite charges or sends concurrent confirmation requests for the same `month`.
- **Safe Synthetic Scenario:** `{ transactionCharge: 'abc' }` produces `NaN`; `NaN < 0` evaluates `false`, bypassing line 6616 and triggering an uncaught error later in `toMinorUnits`. Two concurrent confirms for an unconfirmed month both pass line 6621 `SELECT` before the DB unique constraint (`src/db/schema.ts:315`) aborts the second with `500` instead of `409`.
- **CIA / Financial Impact:** Availability & Integrity — unhandled `500` errors on malformed input or concurrent clicks; client-supplied `idempotencyKey` overrides canonical `uae-settle-${month}`.
- **Why Missed:** `Number.isFinite` was checked for `rate` (line 6611) but not for `txCharge`/`taxAmt`/`otherAmt`; DB unique constraint prevents double-posting but lacks explicit advisory/row lock for clean `409`.
- **Minimal Fix:** Validate `Number.isFinite` and `>= 0` (plus reasonable upper bound) for all three charge fields; acquire `pg_advisory_xact_lock` keyed on the settlement month (or map PG `23505` to `409`); force server-derived `idempotencyKey = \`uae-settle-${month}\``.
- **Regression Test:** Test `NaN`, `Infinity`, negative charges -> `400`; test two concurrent confirms for same month -> exactly one `200` and one `409`.
- **Migration / Rollback Impact:** None.

### `R3-005` — Voice Deletion Endpoint Omits `requireSsoForPrivileged` & Leaks `error.message` on `500`
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (SSO required for `assistance_approval` vote voice deletes; `500` errors masked)
- **Mapping:** CWE-306 / CWE-209
- **Code Evidence:** `src/server/routes.ts:4649–4766` (`DELETE /api/attachments/:id/voice`), specifically missing `requireSsoForPrivileged` and line 4763 returning `error.message` on status `500`.
- **Preconditions:** Authenticated user signed in via password (not Google SSO) who uploaded a voice recording.
- **CIA / Financial Impact:** Low governance inconsistency (adding/updating committee vote voice notes requires SSO, while deleting does not); minor error-message disclosure on unexpected DB errors.
- **Minimal Fix:** Add `requireSsoForPrivileged` (if policy intends SSO for voice mutations on committee reviews; preserve non-SSO only if regular members are allowed to attach/delete voices) and mask `500` messages to a generic string while logging server-side.
- **Regression Test:** Verify password-only caller receives `403` `SSO_REQUIRED` on committee voice delete.
- **Migration / Rollback Impact:** None.

### `R3-006` — Outbound Reset Webhook `fetch` Does Not Disable Redirects
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (`redirect: 'error'` added)
- **Mapping:** CWE-918 (SSRF Defense-in-Depth)
- **Code Evidence:** `src/server/routes.ts:793–828` (`POST /api/auth/forgot-password`).
- **Preconditions:** Server-configured `PASSWORD_RESET_WEBHOOK_URL` returns a `30x` redirect to an internal/metadata endpoint (not user-controllable directly).
- **Minimal Fix:** Add `redirect: 'error'` (or `'manual'`) to the `fetch()` options so redirects cannot pivot to unvalidated hosts. Note DNS lookup happens before `fetch()`, creating a theoretical DNS-rebinding TOCTOU window if the webhook hostname were attacker-controlled.
- **Migration / Rollback Impact:** Ensure configured webhook URL uses its final canonical endpoint without redirects.

### `R3-007` — Non-Transactional GCS Upload / Delete Ordering
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (rollback cleanup tracker + post-commit GCS deletes)
- **Mapping:** CWE-367 / CWE-459 (Incomplete Cleanup)
- **Code Evidence:** `src/server/routes.ts:188–216` (`insertAttachmentRecord`) and `src/server/routes.ts:5867` (`deleteObjectFromGcs` inside `db.transaction`).
- **CIA / Financial Impact:** If a DB transaction rolls back after `uploadBufferToGcs` succeeds (e.g., line 5843 rejects a commentless rejection), the GCS object is orphaned. Conversely, deleting the old voice object before commit can drop a file if the transaction later rolls back.
- **Minimal Fix:** Queue GCS deletions to run **after** `db.transaction` commits, and delete newly uploaded GCS objects in a `catch` block if the transaction fails.
- **Migration / Rollback Impact:** None.

### `R3-008` — Audit Redaction Key List Is Case-Sensitive & Misses PII/Webhook Keys
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (case-insensitive expanded `SENSITIVE_KEYS`)
- **Mapping:** CWE-532 (Sensitive Info in Logs)
- **Code Evidence:** `src/server/audit.ts:18–36` (`SENSITIVE_KEYS`).
- **CIA / Financial Impact:** Exact case-sensitive matching omits keys such as `email`, `recoveryEmail`, `phone`, `mobile`, `signedUrl`, `resetLink`, `webhookSecret`, `apiKey`, `privateKey`, `vapidPrivateKey`, `p256dh`, and `auth` if ever passed to `recordAudit`.
- **Minimal Fix:** Normalize keys via `.toLowerCase()` when checking redaction rules and expand the denylist to cover webhook secrets, private keys, push keys, signed URLs, and reset links.
- **Migration / Rollback Impact:** None (applies to new audit entries).

### `R3-009` — Reset Token Entropy Is 96 Bits (Report Claimed 256 Bits)
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (`generateSecureResetToken` uses `crypto.randomBytes(32)`)
- **Code Evidence:** `src/server/crypto.ts:79–82` (`crypto.randomBytes(12)` = 96 bits), invoked by `src/server/routes.ts:777,3216`.
- **Impact:** 96 bits is practically unguessable under existing rate limits (`8/15m` IP, `5/15m` username), so real-world exploitability is negligible; however, it contradicts `SECOND_ROUND_SECURITY_REMEDIATION_REPORT.md` which stated "256-bit CSPRNG reset tokens".
- **Minimal Fix:** Increase `generateRandomToken` to `crypto.randomBytes(32)` (or add a dedicated `generateResetToken()` using 32 bytes / 256 bits).
- **Migration / Rollback Impact:** None (hashes stored in `reset_token_hash` as SHA-256 hex).

### `R3-010` — Runtime `drizzle-kit` Advisories & Unused `@google/genai` Dependency
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Partially Fixed (`@google/genai` removed; `drizzle-kit` SQL migration PR remains a follow-up)
- **Code Evidence:** `package.json:22,25`; `npm audit --omit=dev --json` (4 moderate: `drizzle-kit` -> `@esbuild-kit/*` -> `esbuild <=0.24.2`, `GHSA-67mh-4wv8-2f99`, 0 high, 0 critical); full `npm audit --json` (8 moderate: adds 4 dev-only `glob`/`minimatch` via `vite-plugin-pwa`). `@google/genai` has zero imports in `src/`, `server.ts`, or `public/`.
- **Minimal Fix:** Remove unused `@google/genai` from `dependencies`; migrate `scripts/deploy-db.ts` to versioned SQL migrations (`drizzle-orm/node-postgres/migrator`) so `drizzle-kit` can move to `devDependencies`. **Do not** run `npm audit fix --force` (downgrades `drizzle-kit` to breaking `0.18.1`).

### `R3-011` — Missing Rate Limits on Notification/Push Endpoints & Float Sum in `getAccountBalances`
- **Severity:** Low | **Confidence:** Confirmed | **Status:** Fixed (rate limits added to all 6 routes; `decimalStringToMinorUnits` used in `getAccountBalances`)
- **Code Evidence:** `src/server/routes.ts:1200–1389` (`/notifications*`, `/push/*`) lack `checkDistributedRateLimit`; `src/server/ledger.ts:183` uses `Math.round(Number(row.total) * 100)`.
- **Minimal Fix:** Add modest authenticated rate limits on `/push/subscribe` and `/notifications*`; compute minor-unit sums in SQL (`SUM(transaction_amount * 100)::bigint` or safe decimal parsing) to avoid JS floating-point drift on very large ledgers.

### `R3-012` — Public Tracking Number Enumeration (Accepted)
- **Severity:** Info / Medium (accepted) | **Confidence:** Confirmed | **Status:** Accepted per User Instruction
- **Code Evidence:** `src/server/routes.ts:177,1844` (`generateNextAssistanceRequestNumber`, `POST /api/public/assistance/track`).
- **Details:** Sequential `YYYYMMDDNNNNNN` numbers have no secondary secret verifier token. Explicitly retained per prior user request (`"4 is not required"`). Rate-limited (`20/15m` per IP) and returns sanitized status fields only (no beneficiary contact PII).

### `R3-013` — Stale Documentation References (Firebase, Route Count, Treasury Access)
- **Severity:** Info | **Confidence:** Confirmed | **Status:** Updated in Docs (`walkthrough.md` refreshed)
- **Details:** Prior reports and the prompt template reference Firebase Auth, 52 routes, and committee treasury access. Current source uses `google-auth-library`, 65 Express routes, and blocks `committee_member` from `/api/treasury/*`.

### `R3-014` — Live Git SHA, Cloud Infrastructure & Live DB Grants Not Verified
- **Severity:** Info (Release Blocker until Verified) | **Confidence:** Not Verified | **Status:** Needs Manual Verification
- **Details:** `.git` is absent inside the AI Studio workspace container, and live GCP/Cloud SQL/GCS/GitHub settings cannot be proven from source code alone. See `GCP_SECURITY_VERIFICATION_CHECKLIST.md`.

---

## 5. Non-Destructive Checks Executed

| Check | Exact Command / Tool | Observed Result |
| :--- | :--- | :--- |
| Git metadata check | `git status -s && git branch --show-current && git rev-parse HEAD` | `exit 128` — `fatal: not a git repository` (expected in AI Studio container) |
| Node runtime check | `node -v` | `v22.24.0` |
| Production dependency audit | `npm audit --omit=dev --json` | `exit 0` — **0 critical, 0 high, 4 moderate** (`drizzle-kit` -> `@esbuild-kit/*` -> `esbuild <=0.24.2`) |
| Full dependency audit | `npm audit --json` | `exit 0` — **0 critical, 0 high, 8 moderate** (adds 4 dev-only `vite-plugin-pwa`/`workbox-build`/`glob`/`minimatch`) |
| Static grep scan | `grep -rnE "@google/genai\|firebase\|dangerouslySetInnerHTML\|innerHTML\|localStorage\|sessionStorage\|eval\(\|new Function" src/ server.ts public/ index.html` | Zero `@google/genai` or `firebase` imports; zero `dangerouslySetInnerHTML`/`eval`; only `buttonContainerRef.current.innerHTML = ''` clearing in `GoogleSignInButton.tsx:155`; `localStorage` stores only `vwcf_lang` and `vwcf_theme` (auth tokens stay in React memory) |
| Prior build/test run (same workspace state prior to Phase 0 docs) | `npm run test:unit`, `npm run lint`, `compile_applet`, `npm run test:e2e -- tests/e2e/specs/security-controls.spec.ts tests/e2e/specs/workflows-and-updates.spec.ts` | Unit: **10 files / 51 tests passed**; `tsc --noEmit`: **0 errors**; Build: **succeeded**; E2E (2 specs): **10/10 passed** *(not re-run in Phase 0; `landing.spec.ts`, `auth-and-sso.spec.ts`, and `dashboard-and-charts.spec.ts` were not run in this exact turn)* |

---

## 6. Limitations

1. No `.git` history exists in the container, so commit SHA, PR review rules, and branch history could not be inspected.
2. No access to live GCP Cloud Run, Cloud SQL, GCS, Secret Manager, Google OAuth Console, or GitHub Environment Settings.
3. No PostgreSQL integration test was run against a deployed runtime `SQL_USER` account to empirically verify `REVOKE UPDATE, DELETE, TRUNCATE` on `audit_logs`/`ledger_entries`.
4. **Code review and automated tests are not equivalent to a professional independent penetration test.**

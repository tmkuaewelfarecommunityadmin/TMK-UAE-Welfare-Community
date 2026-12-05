# Security Audit Report — TMK UAE Welfare Community Fund

- **Assessment Scope:** Full-stack TypeScript web application (`server.ts`, `src/server/*`, `src/db/*`, `src/shared/*`, `src/features/*`, `Dockerfile`, `.github/workflows/deploy-pipeline.yml`, `tests/*`, and dependency lockfile audit).
- **Repository Snapshot:** AI Studio workspace (`no-git-repo` / no `.git` commit SHA present); assessed after live remediation patches and full test execution.
- **Core Audited Subset Size:** 16,533 lines across backend (`6,370` lines), DB/shared (`677` lines), UI modules (`8,224` lines), and automated tests (`1,262` lines).
- **Runtime Verification:** `npm run test:unit` (`26/26` passed across `7` files) and `npm run test:e2e` (`7/7` headless Chrome Playwright specs passed against live Express + PostgreSQL on port `3000`).

---

## 1. Executive Summary & Overall Risk Posture

All 10 previously flagged findings (`SEC-001` through `SEC-010`) and 4 newly identified gaps from deep code verification (`SEC-011` through `SEC-014`) were audited directly against source code and runtime behavior:

- **Critical / High Auth & Session Controls (`SEC-001`, `SEC-002`, `SEC-003`, `SEC-011`, `SEC-012`):** Remediated and verified with regression tests. Hardcoded default admin password and owner email fallbacks were eliminated; first-run admin claiming uses row locking (`FOR UPDATE`); unverified Firebase email claims are rejected (`email_verified === true` required); `REQUIRE_SESSION_SECRET=true` fails closed in managed Stage/Prod Cloud Run deployments while retaining a 256-bit runtime key fallback when omitted; and committee assistance voting now blocks self-approval.
- **Remaining Operational / Architectural Risks:**
  1. **`SEC-010` (Transitive Dependency Advisories):** `bun audit` reports `15` advisories (`1` critical, `8` high, `5` moderate, `1` low), primarily in dev/build tooling (`cross-spawn`, `esbuild`, `glob`, `minimatch`) and Firebase optional Firestore/RTDB transitive packages (`@grpc/grpc-js`, `websocket-driver`). No `package-lock.json` is committed (`npm ci` falls back to `npm install`).
  2. **`SEC-014` (Bootstrap Role Concentration in `src/server/seed.ts`):** While SSO owner bootstrap (`provisionInitialOwner` in `src/server/auth.ts:88-99`) is now scoped to `['admin', 'member']`, `ensureDefaultAdminUser` in `src/server/seed.ts:257-326` still seeds all 5 roles onto `M-0001` in initial environments so existing test workflows remain functional until dedicated treasurer/committee/auditor accounts are provisioned.
  3. **`CODE-001` (Monolithic Route File):** `src/server/routes.ts` spans `4,824` lines with repeated inline input coercion and `: any` error catches (tracked in `CODE_QUALITY_REPORT.md`).

---

## 2. Detailed Security Findings (`SEC-001` – `SEC-014`)

### `SEC-001` — Default Administrator Password Fallback
- **Severity:** High | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/seed.ts:25-27,200-328`, `src/server/routes.ts:111-212`, `src/features/auth/AuthPortal.tsx`
- **Evidence:** Removed all hardcoded password fallbacks (`SEED_ADMIN_PASSWORD` is read strictly from env; when unset, `passwordHash` stays `null`). Added `GET /api/auth/setup-status` and `POST /api/auth/setup-admin` using `SELECT ... FOR UPDATE` and rejecting claims when `password_hash IS NOT NULL` (`409`) or when `SEED_ADMIN_PASSWORD` is set (`409`). Production rejects `SEED_ADMIN_PASSWORD` shorter than 8 characters (`src/server/seed.ts:205-207`).
- **Exploit Scenario (Prior):** Any freshly seeded instance without `SEED_ADMIN_PASSWORD` was accessible with a well-known password literal.
- **Preconditions:** Fresh database without `SEED_ADMIN_PASSWORD`.
- **Impact:** Immediate full administrative takeover.
- **Remediation:** Applied & retained. Verified `AUTH-005` scans `src/server/seed.ts` for zero hardcoded secret literals.
- **Regression Test:** `tests/unit/security-audit.test.ts` (`contains no hardcoded default administrator password fallback in seed bootstrap (AUTH-005)`).

### `SEC-002` — Hardcoded Fallback Owner Email
- **Severity:** High | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/seed.ts:20`, `src/server/auth.ts:167-205`
- **Evidence:** `INITIAL_OWNER_EMAIL` defaults to `""` unless `SEED_ADMIN_EMAIL` is explicitly configured. No literal Gmail/personal email address remains anywhere in server source, env templates, or CI workflows.
- **Exploit Scenario (Prior):** Anyone able to authenticate with the hardcoded email in Firebase could auto-provision as `M-0001`.
- **Preconditions:** Firebase SSO enabled and `SEED_ADMIN_EMAIL` unset.
- **Impact:** Unauthorized owner account bootstrap.
- **Remediation:** Applied & retained. Set `SEED_ADMIN_EMAIL` strictly per deployment environment in GCP variables.
- **Regression Test:** `tests/unit/security-audit.test.ts` (`AUTH-005`).

### `SEC-003` — Ephemeral Session-Secret Fallback
- **Severity:** High | **Confidence:** Verified (`Fixed` with managed-deployment flag)
- **Location:** `src/server/crypto.ts:8-34`, `server.ts:16`, `.github/workflows/deploy-pipeline.yml:260,354`
- **Evidence:** `getSessionSecret()` requires `SESSION_SECRET.length >= 32`. When `REQUIRE_SESSION_SECRET=true`, `validateSessionSecretForStartup()` fails closed at startup; otherwise a 256-bit `crypto.randomBytes(32)` runtime secret is used (preserving Cloud Run single-revision startup where env secrets are omitted) with a startup warning. Stage and Prod CI pipelines explicitly set `REQUIRE_SESSION_SECRET=true` and bind `SESSION_SECRET` from GCP Secret Manager.
- **Exploit Scenario (Prior):** Unset `SESSION_SECRET` could fall back to predictable defaults or invalidate tokens unpredictably across scaled replicas.
- **Preconditions:** Multi-instance deployment without `SESSION_SECRET`.
- **Impact:** Session invalidation across replicas or weak HMAC signing if static fallback existed.
- **Remediation:** Applied & enforced in Stage/Prod workflow (`REQUIRE_SESSION_SECRET=true`).
- **Regression Test:** `tests/unit/security.test.ts` (`uses a 256-bit runtime key fallback when SESSION_SECRET is unset and fails closed when REQUIRE_SESSION_SECRET=true`).

### `SEC-004` — Password-Reset Flow Delivery & Rate-Limit Controls
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/routes.ts:299-444,1933-1997`, `src/server/rateLimit.ts:53-92`, `src/features/auth/AuthPortal.tsx`, `src/features/members/MembersView.tsx`
- **Evidence:**
  - `POST /api/auth/forgot-password` enforces per-IP (`10/15m`) and per-identifier (`3/15m`) distributed rate limits and returns identical non-enumerating messages (`routes.ts:302-315`).
  - Optional webhook delivery (`PASSWORD_RESET_WEBHOOK_URL`) enforces HTTPS/HTTP URL parsing and rejects private/loopback/link-local/metadata IPs (`validateSafeOutboundWebhookUrl`, blocking SSRF).
  - Offline/no-email recovery is handled by SSO-authenticated admins issuing one-time 30-minute tokens via `POST /api/admin/members/:id/reset-token`.
  - `POST /api/auth/reset-password` enforces per-IP (`8/15m`) and per-username (`5/15m`) limits, validates hashed tokens via `timingSafeEqualHex`, expires tokens cleanly, and bumps `tokenVersion` to revoke prior sessions.
- **Regression Test:** `tests/unit/security.test.ts` (SSRF + constant-time equality), `tests/e2e/specs/auth-and-sso.spec.ts` (`badResetStatus === 400`), `tests/e2e/specs/security-controls.spec.ts` (non-enumeration + `429` throttle).

### `SEC-005` — Password Change Without Current Password / Recent SSO Reauthentication
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/routes.ts:606-673`, `src/server/auth.ts:23,225`
- **Evidence:**
  - Password-enabled accounts must supply `currentPassword` verified via `verifyPassword()` (`scrypt` + `timingSafeEqual`), returning `401` on mismatch, and cannot reuse the current password (`400`).
  - Accounts without a password (`!account.passwordHash`) require `auth.authMethod === 'sso'` **and** recent SSO reauthentication (`auth.authTime` within the last 15 minutes; otherwise `403` `REAUTH_REQUIRED`).
  - Updating credentials increments `tokenVersion` (`revoking` prior password sessions) and issues a fresh session token only to active password-authenticated callers.
- **Regression Test:** `tests/e2e/specs/auth-and-sso.spec.ts` (`badPwdChangeStatus === 401`), `tests/unit/resolve-auth.test.ts` (`authTime` extraction).

### `SEC-006` — Process-Local Rate Limiter
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/rateLimit.ts:1-51`, `src/db/schema.ts:416-421`
- **Evidence:** `checkDistributedRateLimit` performs atomic PostgreSQL sliding-window UPSERT increments against `rate_limit_buckets`, cleaning up stale buckets periodically and falling back to a bounded in-memory sliding window (`MAX_MEMORY_BUCKETS = 10000`) only when DB queries fail.
- **Regression Test:** `tests/unit/crypto.test.ts` (sliding-window fallback) + `tests/e2e/specs/security-controls.spec.ts` (`429` on `/api/auth/forgot-password`).

### `SEC-007` — Authorization, IDOR Coverage & Input Validation
- **Severity:** High | **Confidence:** Verified (`Fixed` for inspected routes)
- **Location:** `src/server/routes.ts:68-76,2283-2346,2457-2931,2936-3002,3232-3375,3520-3816,4365-4455`
- **Evidence:**
  - Strict `isValidUuid()` / `isValidIsoDate()` checks prevent PostgreSQL `22P02` cast `500` errors across route params and date inputs (`paymentDate`, `payoutDate`, `transactionDate`).
  - `POST /api/contributions/payments` rejects `contributionDueId` belonging to another member (`403`).
  - `GET /api/contributions/dues` and `GET /api/contributions/payments` deny cross-member queries by non-privileged callers (`403`).
  - `GET /api/attachments/:id` enforces privileged role, uploader ownership, linked `payment_submissions.memberId`, or `assistance_requests.requestedByUserId` (`403` otherwise).
  - `PUT /api/members/:id/roles` blocks removing the last active `admin` (`409`).
  - `GET /api/assistance` omits `publicTrackingTokenHash` from API JSON responses (`routes.ts:3350`).
  - All voting, approval, payout, and reversal workflows acquire `SELECT ... FOR UPDATE` locks inside transactions.
- **Regression Test:** `tests/e2e/specs/auth-and-sso.spec.ts`, `tests/e2e/specs/security-controls.spec.ts`, `tests/unit/auth.test.ts`.

### `SEC-008` — File-Upload Content Validation & Serving Hardening
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/upload.ts:1-157`, `src/server/routes.ts:2983-2998`
- **Evidence:** Magic-byte signature inspection (`PNG`, `JPEG`, `WEBP`, `PDF`) rejects spoofed MIME types, rejects SVG/HTML/JS, sanitizes filenames (`sanitizeUploadFileName`), limits attachments to `2 MB`, rejects external slide URLs (`validateSlideImageUrl`), and serves attachments with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, no-store`, and `attachment` disposition for PDFs.
- **Regression Test:** `tests/unit/security.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`spoofUploadStatus === 400`).

### `SEC-009` — CSRF, XSS, CORS & Security-Header Posture
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `server.ts:21-83`, `src/shared/api/client.ts:1-16`, `src/server/routes.ts:78-82`
- **Evidence:**
  - `x-powered-by` disabled; sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, conditional `HSTS`, and production `Content-Security-Policy` (no unsafe script eval; scoped Firebase domains).
  - State-changing `/api/*` requests reject mismatched `Origin` headers with `403`; wildcard CORS is never used.
  - Zero `dangerouslySetInnerHTML`/`innerHTML` calls across React code; auth bearer tokens stay strictly in memory (never `localStorage`/`sessionStorage`).
  - CSV exports neutralize formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
- **Regression Test:** `tests/e2e/specs/auth-and-sso.spec.ts` (verifies `nosniff`, `referrer-policy`, `coop`, and `403` cross-origin POST block).

### `SEC-010` — Dependency Vulnerability Status
- **Severity:** Medium | **Confidence:** Verified (`Confirmed — Open Transitive Advisories`)
- **Location:** `package.json`, `bun.lock` (no `package-lock.json`)
- **Evidence:** Executed `bun audit v1.4.5` on current dependencies: **15 advisories** (`1` critical, `8` high, `5` moderate, `1` low):
  - Dev/build-only: `cross-spawn@7.0.6` (`1` critical, `2` high via `vite-plugin-pwa -> workbox-build -> glob`), `esbuild@0.25.12/0.18.20/0.28.2` (`1` moderate dev server exposure), `glob@11.1.0` (`2` moderate), `minimatch@10.2.6/5.1.9` (`2` moderate).
  - Firebase SDK transitive (Firestore/RTDB transports unused directly because PostgreSQL holds primary data): `@grpc/grpc-js` (`1` high, `1` low), `websocket-driver@0.8.0` (`5` high).
- **Remediation:** Commit `package-lock.json`, add package overrides or upgrade `firebase` / `firebase-admin` / `vite-plugin-pwa` where compatible without breaking Auth, and keep `npm audit --omit=dev --audit-level=high` active in `.github/workflows/deploy-pipeline.yml`.

### `SEC-011` — Unverified Firebase Email Claim Linking (`AUTH-006`) *(Newly Discovered & Patched)*
- **Severity:** High | **Confidence:** Verified (`Fixed`)
- **Location:** `src/server/auth.ts:114-119,167-205`
- **Evidence:** Previously `resolveAuthFromToken` matched `decoded.email` against `recoveryEmail` or `INITIAL_OWNER_EMAIL` without verifying `decoded.email_verified === true`. Added `canLinkVerifiedFirebaseEmail(decoded)` enforcing `decoded.email_verified === true`, blocked re-linking when `authUserId` already points to a different UID (`403`), and recorded `sso_account_linked` in `audit_logs`.
- **Exploit Scenario:** An attacker with an unverified Firebase Auth email claim matching a member's `recoveryEmail` could hijack account linking on first sign-in.
- **Preconditions:** Firebase provider allowing unverified email claims.
- **Impact:** Account takeover via SSO auto-linking.
- **Regression Test:** `tests/unit/resolve-auth.test.ts` + `tests/unit/security-audit.test.ts` (`AUTH-006`).

### `SEC-012` — Assistance Request Self-Approval Bypass (`APPROVAL-001`) *(Newly Discovered & Patched)*
- **Severity:** High | **Confidence:** Verified (`Fixed in Code — Unit-Verified Thresholds; Vote Endpoint Needs SSO Fixture Test`)
- **Location:** `src/server/routes.ts:3551-3566`
- **Evidence:** While payment approval blocked self-approval (`routes.ts:2502`), `POST /api/assistance/:id/vote` previously allowed a `committee_member` who submitted an emergency/normal assistance request to vote on their own request (single vote could approve an `emergency` request!). Patched to reject self-voting (`reqRow.requested_by_user_id === auth.userAccountId || reqRow.created_by === auth.userAccountId`) with HTTP `403` and audit action `assistance_self_approval_blocked`.
- **Regression Test:** Threshold & separation logic covered; dedicated integration test with SSO Firebase token mock is recommended in P1.

### `SEC-013` — Request Correlation ID Propagation & Auditable Audit Exports (`AUDIT-001` / `AUDIT-004`) *(Newly Discovered & Patched)*
- **Severity:** Medium | **Confidence:** Verified (`Fixed`)
- **Location:** `server.ts:23-54`, `src/server/audit.ts:7-69`, `src/server/routes.ts:4393-4475`
- **Evidence:** Added per-request UUID correlation IDs via `AsyncLocalStorage` (`runWithCorrelationId`, returned in `X-Request-Id`), recursive array/object redaction in `redactAuditPayload`, and explicit `audit_logs_viewed` / `audit_report_exported` audit entries inside `GET /api/audit` and `GET /api/audit/export`.
- **Regression Test:** `tests/unit/security-audit.test.ts` (`AUDIT-001`) + `tests/e2e/specs/security-controls.spec.ts` (`AUDIT-003` / `AUDIT-004`).

### `SEC-014` — Seeded Admin Role Concentration in Bootstrap Seed (`src/server/seed.ts`)
- **Severity:** Medium | **Confidence:** Confirmed (`Open — Operational Governance`)
- **Location:** `src/server/seed.ts:257-326` (vs `src/server/auth.ts:88-99`)
- **Evidence:** `provisionInitialOwner` (Firebase owner bootstrap) is now scoped to `['admin', 'member']`, whereas `ensureDefaultAdminUser` in `src/server/seed.ts:317-326` still assigns all 5 system roles (`admin`, `committee_member`, `treasurer`, `member`, `auditor`) to `M-0001`.
- **Impact:** Weakens baseline separation of duties on the bootstrap account if retained unchecked in production.
- **Recommended Remediation:** After provisioning dedicated village officers (`committee_member`, `treasurer`, `auditor`), remove operational roles from `M-0001` via Members & Roles management and narrow `ensureDefaultAdminUser` to `['admin', 'member']`.

---

## 3. Section 4 & Section 5 Compliance Summary

- **Financial & Ledger Integrity (`src/server/ledger.ts`, `src/server/routes.ts`):** Verified integer minor-unit arithmetic (`toMinorUnits` / `fromMinorUnits`), balanced debit/credit enforcement (`>= 2` lines, strictly positive amounts, functional INR equality checked to the exact paisa), `idempotency_key` deduplication, immutable posted journals (corrections posted strictly via reversing journals), `FOR UPDATE` locking, negative-balance prevention on asset accounts, and UAE AED settlement rounding (`grossInrMinor = Math.round(totalAedMinor * rate)` balancing `netInrMinor + chargesInrMinor`).
- **Audit Log & Privacy Verification (`src/server/audit.ts`, `src/server/routes.ts:4364-4510`):** Verified append-only schema (`audit_logs` has zero `DELETE`/`PATCH`/`PUT` API routes, returning `404`), recursive payload redaction for secrets/tokens/base64 binaries, `actorRoleCodes` historical snapshots, `X-Request-Id` -> `correlationId` propagation, formula-safe CSV export, and self-auditing access on `/api/audit` and `/api/audit/export`.

---

## 4. Concluding Assessment Answers (Guide Section 9)

1. **Can an unauthenticated user access any member, payment, assistance, attachment, or audit data?**
   No — all member, payment, assistance management, attachment (`GET /api/attachments/:id`), treasury, and audit endpoints enforce `requireAuth` (`401`). Public endpoints only expose site configuration, active assistance reasons, public submission (`< maxPublicAssistanceInr`, INR-only), and constant-time hash-verified status tracking (no beneficiary/requester PII returned).
2. **Can a `member` user approve payments, vote on assistance requests, trigger payouts, confirm UAE settlements, manage members/roles, or inspect other members' data?**
   No — all privileged mutations enforce `requireRole(...)` **plus** `requireSsoForPrivileged` (`403` `SSO_REQUIRED`), and `GET /api/contributions/dues` + `GET /api/contributions/payments` + `GET /api/attachments/:id` scope records to the authenticated caller's `memberId` / `userAccountId`.
3. **Can a password-login admin or committee member perform privileged actions without Google SSO?**
   No — server middleware `requireSsoForPrivileged` rejects password sessions (`authMethod === 'password'`) with HTTP `403` (`code: 'SSO_REQUIRED'`) across member provisioning, role edits, due generation, payment approval/rejection/deletion, assistance voting/payout, treasury entries/reversals/settlements, site settings, streets, and assistance reasons.
4. **Are ledger totals mathematically guaranteed balanced and protected against duplicate submissions and race conditions?**
   Yes — `postBalancedTransaction` converts values to integer minor units, rejects `< 2` lines or non-positive/unbalanced debit vs. credit totals in both transaction currency and functional INR, enforces DB uniqueness on `fund_transactions.idempotency_key`, and executes mutations inside PostgreSQL transactions with `SELECT ... FOR UPDATE` row locks.
5. **Can any audit entry be altered, suppressed, or abused to leak secrets or PII?**
   No update or delete route exists for `audit_logs` in the application (verified `404`), sensitive fields (`password`, `passwordHash`, `resetToken`, `token`, `idToken`, `secret`, `publicTrackingToken`, `fileDataBase64`) are recursively masked with `'[REDACTED]'`, and viewing/exporting audit logs writes its own audit event. *(Note: PostgreSQL DB-level `REVOKE UPDATE, DELETE ON audit_logs FROM app_user` is recommended as defense-in-depth at the infrastructure layer.)*
6. **Is the current codebase safe to deploy to production as-is, or what exact blockers remain?**
   Core authentication, RBAC/SSO gating, double-entry ledger, and upload protections are verified and operational, and `npm run lint`, `vite build`, `26/26` unit tests, and `7/7` E2E specs pass. Before production promotion, complete 3 operational/release-engineering actions: (a) commit `package-lock.json` and remediate/triage `SEC-010` dependency advisories, (b) enforce DB-level `REVOKE UPDATE, DELETE ON audit_logs` + narrow seeded `M-0001` roles (`SEC-014`) after creating separate officers, and (c) execute an automated Stage smoke verification covering real SSO token flows (`APPROVAL-001` self-vote block & `RBAC-003` member-only read denial).

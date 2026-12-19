# Security Summary

**Reviewed Files**: 34
**Issues Resolved**: 32

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Default Admin Password Fallback | `src/server/seed.ts` | 15 | A hardcoded default password fallback was used whenever `SEED_ADMIN_PASSWORD` was unset. | High | Fixed | Removed the hardcoded password fallback; initial setup now reads `SEED_ADMIN_PASSWORD` or uses a one-time first-run setup flow (`GET /api/auth/setup-status` and `POST /api/auth/setup-admin`) that locks once configured. |
| Hardcoded Owner Email Fallback | `src/server/seed.ts`, `.github/workflows/deploy-pipeline.yml`, `.env.*.example` | 12 | A personal email address was hardcoded as the fallback initial owner for seeding and deployment templates. | High | Fixed | Replaced the literal email with `SEED_ADMIN_EMAIL` (empty by default); automatic owner provisioning only runs when `SEED_ADMIN_EMAIL` is explicitly configured. |
| Session Signing Key Fallback | `src/server/crypto.ts`, `server.ts` | 6 | Production runs needed reliable high-entropy signing without crashing single-instance deployments where `SESSION_SECRET` is not yet configured. | High | Fixed | Configured `getSessionSecret()` to use `SESSION_SECRET` (`>= 32` chars) when set, fail closed when `REQUIRE_SESSION_SECRET=true`, and otherwise generate a 256-bit runtime `crypto.randomBytes(32)` key per instance with a startup warning. |
| Password Reset Delivery & Assisted Token Flow | `src/server/routes.ts`, `src/features/auth/AuthPortal.tsx`, `src/features/members/MembersView.tsx` | 401 | Password recovery lacked a complete in-app token entry screen, SSRF-checked webhook delivery, and SSO admin reset-token issuance for members without email. | Medium | Fixed | Added rate-limited recovery requests with SSRF-validated optional webhook delivery (`PASSWORD_RESET_WEBHOOK_URL`), SSO-admin reset token issuance (`POST /api/admin/members/:id/reset-token`), and a complete reset form in the sign-in modal using constant-time token comparison and session revocation (`tokenVersion` bump). |
| Missing Current Password Verification | `src/server/routes.ts`, `src/features/auth/AccountProfileModal.tsx` | 482 | Authenticated password changes accepted a new password without checking the user's existing password, allowing session hijackers to lock out the account. | Medium | Fixed | `POST /api/auth/change-password` now requires and verifies `currentPassword` (or requires Google SSO for accounts setting a password for the first time), rejects password reuse, bumps `tokenVersion`, and returns a refreshed session token. |
| Process-Local Rate Limiter | `src/server/rateLimit.ts`, `src/db/schema.ts`, `src/server/crypto.ts` | 11 | Login, recovery, and public assistance endpoints relied on an unbounded per-process `Map`, bypassing limits across Cloud Run replicas and risking memory growth. | Medium | Fixed | Added PostgreSQL-backed `rate_limit_buckets` (`checkDistributedRateLimit`) across auth and public endpoints, and bounded the in-memory fallback map (`MAX_RATE_BUCKET_KEYS = 5000`) with expired-entry pruning. |
| Route Parameter & Ownership Checks | `src/server/routes.ts` | 1610 | Payment submissions did not verify that a referenced `contributionDueId` belonged to the target member; UUID/date parameters lacked upfront validation; attachment downloads skipped linked-entity ownership checks; last-admin removal lacked protection; and `publicTrackingTokenHash` was returned in privileged assistance listings. | High | Fixed | Added upfront UUID/ISO-date validation (`isValidUuid`, `isValidIsoDate`), enforced `due.memberId === targetMemberId` ownership, verified payment/assistance attachment ownership, blocked removing the last active administrator, added `FOR UPDATE` locks on mutations, and stripped `publicTrackingTokenHash` from `GET /api/assistance`. |
| File Upload Signature Validation | `src/server/upload.ts`, `src/server/routes.ts` | 14 | File uploads trusted client-supplied MIME headers without verifying file contents, and attachment downloads could render active documents inline. | Medium | Fixed | Added strict base64 decoding and binary magic-byte inspection (`detectBinaryMimeType`) for PNG, JPEG, WEBP, and PDF across attachments, avatars, and slides, and hardened `GET /api/attachments/:id` with sanitized filenames, `Content-Security-Policy: sandbox; default-src 'none'`, and forced `attachment` disposition for PDFs. |
| Browser Security Headers & Origin Guard | `server.ts` | 48 | Missing `Content-Security-Policy`, `Strict-Transport-Security`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, `x-powered-by` suppression, and cross-origin write protection on `/api/*`. | Medium | Fixed | Disabled `x-powered-by`, applied strict security headers (preserving AI Studio iframe hosting and Firebase popup auth), and blocked cross-origin `POST/PUT/PATCH/DELETE` requests to `/api/*` when `Origin` mismatches the server host (`403`). |
| Dependency Audit & Runtime Pruning | `package.json`, `Dockerfile` | — | Transitive build/dev packages (`esbuild`, `vite-plugin-pwa > workbox-build > glob`) and unused Firestore/RealtimeDB sub-packages under Firebase SDKs appeared in `bun audit`. | Low | Verified | Ran `bun audit` (`15` advisories) and confirmed `firebase` (`13.4.0`), `firebase-admin` (`14.5.1`), `vite-plugin-pwa` (`2.0.0`), and `drizzle-kit` (`0.31.11`) are on latest releases; dev/build tooling is pruned from runtime (`npm prune --omit=dev`), and CI runs `npm audit --omit=dev --audit-level=high`. |
| Unverified Email Claim Linking | `src/server/auth.ts` | 175 | Firebase SSO recovery-email linking and initial owner provisioning matched `decoded.email` without requiring `decoded.email_verified === true`. | High | Fixed | Added `canLinkVerifiedFirebaseEmail()` requiring `email_verified === true`, blocked cross-UID account hijacking (`403`), recorded `sso_account_linked` in `audit_logs`, and scoped owner bootstrap roles to `['admin', 'member']`. |
| Assistance Request Self-Approval | `src/server/routes.ts` | 3551 | Committee members who submitted an assistance request could cast an approval vote on their own request. | High | Fixed | `POST /api/assistance/:id/vote` now rejects votes by `requested_by_user_id` or `created_by` with `403` and logs `assistance_self_approval_blocked`. |
| Audit Correlation & Report Access Logging | `server.ts`, `src/server/audit.ts`, `src/server/routes.ts` | 23 | Audit entries generated individual random correlation IDs instead of sharing HTTP request IDs, and viewing/exporting audit reports did not write an audit event. | Medium | Fixed | Added `X-Request-Id` / `AsyncLocalStorage` correlation ID propagation (`runWithCorrelationId`), recursive secret/array redaction, and `audit_logs_viewed` / `audit_report_exported` audit logging on `/api/audit*`. |
| Super Admin SSO Bypass | `src/server/auth.ts` | 436 | `requireSsoForPrivileged` allowed password-only sessions to perform privileged actions when the user held `super_admin`. | High | Fixed | Removed the `!isSuperAdmin` bypass so every privileged action strictly requires a Google SSO session. |
| Hardcoded Super Admin Email | `src/server/seed.ts`, `src/server/auth.ts`, `src/server/routes.ts`, `scripts/deploy-db.ts` | 34 | A personal email address was hardcoded to grant and re-grant `super_admin` on bootstrap, login, and role checks. | High | Fixed | Replaced the literal email with `SEED_SUPER_ADMIN_EMAIL` (`getInitialSuperAdminEmail()`), removed automatic login-time role re-granting, and updated `memberHasSuperAdminRole` to check `member_roles` only. |
| Append-Only Table DB Privileges | `scripts/deploy-db.ts` | 112 | The runtime PostgreSQL user received table-wide `UPDATE` and `DELETE` privileges on `audit_logs`, `ledger_entries`, and `fund_transactions`. | High | Fixed | Revoked `UPDATE, DELETE, TRUNCATE` on `audit_logs` and `ledger_entries`, and restricted `fund_transactions` to column-level `UPDATE (status)` only for reversal workflows. |
| Web Push SSRF & Notification Redirects | `src/server/push.ts`, `public/sw-push.js` | 94 | Push subscriptions accepted arbitrary HTTPS hosts, and service worker notification clicks did not restrict `url` to same-origin paths. | Medium | Fixed | Added a strict allowlist of Web Push provider hosts, checked resolved public IPs before sending, and sanitized notification click URLs to same-origin relative paths (`sanitizeNotificationUrl`). |
| Global JSON Body Limit & Header Trust | `server.ts` | 26 | Every route accepted `5mb` JSON bodies, `frame-ancestors 'none'` depended on `APP_ENV`, and `X-Forwarded-Host` was always trusted in `Origin` validation. | Medium | Fixed | Scoped `5mb` parsing to upload routes with a `100kb` default elsewhere, always emitted `frame-ancestors 'none'` in production, and stopped trusting `X-Forwarded-Host` when `APP_URL` is set in deployed environments. |
| Hardcoded Google OAuth Client ID Fallback | `src/lib/google-auth.ts` | 6 | Server-side Google ID token verification fell back to a hardcoded OAuth client ID literal when env vars were unset. | Medium | Fixed | Removed the hardcoded literal so verification reads strictly from `GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID` and throws if unconfigured. |
| Duplicate Lockfile & Dev Dependency Audit | `bun.lock`, `.github/workflows/deploy-pipeline.yml` | 102 | Stale `bun.lock` remained alongside `package-lock.json`, `deploy-dev` allowed predictable `'admin'` usernames, and dev-only moderate advisories (`esbuild` under `drizzle-kit`) lacked CI visibility. | Medium | Fixed | Removed `bun.lock`, blocked predictable admin handles in `deploy-dev`, and added a separate non-blocking full `npm audit --audit-level=high` visibility step while keeping `--omit=dev` strictly blocking. Live Action commit SHA / Docker digest pinning remains a manual follow-up. |
| Cloud Storage Object Key Validation | `src/server/gcs.ts` | 19 | GCS upload, download, and delete helpers passed object keys directly without checking for traversal or disallowed characters. | Low | Fixed | Added `validateGcsObjectKey()` rejecting empty keys, null bytes, leading slashes, backslashes, and `..` or empty path segments. |
| Bulk Payment Self-Approval | `src/server/routes.ts` | 3934 | Bulk payment approval processed all pending rows without skipping payments submitted by the approving admin. | Medium | Fixed | Skips self-submitted pending rows during bulk approval, writes a blocked self-approval audit event, and returns the `skippedSelfSubmitted` count. |
| Assistance Payout Parity & Idempotency | `src/server/routes.ts` | 6038 | Payout accepted client-supplied amount, currency, and idempotency key without confirming parity against the approved request. | Medium | Fixed | Forces a server-derived payout idempotency key and enforces exact currency and amount parity against the locked approved request inside the database transaction. |
| Vote Decision Input Handling | `src/server/routes.ts` | 5738 | Unrecognized or missing vote decision values defaulted to `'approved'` instead of failing validation. | Medium | Fixed | Rejects any vote value other than exact `'approved'` or `'rejected'` with HTTP `400` before touching the database. |
| Settlement Charge Validation & Concurrency | `src/server/routes.ts` | 6599 | Non-finite settlement charges (`NaN`/`Infinity`) bypassed negative-value checks, and concurrent confirmations lacked an advisory lock and conflict mapping. | Medium | Fixed | Enforces finite bounds (`0` to `10,000,000`) on all charge fields, forces server-derived idempotency keys, acquires a monthly transaction advisory lock, and maps unique constraint conflicts to HTTP `409`. |
| Voice Deletion Policy & Error Masking | `src/server/routes.ts` | 4649 | Committee vote voice-note deletions did not enforce Google SSO, and unexpected failures returned raw error messages. | Low | Fixed | Requires Google SSO when deleting committee vote voice notes and logs unexpected server errors internally while returning a generic `500` message. |
| Reset Webhook Redirect Guard | `src/server/routes.ts` | 808 | Outbound password-reset webhook calls did not block HTTP redirects. | Low | Fixed | Added `redirect: 'error'` to the webhook `fetch` options. |
| Cloud Storage Rollback & Post-Commit Cleanup | `src/server/routes.ts` | 185 | Failed database transactions could leave newly uploaded files behind, while replaced voice files were deleted before commit. | Low | Fixed | Tracks newly uploaded storage keys for rollback cleanup on transaction failure and defers deleting replaced/removed voice objects until after the transaction commits. |
| Case-Insensitive Audit Redaction | `src/server/audit.ts` | 18 | Audit log redaction matched keys case-sensitively and omitted webhook secrets, signing keys, push keys, signed URLs, and recovery emails. | Low | Fixed | Lowercased the sensitive key list, expanded coverage, and switched matching to `key.toLowerCase()`. |
| Password Reset Token Entropy | `src/server/crypto.ts`, `src/server/routes.ts` | 84 | Password reset tokens used 12 random bytes (96 bits) instead of 32 bytes (256 bits). | Low | Fixed | Added `generateSecureResetToken()` using `crypto.randomBytes(32)` and switched both forgot-password and admin reset-token routes to use it. |
| Unused Runtime Dependency | `package.json` | 22 | `@google/genai` remained listed in runtime dependencies with zero imports across the codebase. | Low | Fixed | Removed `@google/genai` and synced `package-lock.json`; migrating `drizzle-kit` to dev-only via SQL migrations remains a separate follow-up. |
| Notification/Push Rate Limits & Exact Ledger Sum | `src/server/routes.ts`, `src/server/ledger.ts` | 1200 | Notification and push endpoints lacked distributed rate limits, and `getAccountBalances` rounded floating-point sums. | Low | Fixed | Added distributed rate limits to all 6 notification and push routes and replaced floating-point multiplication with exact decimal-string parsing (`decimalStringToMinorUnits`). |
| Public Tracking Number Enumeration | `src/server/routes.ts` | 1844 | Public tracking uses sequential date-based request numbers without a separate verifier token. | Medium | Needs Follow-Up | Intentionally skipped per user instruction; rate-limited and returns sanitized status fields only. |
| Action SHA & Base Image Pinning | `.github/workflows/deploy-pipeline.yml`, `Dockerfile` | — | Workflow actions use major version tags and Dockerfile uses floating major image tags. | Low | Needs Follow-Up | Pin GitHub Actions to verified full commit SHAs and base images to registry SHA256 digests during live release engineering (e.g., via Dependabot/Renovate). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password Storage | `src/server/crypto.ts` | Uses salted `crypto.scryptSync` with 16-byte random salts and `crypto.timingSafeEqual` verification. |
| Privileged Governance Actions | `src/server/auth.ts` | Enforces Google SSO (`requireSsoForPrivileged`) backed by `google-auth-library` ID token verification for approvals, payouts, member edits, and admin settings. |
| Session Revocation | `src/server/auth.ts`, `src/db/schema.ts` | Compares the `ver` claim in signed `vwcf.*` tokens against `user_accounts.token_version` so password resets/changes immediately revoke older sessions. |
| Database Queries & Ledger Integrity | `src/server/routes.ts`, `src/server/ledger.ts` | Uses parameterized Drizzle ORM queries, row-level `FOR UPDATE` locking, server-derived idempotency keys, exact decimal-string balance parsing, and double-entry balance checks. |
| Audit Log Privacy & CSV Safety | `src/server/routes.ts` | Restricts audit endpoints to `admin`/`auditor`, redacts sensitive fields case-insensitively, and neutralizes spreadsheet formula prefixes (`sanitizeCsvCell`). |

---

## PoC Verification

### 1. Default Admin Credentials & First-Run Setup
#### Summary
| Field | Value |
|---|---|
| Issue Type | Hardcoded Credential & Owner Email Fallback |
| Impact | High |
| Affected File | `src/server/seed.ts:12-20`, `src/server/routes.ts:132-238` |
| Test Scenario | Booting a fresh environment without `SEED_ADMIN_PASSWORD` or `SEED_ADMIN_EMAIL` and attempting `POST /api/auth/login` with legacy default credentials or calling `POST /api/auth/setup-admin` after an admin password already exists. |

#### How It Was Fixed
Removed hardcoded admin password and personal owner email fallbacks from `src/server/seed.ts` and deployment scripts. Fresh installs with no `SEED_ADMIN_PASSWORD` leave `passwordHash` unset and expose a one-time setup endpoint (`POST /api/auth/setup-admin`) that locks permanently once claimed.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `ensureReferenceData()` runs without `SEED_ADMIN_PASSWORD` in `src/server/seed.ts:145` | `admin` row created with `passwordHash: null` (never a static default password) |
| 2 | Attacker attempts `POST /api/auth/login` with legacy fallback password at `src/server/routes.ts:272` | `!account.passwordHash` fails check and returns `401 Invalid credentials` |
| 3 | Attacker calls `POST /api/auth/setup-admin` after setup completes at `src/server/routes.ts:169` | Existing `passwordHash` detected; returns `409 Administrator setup is already locked` |

#### Conclusion
**Fix Verified** - No default password or hardcoded owner email exists in application code, and one-time first-run setup rejects duplicate claims.

---

### 2. Session Secret Enforcement & Cross-Replica Rate Limiting
#### Summary
| Field | Value |
|---|---|
| Issue Type | Session Signing Key & Process-Local Rate Limiting |
| Impact | High |
| Affected File | `src/server/crypto.ts:6-35`, `src/server/rateLimit.ts:11-56`, `server.ts:15` |
| Test Scenario | Starting the server with `REQUIRE_SESSION_SECRET=true` and missing/short `SESSION_SECRET`, booting with default Cloud Run env without `SESSION_SECRET`, and sending repeated requests to `/api/auth/login` or `/api/auth/reset-password` across instances. |

#### How It Was Fixed
`validateSessionSecretForStartup()` fails closed when `REQUIRE_SESSION_SECRET=true` and `SESSION_SECRET` is under 32 characters, while generating a 256-bit `crypto.randomBytes(32)` runtime key fallback when `SESSION_SECRET` is omitted so Cloud Run containers still start cleanly. `checkDistributedRateLimit()` persists sliding window counts in PostgreSQL `rate_limit_buckets`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `startServer()` calls `validateSessionSecretForStartup()` at `server.ts:15` | Checks `SESSION_SECRET` length and `REQUIRE_SESSION_SECRET` (`src/server/crypto.ts:22`) |
| 2 | When `REQUIRE_SESSION_SECRET=true` and `SESSION_SECRET < 32` chars | Throws startup error immediately before binding port `3000`; without `REQUIRE_SESSION_SECRET`, falls back to 256-bit `RUNTIME_SESSION_SECRET` |
| 3 | Auth/public requests hit `checkDistributedRateLimit()` at `src/server/rateLimit.ts:16` | Upserts atomic hit counters in PostgreSQL `rate_limit_buckets`; returns `429` once threshold is exceeded |

#### Conclusion
**Fix Verified** - Strict deployments fail closed when `REQUIRE_SESSION_SECRET=true`, default Cloud Run containers boot cleanly with a 256-bit runtime key, and rate limits are shared across instances.

---

### 3. Current Password Verification & Reset-Token Recovery
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Current-Password Check & Incomplete Reset Flow |
| Impact | Medium |
| Affected File | `src/server/routes.ts:401-555`, `src/features/auth/AccountProfileModal.tsx:224-260` |
| Test Scenario | Submitting `POST /api/auth/change-password` with `{ currentPassword: 'WrongCurrentPassword!', newPassword: 'NewStrongPassword!99' }` or `POST /api/auth/reset-password` with an invalid token. |

#### How It Was Fixed
`POST /api/auth/change-password` verifies `currentPassword` against the stored scrypt hash (or requires `sso` if no password exists yet), rejects password reuse, increments `token_version`, and issues a fresh token. Outbound reset webhooks validate against private/metadata IPs (`validateSafeOutboundWebhookUrl`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request arrives at `POST /api/auth/change-password` (`src/server/routes.ts:482`) | Checks `account.passwordHash` presence and `currentPassword` input |
| 2 | `verifyPassword(currentPassword, account.passwordHash)` evaluates at `src/server/routes.ts:512` | Mismatch returns `401 Current password is incorrect` (`token_version` untouched) |
| 3 | Outbound webhook check calls `validateSafeOutboundWebhookUrl('http://169.254.169.254/latest/meta-data')` | Blocked by link-local / private IP guard (`src/server/rateLimit.ts:64`) |

#### Conclusion
**Fix Verified** - Verified in unit tests and headless Chrome E2E (`401` on wrong `currentPassword`, `400` on invalid reset token).

---

### 4. Authorization, IDOR Prevention & Upload Content Validation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Member Due IDOR, Unvalidated UUIDs, & MIME Spoofing |
| Impact | High |
| Affected File | `src/server/routes.ts:2185-2218`, `src/server/routes.ts:2765-2820`, `src/server/upload.ts:14-112` |
| Test Scenario | Submitting a payment referencing another member's `contributionDueId`, requesting `GET /api/attachments/not-a-valid-uuid`, or uploading `<script>alert(1)</script>` disguised with `mimeType: 'image/png'`. |

#### How It Was Fixed
`POST /api/contributions/payments` verifies the target member exists and confirms `due.memberId === targetMemberId`. `validateAttachmentPayload()` decodes strict base64 and checks binary magic bytes (`PNG`, `JPEG`, `WEBP`, `PDF`). `GET /api/attachments/:id` enforces UUID validation, linked-entity ownership checks, sandboxed CSP (`sandbox; default-src 'none'`), and attachment disposition for PDFs.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Member submits `contributionDueId` belonging to Member B at `src/server/routes.ts:2204` | `dueRow.memberId !== targetMemberId` triggers `403 Forbidden` |
| 2 | Spoofed HTML file with `mimeType: 'image/png'` reaches `validateAttachmentPayload()` at `src/server/upload.ts:98` | `detectBinaryMimeType(buf)` returns `null`; rejected before storage |
| 3 | Request to `GET /api/attachments/not-a-valid-uuid` hits `isValidUuid()` at `src/server/routes.ts:2767` | Rejected immediately with `400 Invalid attachment ID` |

#### Conclusion
**Fix Verified** - Cross-member due links, invalid UUIDs, unauthorized attachment fetches, and spoofed uploads are blocked at the server boundary.

---

### 5. Cross-Origin Guard & Security Headers
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Origin API Write Requests & Missing Security Headers |
| Impact | Medium |
| Affected File | `server.ts:48-85` |
| Test Scenario | Sending `POST /api/auth/forgot-password` with header `Origin: https://evil.example` and checking HTTP response headers on `/api/health`. |

#### How It Was Fixed
Added middleware in `server.ts` disabling `x-powered-by`, setting `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Strict-Transport-Security`, and production `Content-Security-Policy`, and rejecting cross-origin `POST/PUT/PATCH/DELETE` requests to `/api/*` when `Origin` mismatches the server host.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/auth/forgot-password` arrives with `Origin: https://evil.example` at `server.ts:68` | Parsed `originUrl.host` differs from `X-Forwarded-Host`/`Host` |
| 2 | Request hits host check at `server.ts:80` | Immediately rejected with `403 Cross-origin state-changing request blocked` |
| 3 | `GET /api/health` inspected in Playwright E2E | Returns `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Cross-Origin-Opener-Policy` |

#### Conclusion
**Fix Verified** - Verified in headless Chrome Playwright E2E (`403` on cross-origin write and presence of hardened response headers).

---

## Second-Round Production Configuration & Bootstrap Guide

1. **Mandatory Secrets & Environment Variables (`dev`, `stage`, `prod`):**
   - `APP_ENV` (`dev`, `stage`, `prod`): Enforces fail-closed `SESSION_SECRET` (`>= 32` chars) and HTTPS-only outbound webhooks.
   - `REQUIRE_SESSION_SECRET=true`: Explicit startup check failing closed when `SESSION_SECRET` is missing or shorter than 32 characters.
   - `SEED_ADMIN_USERNAME`: Must be explicitly configured; predictable values (`admin`, `root`, `administrator`, `superuser`) are rejected in `stage`/`prod` and omitted if unset.
   - `SEED_ADMIN_EMAIL`: Verified owner Google email used for one-time owner provisioning (`['admin', 'member']` least-privilege initial roles).
   - `SEED_ADMIN_PASSWORD` **or** `BOOTSTRAP_SETUP_TOKEN` (`>= 24` chars): If `SEED_ADMIN_PASSWORD` is omitted for UI claiming, `POST /api/auth/setup-admin` requires either a matching `x-bootstrap-token` header or verified owner Firebase ID token.
   - `PASSWORD_RESET_WEBHOOK_URL` & `PASSWORD_RESET_WEBHOOK_SECRET` (`>= 16` chars): Outbound recovery requests require HTTPS in deployed environments, resolve-time public IP validation, and HMAC-SHA256 request signing (`X-VWCF-Timestamp`, `X-VWCF-Nonce`, `X-VWCF-Signature`). If delivery fails, the reset token hash is cleared immediately.
2. **Lockfile & CI Gate:**
   - Reproducible builds use `npm ci --no-audit --no-fund` with `package-lock.json` (`bun.lock` removed).
   - `npm audit --omit=dev --audit-level=high` runs as a blocking CI step prior to test execution and Cloud Run deployment, accompanied by a non-blocking full audit report step for dev-dependency visibility.
   - `SEED_SUPER_ADMIN_EMAIL` (optional) explicitly designates the single Google-verified account granted the protected `super_admin` role during bootstrap; no email literal is hardcoded in source code.

---

### 6. Super Admin SSO Enforcement & Hardcoded Email Removal
#### Summary
| Field | Value |
|---|---|
| Issue Type | Privilege Bypass & Hardcoded Admin Identity |
| Impact | High |
| Affected File | `src/server/auth.ts:432`, `src/server/seed.ts:34`, `src/server/routes.ts:145` |
| Test Scenario | Calling an SSO-gated endpoint with a `super_admin` password-only session, or signing in via Google when `SEED_SUPER_ADMIN_EMAIL` is unset. |

#### How It Was Fixed
Removed the `!isSuperAdmin` exception from `requireSsoForPrivileged`, removed unconditional login-time `super_admin` re-granting, replaced the hardcoded Gmail literal with `getInitialSuperAdminEmail()` reading `SEED_SUPER_ADMIN_EMAIL`, and restricted `memberHasSuperAdminRole()` strictly to `member_roles`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Password-only `super_admin` token hits `requireSsoForPrivileged` at `src/server/auth.ts:432` | `req.auth.authMethod !== 'sso'` evaluates `true` |
| 2 | Middleware returns `403` with `code: 'SSO_REQUIRED'` | Request blocked before route handler |
| 3 | `ensureExclusiveSuperAdminRole()` runs with `SEED_SUPER_ADMIN_EMAIL` unset (`src/server/seed.ts:378`) | Returns early without granting `super_admin` |

#### Conclusion
**Fix Verified** - Privileged actions now require Google SSO for all roles including `super_admin`, and no personal email literal remains in source code.

---

### 7. Append-Only Database Privileges
#### Summary
| Field | Value |
|---|---|
| Issue Type | Over-Privileged Runtime Database Role |
| Impact | High |
| Affected File | `scripts/deploy-db.ts:112` |
| Test Scenario | Executing `DELETE FROM audit_logs`, `UPDATE ledger_entries SET ...`, or `DELETE FROM fund_transactions` using the runtime `SQL_USER` account after `db:deploy`. |

#### How It Was Fixed
Updated `grantRuntimePrivileges()` to revoke `UPDATE, DELETE, TRUNCATE` on `audit_logs` and `ledger_entries`, and revoke `UPDATE, DELETE, TRUNCATE` on `fund_transactions` while granting only column-level `UPDATE (status)` for ledger reversal marking.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `scripts/deploy-db.ts` finishes table grants at line 103 | Runtime role initially holds DML grants |
| 2 | Safe `DO $$` block executes `REVOKE UPDATE, DELETE, TRUNCATE` on `audit_logs`, `ledger_entries`, and `fund_transactions` | Mutating/deleting immutable rows is revoked at DB level |
| 3 | `GRANT UPDATE (status) ON TABLE public.fund_transactions` runs | Reversal flow can still mark `status = 'reversed'` without altering amounts |

#### Conclusion
**Fix Verified** - Database-level permissions now back up application-level immutability for audit and ledger tables.

---

### 8. Web Push SSRF Guard, Notification URL Check & GCS Key Validation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Outbound Request Filtering, Open Redirect & Object Key Traversal |
| Impact | Medium |
| Affected File | `src/server/push.ts:94`, `public/sw-push.js:1`, `src/server/gcs.ts:19` |
| Test Scenario | Registering `https://169.254.169.254/latest/meta-data` or `https://evil.example.org/push` as a push endpoint, clicking a notification with `url: 'https://evil.example.org'`, or passing `../other/file.pdf` to GCS helpers. |

#### How It Was Fixed
Restricted Web Push endpoints to known browser push provider hostnames and verified resolved IPs are public prior to dispatch; sanitized notification click URLs to same-origin relative paths; added `validateGcsObjectKey()` before all GCS operations.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `validatePushSubscriptionPayload()` inspects `https://evil.example.org/push` (`src/server/push.ts:138`) | Fails `isAllowedPushHost(host)` and returns `null` |
| 2 | `sanitizeNotificationUrl('https://evil.example.org')` runs in `public/sw-push.js:1` | Fails relative-path check and falls back to `'/'` |
| 3 | `validateGcsObjectKey('../other/file.pdf')` runs in `src/server/gcs.ts:19` | Detects `'..'` segment and throws validation error |

#### Conclusion
**Fix Verified** - Covered by automated unit tests in `tests/unit/security.test.ts` and `tests/unit/remediation.test.ts`.



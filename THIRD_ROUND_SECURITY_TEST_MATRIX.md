# Third-Round Security Test Matrix — TMK UAE Welfare Community Fund

- **Date:** 19 December 2026
- **Source Inventory:** `src/server/routes.ts` (**65 Express routes**)
- **Phase:** Post-Remediation (`R3-001`–`R3-011` Fixed)
- **Auth Transport:** Custom HMAC-SHA256 bearer token (`Authorization: Bearer vwcf.<payload>.<sig>`) stored in React memory (`src/shared/api/client.ts`). Google SSO (`google-auth-library`) sets `authMethod: 'sso'`; username/password login sets `authMethod: 'password'`.

> **Legend:** `PASS` = covered & verified by unit/E2E or source guard in current suite; `GAP` = confirmed gap or defect found in Phase 0; `NOT RUN` = recommended staging/integration test not executed in Phase 0.

---

## 1. Complete Endpoint Inventory (65 Routes)

| # | Method & Path | Line | Auth | Role Check | SSO Gate | Rate Limit | Audit / Scope |
|---|---|---|---|---|---|---|---|
| 1 | `GET /api/health` | 395 | Public | None | No | No | Liveness only |
| 2 | `GET /api/health/ready` | 399 | Public | None | No | No | `SELECT 1` DB check |
| 3 | `GET /api/auth/setup-status` | 419 | Public | None | No | No | Boolean flags only |
| 4 | `POST /api/auth/setup-admin` | 470 | Bootstrap Token / Owner SSO | Initial owner | No | Global + IP | `pg_advisory_xact_lock(914203)`, audited |
| 5 | `GET /api/auth/google-config` | 625 | Public | None | No | No | Returns `GOOGLE_CLIENT_ID` |
| 6 | `POST /api/auth/google` | 629 | Google ID Token | Active linked user | Issues `sso` | IP | Verified email check, audited on link |
| 7 | `POST /api/auth/login` | 662 | Public | Active account | Issues `password` | IP + hashed user | Ignores client roles |
| 8 | `POST /api/auth/forgot-password` | 749 | Public | Active account | No | IP + hashed id | Non-enumerating; HMAC webhook (`R3-006`, `R3-009`) |
| 9 | `POST /api/auth/reset-password` | 867 | Reset Token | Token owner | No | IP + hashed user | Atomic `FOR UPDATE`, `tokenVersion + 1`, audited |
| 10 | `GET /api/auth/me` | 957 | `requireAuth` | Any active | No | No | Self only |
| 11 | `PATCH /api/auth/profile` | 983 | `requireAuth` | Any active | No | No | Self only; avatar validated |
| 12 | `POST /api/auth/change-password` | 1117 | `requireAuth` | Any active | First-time only | Yes | Requires `currentPassword`; `tokenVersion + 1` |
| 13 | `GET /api/notifications` | 1197 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | Scoped to `recipientUserId` |
| 14 | `POST /api/notifications/read-all` | 1238 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | Scoped to `recipientUserId` |
| 15 | `POST /api/notifications/:id/read` | 1262 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | UUID checked; scoped to `recipientUserId` |
| 16 | `GET /api/push/vapid-public-key` | 1295 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | Public VAPID key |
| 17 | `POST /api/push/subscribe` | 1321 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | Host allowlist + IP check |
| 18 | `POST /api/push/unsubscribe` | 1361 | `requireAuth` | `committee_member`, `treasurer`, `admin` | No | **None (`R3-011`)** | Scoped to `userId` |
| 19 | `GET /api/public/site-config` | 1394 | Public | None | No | No | Public bilingual settings |
| 20 | `PUT /api/admin/site-config` | 1409 | `requireAuth` | `admin` | **Yes** | No | Image validated; audited |
| 21 | `PATCH /api/admin/site-config/public-assistance` | 1547 | `requireAuth` | `admin` | **Yes** | No | Toggle + limit; audited |
| 22 | `GET /api/public/assistance-reasons` | 1601 | Public | None | No | No | Active categories only |
| 23 | `GET /api/public/streets` | 1621 | Public | None | No | IP (60/m) | Active bilingual street list |
| 24 | `POST /api/public/assistance` | 1643 | Public | None | No | IP (5/15m) | Forced `normal`/`INR`/cap; validated attachment |
| 25 | `POST /api/public/assistance/track` | 1844 | Public | None | No | IP (20/15m) | Sequential ref (`R3-012` accepted); no PII |
| 26 | `GET /api/dashboard` | 1909 | `requireAuth` | Any active | No | No | Scoped for `member`; excludes committee from treasury |
| 27 | `GET /api/members` | 2481 | `requireAuth` | `admin`, `committee_member`, `treasurer`, `auditor` | No | No | Members blocked (`403`) |
| 28 | `GET /api/members/:id/details` | 2532 | `requireAuth` | `admin`, `committee_member`, `treasurer`, `auditor` | No | No | UUID check; non-contributor dues skipped |
| 29 | `POST /api/members` | 2677 | `requireAuth` | `admin`, `committee_member` | **Yes** | No | Email regex; audited |
| 30 | `PATCH /api/members/:id` | 2796 | `requireAuth` | `admin`, `committee_member` | **Yes** | No | `validateSuperAdminMutation`; audited |
| 31 | `POST /api/members/:id/account` | 2930 | `requireAuth` | `admin` | **Yes** | No | `tokenVersion + 1` on disable/username change |
| 32 | `PUT /api/members/:id/roles` | 3060 | `requireAuth` | `admin` | **Yes** | No | Blocks last admin & `super_admin` assign; `tokenVersion + 1` |
| 33 | `POST /api/admin/members/:id/reset-token` | 3179 | `requireAuth` | `admin` | **Yes** | No | Returns token once; `R3-009` 96-bit entropy |
| 34 | `GET /api/contributions/dues` | 3260 | `requireAuth` | Any active (scoped) | No | No | Non-privileged scoped to own `memberId` |
| 35 | `POST /api/contributions/dues/generate` | 3323 | `requireAuth` | `admin`, `committee_member` | **Yes** | No | Scoped to `member` role & non-`non_contributor` |
| 36 | `GET /api/contributions/recipients` | 3406 | `requireAuth` | Any active | No | No | Names/member numbers only (no email/phone) |
| 37 | `GET /api/contributions/payments` | 3453 | `requireAuth` | Any active (scoped) | No | No | Non-privileged scoped to own `memberId` |
| 38 | `POST /api/contributions/payments` | 3635 | `requireAuth` | Any active (scoped) | No | Per-user | Own `due.memberId` check; forced `pending` |
| 39 | `POST /api/contributions/payments/approve-all` | 3914 | `requireAuth` | `admin` | **Yes** | Per-user | **`R3-001`: Missing self-approval SoD check!** |
| 40 | `POST /api/contributions/payments/:id/approve` | 4047 | `requireAuth` | `committee_member`, `admin` | **Yes** | Per-user | SoD blocks self-approval; `FOR UPDATE` |
| 41 | `POST /api/contributions/payments/:id/reject` | 4224 | `requireAuth` | `committee_member`, `admin` | **Yes** | No | Pending only; audited |
| 42 | `DELETE /api/contributions/payments/:id` | 4289 | `requireAuth` | `admin` | **Yes** | No | Reverses ledger entry if approved; audited |
| 43 | `GET /api/attachments/:id` | 4533 | `requireAuth` | Owner or privileged | No | No | `403` oracle guard; `sandbox` CSP; `nosniff` |
| 44 | `DELETE /api/attachments/:id/voice` | 4649 | `requireAuth` | Uploader only | **No (`R3-005`)** | No | Blocks `paid`/`cancelled`; leaks `500` msg (`R3-005`) |
| 45 | `GET /api/assistance-reasons` | 4771 | `requireAuth` | `admin` | No | No | Admin config read |
| 46 | `POST /api/assistance-reasons` | 4790 | `requireAuth` | `admin` | **Yes** | No | Audited |
| 47 | `PATCH /api/assistance-reasons/:id` | 4851 | `requireAuth` | `admin` | **Yes** | No | Audited |
| 48 | `DELETE /api/assistance-reasons/:id` | 4937 | `requireAuth` | `admin` | **Yes** | No | Blocks delete if referenced |
| 49 | `GET /api/assistance` | 4996 | `requireAuth` | Any active (scoped) | No | No | Non-privileged sees own requests only |
| 50 | `POST /api/assistance` | 5280 | `requireAuth` | Any active | No | Per-user | Server sets `requestedByUserId`; voice privilege check |
| 51 | `PATCH /api/assistance/:id` | 5469 | `requireAuth` | `admin`, `committee_member` | **Yes** | No | Audited |
| 52 | `POST /api/assistance/:id/vote` | 5720 | `requireAuth` | `committee_member` | **Yes** | Per-user | SoD + frozen round; **`R3-003` decision default!** |
| 53 | `POST /api/assistance/:id/payout` | 6014 | `requireAuth` | `treasurer`, `admin` | **Yes** | Per-user | Mandatory proof; **`R3-002` amount/currency/key!** |
| 54 | `GET /api/treasury/overview` | 6240 | `requireAuth` | `admin`, `treasurer`, `auditor` | No | No | Committee & member blocked (`403`) |
| 55 | `POST /api/treasury/transactions` | 6294 | `requireAuth` | `treasurer`, `admin` | **Yes** | Per-user | Balanced double-entry; audited |
| 56 | `POST /api/treasury/transactions/:id/reverse` | 6418 | `requireAuth` | `treasurer`, `admin` | **Yes** | No | Reversing journal only |
| 57 | `GET /api/treasury/settlements` | 6527 | `requireAuth` | `treasurer`, `admin`, `auditor` | No | No | Committee & member blocked (`403`) |
| 58 | `POST /api/treasury/settlements/confirm` | 6580 | `requireAuth` | `treasurer`, `admin` | **Yes** | Per-user | **`R3-004` NaN/Infinity charges + key + race!** |
| 59 | `GET /api/audit` | 6792 | `requireAuth` | `auditor`, `admin` | No | No | Audited (`audit_logs_viewed`) |
| 60 | `GET /api/audit/export` | 6892 | `requireAuth` | `auditor`, `admin` | No | No | CSV formula-sanitized; audited |
| 61 | `GET /api/streets` | 6974 | `requireAuth` | Any active | No | No | Active bilingual list |
| 62 | `GET /api/admin/streets` | 6994 | `requireAuth` | `admin` | No | No | Full street catalog |
| 63 | `POST /api/admin/streets` | 7013 | `requireAuth` | `admin` | **Yes** | No | Audited |
| 64 | `PATCH /api/admin/streets/:id` | 7074 | `requireAuth` | `admin` | **Yes** | No | Audited |
| 65 | `DELETE /api/admin/streets/:id` | 7162 | `requireAuth` | `admin` | **Yes** | No | Blocks delete if referenced |

---

## 2. Persona & Scenario Verification Matrix

| Test ID | Endpoint | Persona | Scenario | Expected | Actual | Evidence | Status |
|---|---|---|---|---|---|---|---|
| `TM-AUTH-01` | `requireSsoForPrivileged` | `super_admin` (password) | Password-only privileged request | `403 SSO_REQUIRED` | `403 SSO_REQUIRED` | `tests/unit/auth.test.ts` (51/51 passed) | `PASS` |
| `TM-AUTH-02` | `POST /api/auth/google` | Unverified Google email | Link account with `email_verified: false` | `403` no link | `403` no link | `tests/unit/resolve-auth.test.ts` | `PASS` |
| `TM-AUTH-03` | `resolveAuthFromToken` | Stale SSO / Password | Token `ver` < DB `tokenVersion` | `401` | `401` | `tests/unit/resolve-auth.test.ts` | `PASS` |
| `TM-AUTH-04` | `POST /api/auth/forgot-password` | Anonymous | Reset token entropy check | >= 128–256 bits recommended | 256 bits (`randomBytes(32)`) | `tests/unit/crypto.test.ts` | `PASS` |
| `TM-AUTH-05` | `POST /api/auth/forgot-password` | Anonymous | Webhook 30x redirect handling | Reject redirects (`redirect: 'error'`) | `redirect: 'error'` configured | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-AUTH-06` | `POST /api/auth/reset-password` | Concurrent replay | Two simultaneous calls with same token | One `200`, one `400` | Atomic `FOR UPDATE` + `WHERE reset_token_hash = ...` | `src/server/routes.ts` | `NOT RUN (DB concurrency)` |
| `TM-RBAC-01` | `GET /api/members`, `/api/audit`, `/api/treasury/*` | Member A | Direct API calls | `403` | `403` | `security-controls.spec.ts` | `PASS` |
| `TM-RBAC-02` | `GET /api/contributions/dues`, `/payments`, `/attachments/:id` | Member A | Access Member B records & unknown UUID | `403` (no oracle) | `403` | `security-controls.spec.ts` | `PASS` |
| `TM-RBAC-03` | `PUT /api/members/:id/roles`, `PATCH /api/members/:id` | Admin (SSO) | Attempt to modify `super_admin` or assign `super_admin` | `403` | `403` | `workflows-and-updates.spec.ts` | `PASS` |
| `TM-RBAC-04` | `DELETE /api/attachments/:id/voice` | Uploader (password) | Delete committee vote voice note without Google SSO | `403 SSO_REQUIRED` | Enforced on `assistance_approval`; `500` masked | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-FIN-01` | `POST /api/contributions/payments/approve-all` | Admin (SSO) | Self-submitted pending payment in bulk batch | Skipped + audited | Skipped, audited, returned in `skippedSelfSubmitted` | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-FIN-02` | `POST /api/assistance/:id/vote` | Committee A (SSO) | Vote on own request | `403` + audit | `403` + `assistance_self_approval_blocked` | `src/server/routes.ts` | `PASS` (source; staging SSO recommended) |
| `TM-FIN-03` | `POST /api/assistance/:id/vote` | Committee A (SSO) | Send `decision: 'reject'` (typo) or missing | `400 Bad Request` | Strictly requires `'approved'` or `'rejected'` | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-FIN-04` | `POST /api/assistance/:id/payout` | Treasurer (SSO) | Send `payoutAmount` != `requested_amount` or wrong currency | `400` | Enforces exact amount/currency parity + server-derived key | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-FIN-05` | `POST /api/treasury/settlements/confirm` | Treasurer (SSO) | Send `transactionCharge: 'abc'` (`NaN`) or `'Infinity'` | `400 Bad Request` | Finite bounds `[0, 10_000_000]` enforced | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-FIN-06` | `POST /api/treasury/settlements/confirm` | Concurrent Treasurer | Two parallel confirms for same month | One `200`, one `409` | `pg_advisory_xact_lock` + PG `23505` mapped to `409` | `tests/unit/remediation.test.ts` | `PASS` (code; DB concurrency recommended) |
| `TM-FIN-07` | `postBalancedTransaction` | Unit test | Unbalanced journal entry | Throws error | Throws `/Unbalanced journal entry/` | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-AUD-01` | `audit_logs`, `ledger_entries` | Runtime `SQL_USER` | `UPDATE`/`DELETE`/`TRUNCATE` via SQL | Permission denied | Script revokes in `deploy-db.ts`; **live DB check pending** | `scripts/deploy-db.ts` | `NOT RUN (Live Cloud SQL)` |
| `TM-AUD-02` | `recordAudit` | Unit test | Secret redaction & correlation ID | Redacted | Case-insensitive expanded redaction | `tests/unit/security-audit.test.ts` | `PASS` |
| `TM-FILE-01` | `validateGcsObjectKey` | Unit test | `../`, `\`, leading `/`, `\0`, empty | Throws error | Throws validation error | `tests/unit/security.test.ts` | `PASS` |
| `TM-FILE-02` | `validatePushSubscriptionPayload` | Unit test | Non-allowlisted host, metadata IP, credentials | Returns `null` | Returns `null` | `tests/unit/security.test.ts` | `PASS` |
| `TM-FILE-03` | `insertAttachmentRecord` | GCS enabled | DB tx rolls back after GCS upload | GCS object cleaned up | Rollback cleanup tracker + post-commit delete | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-WEB-01` | `server.ts` | Cross-origin / XSS | `Origin: https://evil.example`, `Sec-Fetch-Site: cross-site`, stored XSS | `403`, inert text | `403`, inert text | `security-controls.spec.ts` | `PASS` |
| `TM-RATE-01` | `/notifications*`, `/push/*` | Authenticated spam | Rapid repeated requests | `429` | Distributed rate limiters added on all 6 routes | `tests/unit/remediation.test.ts` | `PASS` |
| `TM-SUP-01` | `npm audit --omit=dev` | CI / local | High/critical advisories | `0` high/critical | `@google/genai` removed; `0` critical, `0` high, `4` moderate (`drizzle-kit`) | `npm audit --omit=dev --audit-level=high` | `PASS (4 moderate tracked)` |
| `TM-PUB-01` | `POST /api/public/assistance/track` | Anonymous | Enumerate sequential `YYYYMMDDNNNNNN` | Verifier recommended | Accepted without verifier (rate-limited, no PII) | `src/server/routes.ts` | `ACCEPTED (R3-012)` |

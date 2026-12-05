# Security Test Plan & Executed Verification Matrix — TMK UAE Welfare Community Fund

- **Execution Environment:** Node.js `22` / Express / PostgreSQL / Vite / Vitest `v5.1.2` / Playwright Chromium (headless).
- **Commands Executed:**
  - `npm run test:unit` -> **7 test files, 26/26 unit tests passed**
  - `npm run test:e2e` -> **4 spec files, 7/7 Playwright headless Chrome tests passed**
  - `npm run lint` (`tsc --noEmit`) & `vite build` -> **Passed with zero errors**

---

## 1. Minimum Security Test Matrix Mapping (Section 6)

| Test ID | Control Tested | Coverage Type | Test File & Case | Observed Result |
| --- | --- | --- | --- | --- |
| `AUTH-001` | Production `SESSION_SECRET` missing/short fail-closed (`REQUIRE_SESSION_SECRET=true`) & 256-bit fallback | Unit | `tests/unit/security.test.ts` (`uses a 256-bit runtime key fallback...`) | **PASS** |
| `AUTH-002` | Tampered / expired session JWT rejected | Unit + E2E API | `tests/unit/crypto.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`tamperedStatus === 401`) | **PASS** |
| `AUTH-003` | Login & forgot-password rate limit enforced (`429`) | Unit + E2E API | `tests/unit/crypto.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`forgotStatuses === [200,200,200,429]`) | **PASS** |
| `AUTH-004` | Invalid credentials generic error (`401`) without user enumeration | E2E UI + API | `tests/e2e/specs/auth-and-sso.spec.ts` (`rejects invalid credentials...`) + `security-controls.spec.ts` (`forgotMessagesMatch`) | **PASS** |
| `AUTH-005` | No hardcoded default admin password; short prod seed password blocked | Unit | `tests/unit/security-audit.test.ts` (`contains no hardcoded default administrator password fallback...`) | **PASS** |
| `AUTH-006` | Unverified Firebase email rejected from account linking (`email_verified: false`) | Unit (mocked Firebase + DB) | `tests/unit/resolve-auth.test.ts` (`rejects Firebase SSO linking...`) + `tests/unit/security-audit.test.ts` | **PASS** |
| `AUTH-007` | SSRF-guarded webhook delivery + non-enumerating forgot-password response | Unit + E2E API | `tests/unit/security.test.ts` (`blocks private, loopback, and metadata IP...`) + `security-controls.spec.ts` | **PASS** |
| `AUTH-008` | Reset token single-use, invalid/expired rejection (`400`), `timingSafeEqualHex` | Unit + E2E API | `tests/unit/security.test.ts` + `tests/e2e/specs/auth-and-sso.spec.ts` (`badResetStatus === 400`) | **PASS** |
| `AUTH-009` | Password change requires `currentPassword` (`401` on mismatch) or recent SSO `auth_time` | E2E API + Unit | `tests/e2e/specs/auth-and-sso.spec.ts` (`badPwdChangeStatus === 401`) + `tests/unit/resolve-auth.test.ts` (`authTime`) | **PASS** *(SSO stale `authTime` branch recommended for Stage E2E)* |
| `AUTH-010` | `tokenVersion` bump invalidates old session tokens (`401`) | Unit | `tests/unit/resolve-auth.test.ts` (`rejects password session tokens when tokenVersion does not match DB`) + `tests/unit/security.test.ts` | **PASS** |
| `RBAC-001` | Unauthenticated access to private endpoints denied (`401`) | Unit + E2E API | `tests/unit/auth.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`unauthChecks === [401,401,401,401]`) | **PASS** |
| `RBAC-002` | Password session blocked on all privileged routes (`403` `SSO_REQUIRED`) | Unit + E2E UI + API | `tests/unit/auth.test.ts` + `tests/e2e/specs/auth-and-sso.spec.ts` + `security-controls.spec.ts` (`7` privileged routes) | **PASS** |
| `RBAC-003` | Member role denied admin/treasurer/committee/audit endpoints (`403`) | Unit Middleware | `tests/unit/auth.test.ts` (`enforces requireRole based on authenticated roles`) | **PASS** *(Full route E2E fixture recommended in P1)* |
| `RBAC-004` | Cross-member IDOR blocked on dues/payments/attachments & non-UUID params return `400` | E2E API + Code Check | `tests/e2e/specs/auth-and-sso.spec.ts` (`badUuidAttStatus === 400`), `routes.ts:2013,2133,2341,2951` | **PASS** |
| `RBAC-005` | Disabled user (`403`) & bumped `tokenVersion` (`401`) rejected immediately | Unit (mocked DB) | `tests/unit/resolve-auth.test.ts` | **PASS** |
| `RBAC-006` | Client-supplied `roles` ignored; roles loaded strictly from PostgreSQL | E2E API | `tests/e2e/specs/security-controls.spec.ts` (`loginRoles` excludes `'superadmin_forged'`) | **PASS** |
| `FILE-001` | Attachment download requires authorization (`401`/`403`/`404`) & strict MIME/CSP | Unit + E2E API | `tests/e2e/specs/security-controls.spec.ts` (`unauth` `401`, nonexistent `404`), `routes.ts:2936-3002` | **PASS** |
| `FILE-002` | Spoofed MIME / HTML / JS / mismatched magic-bytes rejected (`400`) | Unit + E2E API | `tests/unit/security.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`spoofUploadStatus === 400`) | **PASS** |
| `FILE-003` | SVG & external image URLs rejected (`validateAvatarDataUrl`, `validateSlideImageUrl`) | Unit | `tests/unit/security.test.ts` | **PASS** |
| `FILE-004` | Sanitized `Content-Disposition` filename & `sandbox; default-src 'none'` CSP | Unit + Code Check | `tests/unit/security.test.ts` (`sanitizeUploadFileName`) + `routes.ts:2989-2997` | **PASS** |
| `LEDGER-001` | Single-sided, non-positive, unknown-account, or unbalanced journal rejected | Unit | `tests/unit/ledger.test.ts` | **PASS** |
| `LEDGER-002` | Idempotency key returns original journal without duplicate posting | Unit | `tests/unit/ledger.test.ts` (`returns existing transaction immediately on idempotency key hit`) | **PASS** |
| `LEDGER-003` | Public / pending payment never affects `amountInHand` / ledger | Code Verified | `routes.ts:2402-2450, 2527-2551` (only `/approve` calls `postBalancedTransaction`) | **PASS (Code Inspection)** |
| `LEDGER-004` | Approved duplicate reversal posts exact counter-entry and restores net zero | Code + Schema | `routes.ts:2825-2859, 4045-4069` | **PASS (Code Inspection)** |
| `LEDGER-005` | UAE AED monthly settlement converts cleanly to INR without double counting or drift | Unit + Code | `tests/unit/security-audit.test.ts` (`LEDGER-005`) + `routes.ts:4238-4296` | **PASS** |
| `LEDGER-006` | `FOR UPDATE` row locks prevent concurrent double-approval / payout race | Code Verified | `routes.ts:162, 2482, 2646, 2712, 3540, 3698, 4012` | **PASS (Code Inspection)** *(DB concurrency stress test recommended in P1)* |
| `APPROVAL-001` | Creator blocked from approving own payment or voting on own assistance request (`403`) | Code + Partial E2E | `routes.ts:2502-2517, 3551-3566` | **Confirmed (Code Applied; E2E SSO Fixture Pending)** |
| `APPROVAL-002` | Normal (`ceil(eligible * 0.5)`) vs Emergency (`1`) threshold calculation | Unit | `tests/unit/security-audit.test.ts` (`APPROVAL-002`) + `routes.ts:970-971, 3464-3465, 3605-3611` | **PASS** |
| `AUDIT-001` | Sensitive secrets redacted in `old_values`/`new_values` & `correlationId` propagated | Unit | `tests/unit/security-audit.test.ts` (`AUDIT-001`) + `src/server/audit.ts` | **PASS** |
| `AUDIT-002` | DB rollback discards both entity mutation and `recordAudit(tx, ...)` atomically | Code Verified | All state mutations pass transactional `tx` into `recordAudit(tx, ...)` | **PASS (Code Inspection)** |
| `AUDIT-003` | No API route exists to edit or delete `audit_logs` | E2E API | `tests/e2e/specs/security-controls.spec.ts` (`DELETE`/`PATCH` return `404`) | **PASS** |
| `AUDIT-004` | Audit log views & CSV exports produce sanitized CSV and write self-audit events | E2E API | `tests/e2e/specs/security-controls.spec.ts` (`audit_logs_viewed`, `audit_report_exported`) | **PASS** |

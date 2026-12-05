# Remediation & Production Readiness Plan — TMK UAE Welfare Community Fund

## 1. Priority Remediation Checklist

### P0 — Critical / High Security Controls
- [x] **Eliminate default admin password fallback (`SEC-001`)** — `SEED_ADMIN_PASSWORD` is never hardcoded; unseeded environments require one-time row-locked setup via `/api/auth/setup-admin` (`src/server/seed.ts`, `src/server/routes.ts:111-212`).
- [x] **Eliminate hardcoded owner email fallback (`SEC-002`)** — `INITIAL_OWNER_EMAIL` defaults to `""` unless `SEED_ADMIN_EMAIL` is set (`src/server/seed.ts:20`).
- [x] **Require verified email claim for Firebase SSO linking (`SEC-011` / `AUTH-006`)** — Enforced `decoded.email_verified === true` via `canLinkVerifiedFirebaseEmail()`, blocked UID cross-relinking, and audited linking (`src/server/auth.ts:114-205`).
- [x] **Enforce fail-closed `SESSION_SECRET` in Stage/Prod (`SEC-003`)** — `REQUIRE_SESSION_SECRET=true` throws on missing/short secrets (`src/server/crypto.ts:8-34`); added `REQUIRE_SESSION_SECRET=true` to Stage/Prod Cloud Run deploy flags (`.github/workflows/deploy-pipeline.yml`).
- [x] **Block assistance request self-approval (`SEC-012` / `APPROVAL-001`)** — `POST /api/assistance/:id/vote` rejects requester/creator voting with `403` and records `assistance_self_approval_blocked` (`src/server/routes.ts:3551-3566`).
- [x] **Harden password lifecycle & token revocation (`SEC-004`, `SEC-005`)** — Distributed rate limits, SSRF-safe webhook URL validation, `tokenVersion` revocation, current-password check, and 15-minute `auth_time` reauthentication check for SSO users setting an initial password (`src/server/routes.ts:299-444,606-673`).
- [x] **Validate uploads & secure serving (`SEC-008`, `SEC-009`)** — Magic-byte verification, SVG/HTML rejection, filename sanitization, CSP/Origin guards, formula-safe CSV export (`src/server/upload.ts`, `server.ts`, `src/server/routes.ts:78-82,2983-2998`).
- [ ] **Scope seeded `M-0001` roles after initial officer setup (`SEC-014`)** — `provisionInitialOwner` is now scoped to `['admin', 'member']`, but `ensureDefaultAdminUser` (`src/server/seed.ts:317-326`) still seeds all 5 roles for `M-0001`. Provision separate `committee_member`, `treasurer`, and `auditor` accounts in Prod and strip extra operational roles from `M-0001`.

### P1 — Auditability, Dependency Supply Chain & Integration Depth
- [x] **Propagate request correlation IDs (`SEC-013`)** — `X-Request-Id` / `AsyncLocalStorage` binds request UUIDs to `audit_logs.correlation_id` (`server.ts:23-54`, `src/server/audit.ts`).
- [x] **Audit access & export of audit reports (`AUDIT-004`)** — `GET /api/audit` records `audit_logs_viewed` and `GET /api/audit/export` records `audit_report_exported` (`src/server/routes.ts:4393-4475`).
- [ ] **Commit `package-lock.json` & remediate `SEC-010` dependency advisories** — Generate `package-lock.json` via `npm install --package-lock-only`, upgrade/override vulnerable transitive packages (`cross-spawn`, `esbuild`, `glob`, `minimatch`, `@grpc/grpc-js`, `websocket-driver`), and switch CI to `npm ci` + gating `npm audit --omit=dev --audit-level=high`.
- [ ] **Add DB-level immutability on `audit_logs`, `fund_transactions`, and `ledger_entries`** — Apply `REVOKE UPDATE, DELETE ON audit_logs, fund_transactions, ledger_entries FROM <app_user>;` in Cloud SQL PostgreSQL.
- [ ] **Add automated integration tests with Firebase emulator / mocked SSO Express router for `RBAC-003`, `APPROVAL-001` assistance vote, and `LEDGER-006` concurrency.**

### P2 — Maintainability & Code Quality
- [ ] **Decompose `src/server/routes.ts` (`4,824` lines)** into domain routers (`src/server/routes/*.routes.ts`) per `PATCH_PROPOSAL.md`.
- [ ] **Adopt `zod` request schemas & typed error classes** eliminating repetitive manual coercion and `: any` catches across server routes and React views.
- [ ] **Split oversized UI container (`AuthPortal.tsx`, `1,236` lines)** into sub-components and add pagination on `GET /api/members`.

---

## 2. Section 8 Production-Readiness Acceptance Criteria

| Gate | Status | Verification Evidence |
| --- | --- | --- |
| No hardcoded default passwords, owner emails, or secrets in code/CI | **Passed** | `tests/unit/security-audit.test.ts` (`AUTH-005`), `.env*.example`, `src/server/seed.ts`. |
| Production startup fails closed when `REQUIRE_SESSION_SECRET=true` & secret missing | **Passed** | `tests/unit/security.test.ts` (`getSessionSecret` / `validateSessionSecretForStartup`) + Stage/Prod CI flags. |
| SSO-required actions enforce verified server-side role + SSO (`authMethod === 'sso'`) | **Passed** | `tests/unit/auth.test.ts`, `tests/unit/resolve-auth.test.ts`, `tests/e2e/specs/auth-and-sso.spec.ts`, `tests/e2e/specs/security-controls.spec.ts`. |
| Distributed rate limiting persists across server instances in PostgreSQL | **Passed** | `rate_limit_buckets` schema + `src/server/rateLimit.ts` + `429` E2E test. |
| File uploads enforce magic-byte validation, private ACL, and sandbox headers | **Passed** | `tests/unit/security.test.ts` + `tests/e2e/specs/security-controls.spec.ts` (`spoofUploadStatus === 400`). |
| Double-entry ledger, UAE FX settlement rounding, and reversal invariants pass | **Passed** | `tests/unit/ledger.test.ts` + `tests/unit/security-audit.test.ts` (`LEDGER-005`). |
| Audit trail is append-only, secret-redacted, correlated, and self-auditing | **Passed (App Layer)** | `tests/unit/security-audit.test.ts` (`AUDIT-001`) + `tests/e2e/specs/security-controls.spec.ts` (`404` on `DELETE`/`PATCH`, `audit_report_exported`). *DB `REVOKE` pending ops setup.* |
| `npm run lint`, `npm run build`, unit tests, and Playwright Chrome E2E pass | **Passed** | `26/26` Vitest tests, `7/7` Playwright specs, `tsc --noEmit`, `vite build`. |
| Transitive dependency audit clean & lockfile committed (`SEC-010`) | **Pending (Ops/Pkg)** | `bun audit` found `15` transitive advisories; `package-lock.json` not yet committed. |

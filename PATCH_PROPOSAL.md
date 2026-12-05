# Patch & Refactoring Proposal — TMK UAE Welfare Community Fund

## 1. Applied & Verified Security Hardening Changes

| File | Summary of Verified Changes |
| --- | --- |
| `server.ts` | Added UUID request correlation middleware (`X-Request-Id`) bound via `runWithCorrelationId(...)` (`23-54`), security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, conditional `HSTS`), production CSP (`35-51`), same-origin CORS/CSRF guard (`57-86`), and async `ensureReferenceData()` after port binding (`118-124`). |
| `src/server/audit.ts` | Added `AsyncLocalStorage` request correlation ID inheritance (`runWithCorrelationId`, `getActiveCorrelationId`) and recursive object/array secret redaction (`redactAuditPayload`). |
| `src/server/auth.ts` | Enforced `canLinkVerifiedFirebaseEmail` (`decoded.email_verified === true`) before linking `recoveryEmail` or provisioning `INITIAL_OWNER_EMAIL` (`114-205`), blocked mismatched UID hijacking (`403`), recorded `sso_account_linked`, scoped `provisionInitialOwner` bootstrap roles to `['admin', 'member']`, and exposed `authTime` on `AuthContext`. |
| `src/server/routes.ts` | Added 15-minute `authTime` reauthentication check for SSO initial-password setup (`637-648`), ISO date validation on payments/payouts/treasury entries (`2347, 3687, 3890`), separation-of-duties self-vote block on `POST /api/assistance/:id/vote` (`3551-3566`), upper bound on FX rate (`<= 10000` at `4178`), and auditable logging on `GET /api/audit` (`audit_logs_viewed`) & `GET /api/audit/export` (`audit_report_exported`). |
| `.github/workflows/deploy-pipeline.yml` | Added `npm audit --omit=dev --audit-level=high` check in `ci` job (`88-89`) and enforced `REQUIRE_SESSION_SECRET=true` on Stage (`260`) and Prod (`354`) Cloud Run services. |
| `tests/unit/resolve-auth.test.ts`, `tests/unit/security-audit.test.ts`, `tests/e2e/specs/security-controls.spec.ts` | Added regression coverage for `AUTH-005`, `AUTH-006`, `AUTH-003`, `RBAC-001/002/005/006`, `FILE-001/002`, `LEDGER-005`, `APPROVAL-002`, and `AUDIT-001/003/004`. |

---

## 2. Staged Proposal for Remaining Structural Refactors (Zero Regression Risk)

Because `src/server/routes.ts` currently holds **4,824 lines** inside a single `createApiRouter()` function, refactoring should be executed in 4 incremental, test-gated PRs rather than a single monolithic rewrite:

### Stage A — Supply Chain & Lockfile Determinism (`SEC-010`)
1. Run `npm install --package-lock-only` and commit `package-lock.json` so CI and `Dockerfile` run `npm ci` deterministically.
2. Remediate transitive advisories (`cross-spawn`, `esbuild`, `glob`, `minimatch`, `@grpc/grpc-js`, `websocket-driver`) via package updates/`overrides` where compatible with Vite `8.3` and Firebase Auth `13.4`/`firebase-admin` `14.5`, then remove `|| true` from `npm audit --omit=dev --audit-level=high` in `.github/workflows/deploy-pipeline.yml`.

### Stage B — Centralized Error Mapping & `zod` Request Schemas
1. Add `zod` (`install_applet_package`) and define `validateBody(schema)` / `validateParams(schema)` middleware plus an `AppError` class replacing inline `Object.assign(new Error(...), { statusCode })` and `catch (error: any)` blocks.
2. Replace `highlights` / `sliderPhotos` `any` mappers (`routes.ts:721,739`) and Drizzle `tx.execute` raw rows (`as Record<string, any>`) with explicit TypeScript row interfaces.

### Stage C — Domain Router Split (`src/server/routes.ts` -> 10 Modules)
Extract routes one domain at a time behind `createApiRouter()` while keeping URL paths, response shapes, and `npm test` green at every step:
1. `src/server/routes/health-and-public.routes.ts` (`/health`, `/health/ready`, `/public/*`, `/admin/site-config`, `/admin/streets`, `/streets`)
2. `src/server/routes/auth.routes.ts` (`/auth/*`)
3. `src/server/routes/dashboard.routes.ts` (`/dashboard`)
4. `src/server/routes/members.routes.ts` (`/members*`, `/admin/members*`) — plus cursor/offset pagination on `GET /api/members`
5. `src/server/routes/contributions.routes.ts` (`/contributions/*`, `/attachments/:id`) — move duplicate signature aggregation to SQL `GROUP BY`
6. `src/server/routes/assistance.routes.ts` (`/assistance-reasons*`, `/assistance*`)
7. `src/server/routes/treasury.routes.ts` (`/treasury/*`)
8. `src/server/routes/audit.routes.ts` (`/audit*`)

### Stage D — Database Hardening & Dedicated Officer Accounts (`SEC-014`)
1. Run database role hardening DDL (`REVOKE UPDATE, DELETE ON audit_logs, fund_transactions, ledger_entries FROM <app_user>;`) in Cloud SQL Dev, Stage, and Prod.
2. Provision dedicated `committee_member`, `treasurer`, and `auditor` member accounts in Prod and narrow `ensureDefaultAdminUser` (`src/server/seed.ts:317-326`) to `['admin', 'member']`.

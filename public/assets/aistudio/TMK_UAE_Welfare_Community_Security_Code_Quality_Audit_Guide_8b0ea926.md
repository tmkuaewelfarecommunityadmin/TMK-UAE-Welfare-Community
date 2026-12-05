# Security & Code Quality Assessment
## TMK-UAE-Welfare-Community

**Purpose:** This document is designed to be supplied to Google AI Studio as an instruction and baseline for a deeper repository audit.
**Assessment date:** 5 December 2026
**Repository:** https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community
**Assessment type:** Preliminary source-level review, not a penetration test.

---

# Instructions for Google AI Studio

Act as a **Principal Application Security Engineer, Senior Full-Stack Architect, and PostgreSQL Security Reviewer**.

Inspect the actual repository before accepting any finding below. Treat this document as an initial review, not as unquestionable truth.

## Mandatory rules

1. Review the complete repository: frontend, backend, database schema/migrations, authentication, authorization, tests, Dockerfile, CI workflows, configuration and dependency lockfile.
2. Do not invent vulnerabilities, file names, line numbers, API routes, test results or code evidence.
3. For every finding provide: ID, title, severity, confidence, exact file and line range, evidence, attack/failure scenario, preconditions, impact, remediation and regression test.
4. Separate confirmed vulnerabilities from potential risks and hardening recommendations.
5. Do not expose secrets, passwords, tokens, private keys, service-account credentials, personal data or production records. Redact sensitive values.
6. Do not make destructive changes, run migrations against production or modify production resources.
7. Do not weaken authentication, authorization, validation, audit logging or financial controls to make tests pass.
8. Before proposing code changes, explain the impact and list files that would change.
9. If repository access is incomplete, state exactly what is missing. Do not guess.
10. Do not claim a fix or test has succeeded unless the change was made and the test was actually executed.

## Expected output files

Create these Markdown artifacts:

- `SECURITY_AUDIT_REPORT.md`
- `CODE_QUALITY_REPORT.md`
- `REMEDIATION_PLAN.md`
- `SECURITY_TEST_PLAN.md`
- `PATCH_PROPOSAL.md`

If file creation is unavailable, return each artifact as a separate Markdown section.

---

# 1. Application context

The initial repository review indicates a stack that includes:

- React 19, TypeScript and Vite
- Express API
- PostgreSQL and Drizzle ORM
- Firebase SDK / Firebase Admin dependencies
- Vitest and Playwright
- Docker and PWA support

Verify actual versions and usage from the current repository and lockfile. Do not assume every dependency is used in production.

## Business context

This is a community welfare fund application. It may process member identity and contact information, contributions in INR and AED, assistance requests and attachments, committee approvals, settlements, payouts, expenses and audit history.

Treat it as a financial application. Prioritize member privacy, authorization, auditability, accounting correctness and prevention of duplicate or unauthorized postings.

## Business rules to preserve

- Roles include Admin, Committee Member, Treasurer, Member and Auditor.
- A member may exist without a login identity.
- One member should have at most one login identity.
- A user may have multiple roles.
- Members must not access another member's private contributions or assistance details unless explicitly authorized.
- Assistance approval and actual payout are separate operations.
- Normal assistance approval may require at least 50% of eligible committee members; emergency requests may require one approval. Verify the implemented policy and eligibility rules.
- A user must not approve their own payment submission where policy prohibits it.
- Pending or rejected payment submissions must not affect posted balances.
- Posted financial entries should be immutable; corrections should use reversal or adjustment entries.
- AED-to-INR settlement must not double-count contributions as new income.
- Audit history should be append-only and record actor, role at event time, action, entity, timestamp and relevant before/after values.
- Never store passwords, access tokens or secrets in audit records or logs.

---

# 2. Initial security findings to verify

These findings came from a preliminary review of publicly accessible source files. Re-check them against the current repository revision.

## SEC-001 — Default administrator password fallback

**Preliminary severity:** High  
**Initial status:** Confirmed pattern in reviewed code  
**Reported location:** `src/server/seed.ts`

The reviewed code used a fallback similar to:

```ts
const DEFAULT_ADMIN_PASSWORD =
  process.env.SEED_ADMIN_PASSWORD || 'admin@54321';
```

**Risk:** If the seed path executes while the environment variable is missing, an administrator account may be created with a predictable password. Exploitability depends on whether seeding runs, the account is created and the password remains active.

**Review:** Trace when seeding runs in development, test and production. Check whether startup seeding can overwrite an existing administrator password and whether credentials are logged.

**Recommended remediation:** Remove hardcoded password fallbacks; require a strong unique production bootstrap credential; fail provisioning if missing; force password reset on first login; prevent repeat startup from silently resetting an existing administrator password; add tests.

## SEC-002 — Hardcoded fallback owner email

**Preliminary severity:** High  
**Initial status:** Confirmed pattern in reviewed code  
**Reported location:** `src/server/seed.ts` and owner-provisioning logic

The reviewed code used a fallback similar to:

```ts
process.env.SEED_ADMIN_EMAIL ||
  'tmkuaewelfarecommunityadmin@gmail.com'
```

The reviewed Firebase authentication flow appeared to provision an initial owner when a verified Google email matched the configured owner identity. The owner provisioning path appeared to assign multiple roles.

**Risk:** A hardcoded fallback identity could receive privileged roles if used in deployment. Assigning every role to one identity increases the impact of account compromise and weakens separation of duties.

**Review:** Trace Firebase token verification, verified-email checks, email normalization, owner matching and role assignment. Determine whether the fallback is reachable in production and whether roles are reassigned on every login.

**Recommended remediation:** Require an explicit production owner identity; remove hardcoded fallback; use a controlled, audited bootstrap process; grant only required roles; test unverified/mismatched identities and repeated login.

## SEC-003 — Ephemeral session-secret fallback

**Preliminary severity:** High  
**Initial status:** Confirmed pattern in reviewed code  
**Reported location:** `src/server/crypto.ts`

The reviewed code generated a random secret at startup if `SESSION_SECRET` was missing or too short, using a pattern similar to:

```ts
const EPHEMERAL_SECRET =
  crypto.randomBytes(32).toString('hex');
```

**Risk:** Restarts can invalidate sessions, and multiple instances may reject each other's tokens. Production behavior becomes dependent on instance lifecycle and configuration mistakes.

**Recommended remediation:** Require a stable, high-entropy production secret; fail startup if missing/weak; store it in a managed secret store; document rotation; separate development/test behavior; add startup validation tests.

## SEC-004 — Password-reset flow needs end-to-end verification

**Preliminary severity:** Medium  
**Initial status:** Needs verification

The preliminary review found reset-token generation and storage of a token hash, but did not establish secure end-to-end delivery of the raw token to the verified recovery address. A dedicated rate limiter was not apparent in the reviewed endpoint.

**Review:** Trace request, token generation, storage, delivery, verification and consumption. Verify tokens are cryptographically random, single-use, short-lived and stored hashed. Check account-enumeration behavior, rate limits, email destination verification and session revocation.

**Recommended remediation:** Use a secure verified-email or identity-provider recovery flow; single-use expiring hashed tokens; rate-limit requests and attempts; avoid account enumeration; revoke existing sessions after reset; never log tokens.

## SEC-005 — Password change does not verify the current password

**Preliminary severity:** Medium  
**Initial status:** Reported in reviewed route; verify current code

The preliminary review found that the authenticated password-change endpoint accepted a new password without visibly requiring the existing password. Existing sessions were not visibly revoked.

**Risk:** A hijacked or unattended authenticated session may be used to change the password and retain access.

**Recommended remediation:** Require current-password verification for password accounts; require recent reauthentication for Google SSO accounts; revoke/rotate sessions after changes; enforce password policy; test wrong password, expired session and session revocation.

## SEC-006 — Process-local rate limiter

**Preliminary severity:** Medium  
**Initial status:** Confirmed pattern in reviewed code

The preliminary review found an in-memory JavaScript `Map` used for rate limiting.

**Risk:** Limits are not shared across instances and reset on restart. Distributed requests may bypass per-instance limits. Proxy/client-IP handling may also be incorrect.

**Recommended remediation:** Use a shared rate-limit store (for example Redis) for multi-instance production; configure trusted proxies explicitly; rate-limit login, password reset, token verification and sensitive writes; test burst traffic and multiple instances.

## SEC-007 — API authorization and IDOR review

**Preliminary severity:** High if confirmed  
**Initial status:** Not yet verified

Test whether:
- Member A can read Member B's profile or contributions.
- Member A can access another member's assistance request or attachments.
- Members can call Treasurer/Admin endpoints.
- A client can forge role, owner ID or member ID fields.
- Changing an entity ID in a URL or request body bypasses resource ownership checks.
- Revoked users can reuse old sessions.
- Multi-role authorization is enforced server-side, not merely by hiding frontend screens.

**Remediation if found:** Enforce server-side authorization on every protected route; derive identity and roles from verified server-side claims/database records; never trust client-supplied roles or ownership fields; perform resource-level checks; add positive and negative tests.

## SEC-008 — File-upload validation

**Preliminary severity:** Medium  
**Initial status:** Additional validation recommended

The preliminary review observed MIME-type and decoded-size checks. MIME type alone does not prove the uploaded bytes are the claimed file type.

**Review:** Inspect upload endpoints, storage paths, file signatures, size limits, parsing/decompression risks, filename handling, private storage, download authorization and response headers.

**Recommended remediation:** Validate file signatures with trusted parsers; generate storage names; store privately; authorize every download; set safe content type/disposition; test spoofed MIME, oversized/malformed files and unauthorized downloads.

## SEC-009 — CSRF, XSS, CORS and security headers

**Preliminary severity:** Medium  
**Initial status:** Not fully verified

Review authentication storage and cookie flags (`HttpOnly`, `Secure`, `SameSite`), CSRF protections for cookie-authenticated writes, CORS allowlists, credential handling, DOM XSS, unsafe `dangerouslySetInnerHTML`, Content Security Policy, HSTS, frame protections, open redirects and URL handling.

Do not add wildcard CORS or disable browser protections to work around integration issues.

## SEC-010 — Dependency vulnerability status

**Preliminary severity:** Unknown  
**Initial status:** Scanner not run

Identify the package manager and lockfile used by CI/deployment. Run its supported dependency audit. Review direct and transitive dependencies, production vs development dependencies, advisory ranges and abandoned packages. Do not blindly apply major upgrades without compatibility tests. Add dependency scanning to CI.

---

# 3. Code quality and architecture review

The preliminary review identified a large Express routes file (reported as more than 4,000 lines). Verify its current size and responsibilities.

Review:

| Area | Required review |
|---|---|
| API organization | Route registration, validation, business services and data access separation |
| TypeScript | `any`, unsafe casts and unchecked external input |
| Validation | Shared schemas for body, params and query strings |
| Error handling | Consistent errors, status codes and safe client messages |
| Database | Parameterized queries, constraints, transactions and connection lifecycle |
| Logging | Structured logs with secret and personal-data redaction |
| Configuration | Required environment validation at startup |
| Frontend | Centralized API client and safe auth state |
| State management | Avoid stale/duplicated financial state in browser |
| Testing | Unit, integration, authorization, E2E and concurrency coverage |
| CI/CD | Lint, type-check, tests, dependency and secret scanning |
| Docker | Non-root runtime, minimal image and no embedded secrets |

Possible target backend organization (adapt to existing conventions; do not mechanically refactor):

```text
src/
  server/
    app.ts
    routes/
      auth.routes.ts
      members.routes.ts
      contributions.routes.ts
      assistance.routes.ts
      approvals.routes.ts
      settlements.routes.ts
      ledger.routes.ts
      audit.routes.ts
    middleware/
      authentication.ts
      authorization.ts
      rate-limit.ts
      validation.ts
      error-handler.ts
    services/
    repositories/
    schemas/
```

First map existing dependencies and responsibilities. Then propose a staged refactor with tests.

---

# 4. Financial integrity review

Review these controls carefully:

1. Ledger entries and business-record status changes commit in one database transaction.
2. Every posted journal transaction has equal total debits and credits.
3. Retries and duplicate requests cannot create duplicate contributions, settlements or payouts.
4. Concurrent approvals/postings cannot bypass thresholds or create duplicate ledger entries.
5. Posted financial entries cannot be edited or deleted through normal application APIs.
6. Corrections use traceable reversal/adjustment entries.
7. Only permitted roles can initiate, approve, settle or reverse transactions.
8. Creator cannot approve their own transaction where policy prohibits it.
9. Approval eligibility snapshots are respected if eligibility is frozen at the start of an approval round.
10. AED-to-INR settlement does not count the same contribution as new income twice.
11. Authoritative money calculations use suitable database decimal/numeric types, not JavaScript floating-point arithmetic.
12. Audit events are committed atomically with the financial operation.

### Settlement calculation to verify

- `gross_inr = total_aed × inr_per_aed`
- Convert each fee to INR using its explicitly recorded currency.
- `net_inr = gross_inr − total_fees_inr`

Persist and verify the exchange rate, rate date/source, charge currency and amount, transaction reference and ledger entries. Confirm the FX gain/loss policy with the product owner or Treasurer; do not invent one.

---

# 5. Audit-log and privacy review

Verify that audit events contain:
- Event ID and timestamp
- Actor user ID
- Role snapshot at event time
- Action
- Entity type and ID
- Related transaction/reference ID
- Before/after values where appropriate
- Reason/comment where required
- Request correlation ID

Controls:
- Ordinary users cannot update/delete audit records.
- Audit records never contain passwords, reset tokens, access tokens or secrets.
- Historical role reports use role snapshots when required.
- Financial audit events are atomic with the financial operation.
- Access to audit reports is itself auditable.

---

# 6. Minimum security test plan

Implement tests using the project's existing test framework. Do not claim tests passed unless actually executed.

| Test ID | Scenario | Expected result |
|---|---|---|
| AUTH-001 | Valid login | Login succeeds |
| AUTH-002 | Invalid password | Generic authentication failure |
| AUTH-003 | Repeated login failures | Rate limit enforced |
| AUTH-004 | Production startup without session secret | Startup fails securely |
| AUTH-005 | Production seed without admin password | Provisioning fails securely |
| AUTH-006 | Unverified Firebase email attempts privileged provisioning | Rejected |
| AUTH-007 | Reset token reused | Rejected |
| AUTH-008 | Expired reset token | Rejected |
| AUTH-009 | Password change with wrong current password | Rejected |
| AUTH-010 | Password reset/change succeeds | Existing sessions invalidated |
| RBAC-001 | Member calls Treasurer endpoint | Forbidden |
| RBAC-002 | Member calls Admin endpoint | Forbidden |
| RBAC-003 | Member reads another member's contribution | Denied |
| RBAC-004 | Member downloads another member's attachment | Denied |
| RBAC-005 | Client submits forged role | Ignored/rejected |
| RBAC-006 | Revoked user reuses old session | Rejected |
| FILE-001 | Spoofed MIME upload | Rejected |
| FILE-002 | Oversized upload | Rejected |
| FILE-003 | Unauthorized private-file download | Denied |
| FILE-004 | Path-traversal filename | Safely handled/rejected |
| LEDGER-001 | Duplicate contribution with same idempotency key | One posting only |
| LEDGER-002 | Unbalanced journal | Rejected |
| LEDGER-003 | Concurrent duplicate posting | No duplicate posting |
| LEDGER-004 | Edit posted ledger entry | Rejected |
| LEDGER-005 | Correct posted entry | Reversal/adjustment recorded |
| LEDGER-006 | Settlement posted | No double-counting |
| APPROVAL-001 | Creator self-approves where prohibited | Rejected |
| APPROVAL-002 | Concurrent approvals reach threshold | One valid transition/posting |
| AUDIT-001 | User deletes audit event | Denied |
| AUDIT-002 | Financial operation succeeds | Corresponding audit event exists |
| AUDIT-003 | Financial operation rolls back | No misleading success event |
| AUDIT-004 | Audit output inspected | No secrets/tokens exposed |

---

# 7. Prioritized remediation plan

## P0 — Before production use

- [ ] Remove default administrator password fallback.
- [ ] Remove hardcoded owner email fallback.
- [ ] Require and validate stable production session secret.
- [ ] Verify owner provisioning and privileged role assignment.
- [ ] Confirm no secrets are committed or exposed in client bundles.
- [ ] Verify server-side authorization for all financial and member-data APIs.
- [ ] Verify ledger posting is atomic, balanced and idempotent.

## P1 — High-priority hardening

- [ ] Complete secure password-reset delivery and rate limiting.
- [ ] Require reauthentication for sensitive password changes.
- [ ] Revoke sessions after password reset/change.
- [ ] Use shared rate limiting in multi-instance production.
- [ ] Verify IDOR/resource-level authorization protections.
- [ ] Validate uploaded file content and private download authorization.
- [ ] Test concurrent approvals and financial posting.
- [ ] Review CSRF, XSS, CORS and security headers.

## P2 — Quality and operational improvements

- [ ] Refactor the large routes module into maintainable feature modules.
- [ ] Introduce shared request-validation schemas.
- [ ] Improve structured logging and secret redaction.
- [ ] Add dependency and secret scanning to CI.
- [ ] Add coverage thresholds for critical business logic.
- [ ] Review Docker hardening and production configuration.
- [ ] Document secret rotation, backup/restore and incident response.

---

# 8. Production-readiness acceptance criteria

Do not mark the application production-ready until applicable criteria are met:

- [ ] No default production credentials or hardcoded privileged identities.
- [ ] Required secrets are validated at startup and stored securely.
- [ ] Authentication and recovery flows pass automated security tests.
- [ ] Every protected API has server-side authorization tests.
- [ ] Members cannot access other members' private records or files.
- [ ] Financial posting is atomic, balanced, idempotent and concurrency-safe.
- [ ] Posted ledger entries cannot be edited/deleted through normal APIs.
- [ ] Audit records are protected and contain no secrets.
- [ ] Upload validation and private download authorization are tested.
- [ ] Dependency scan has been run and findings triaged.
- [ ] CI runs linting, type checking, tests and security checks.
- [ ] Backup and restore procedures have been tested.
- [ ] Production configuration and monitoring are documented.

---

# 9. Final instructions to Google AI Studio

Start by identifying the exact repository branch and commit. Map the repository and inspect each SEC finding.

For every finding, use one status:
- **Confirmed:** Direct code evidence and execution path establish the issue.
- **Likely:** Code strongly suggests the issue, but a runtime condition remains unverified.
- **Needs verification:** Relevant code path or deployment configuration is unavailable.
- **Not found:** Review did not identify the issue.
- **Fixed:** A reviewed patch resolves the issue and regression tests pass.

Do not report a finding as fixed merely because a change was proposed.

Conclude with:
1. The five most important risks.
2. Whether the current code is safe for production use and why.
3. Exact files to change first.
4. Regression tests required.
5. Remaining unknowns and evidence needed to close them.
6. A phased remediation plan that minimizes regression risk.

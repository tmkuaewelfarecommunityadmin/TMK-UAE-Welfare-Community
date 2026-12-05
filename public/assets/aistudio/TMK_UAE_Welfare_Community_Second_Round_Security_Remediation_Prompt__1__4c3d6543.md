# Google AI Studio Prompt: Second-Round Security Remediation

## Role

Act as a Principal Application Security Engineer, Senior Full-Stack
Architect, and DevSecOps Engineer. You are reviewing and improving the
existing **TMK UAE Welfare Community** application.

Repository:
https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community

Baseline patch to inspect: `78d434e3d169b116c7e0a7204310e2d92dbbd047`

Your task is to verify the current repository state and safely remediate
the remaining security findings listed below. Do not assume the findings
are still present: inspect the actual source code, deployment workflows,
package manifests, lockfiles, and tests first.

## Critical working rules

1.  **Preserve the existing architecture.** Do not migrate frameworks,
    databases, authentication providers, hosting platforms, or ORM just
    to address these findings.
2.  Make the smallest safe changes possible. Avoid broad refactoring,
    unrelated UI changes, or large rewrites.
3.  Do not weaken existing authentication, authorization, financial
    controls, audit logging, or validation.
4.  Never introduce hardcoded credentials, tokens, signing keys, webhook
    secrets, or production defaults.
5.  Do not print secrets in logs, test output, reports, screenshots, or
    generated files. Redact values.
6.  Never use production data or production credentials for tests. Use
    isolated disposable test resources.
7.  Do not claim a vulnerability is fixed until you have changed the
    code and added or updated a test that demonstrates the security
    property.
8.  If a finding is already fixed in the current branch, prove it with
    file paths, relevant code locations, and tests; do not make a
    duplicate change.
9.  Do not silently suppress audit, build, type-check, or test failures.
10. Before editing, inspect the complete relevant implementation and its
    callers. After editing, run the available checks and report their
    actual results. If a check cannot be run, state why.
11. Keep financial operations atomic and auditable. Never alter ledger
    semantics or historical records as part of unrelated security
    remediation.
12. Do not expose internal secrets or copy `.env` files into the report.
    Use `.env.example` only for documenting variable names and safe
    placeholders.

## Existing application context

The repository has been reported to use: - React, TypeScript, and Vite
for the frontend. - Express and Node.js for the API. - PostgreSQL with
Drizzle ORM. - Firebase authentication integration. - Vitest and
Playwright tests. - A GitHub Actions deployment workflow.

Verify this context from the actual checked-out code before relying on
it.

## Remediation tasks

### SEC-001 --- Make production dependency auditing a blocking CI gate

Inspect every workflow that installs dependencies, builds, tests, or
deploys the application.

A previously identified workflow command was:

``` yaml
- name: Production dependency vulnerability audit
  run: npm audit --omit=dev --audit-level=high || true
```

If this or an equivalent failure-suppressing pattern still exists:

-   Remove `|| true` and any equivalent mechanism that masks a failed
    security audit.
-   Ensure a high- or critical-severity production dependency finding
    causes the relevant CI job, and therefore deployment, to fail.
-   Confirm the audit runs against the same dependency graph and
    lockfile used by the deployment build.
-   Do not introduce a package-manager/lockfile mismatch. Determine
    whether the project uses npm, Bun, or another package manager by
    inspecting the repository and deployment configuration.
-   Use the package manager's reproducible/frozen lockfile installation
    command.
-   Do not automatically apply broad dependency upgrades. Propose and
    test targeted upgrades where needed.
-   Document any vulnerability that cannot be fixed immediately,
    including package, affected version, severity, exploitability
    context, and a time-bound mitigation plan.

Add or update a CI validation test where practical to ensure the audit
step is not configured to ignore failures.

### SEC-002 --- Remove predictable production administrator username defaults

Inspect first-run administrator provisioning, seed scripts, deployment
variables, and all production configuration paths.

A previously identified workflow expression was:

``` yaml
SEED_ADMIN_USERNAME: ${{ vars.SEED_ADMIN_USERNAME || 'admin' }}
```

If a predictable production fallback remains:

-   Remove it.
-   Require an explicitly configured administrator username for
    production bootstrap, or use a secure one-time bootstrap flow.
-   Validate required bootstrap configuration at startup/deployment
    time.
-   Ensure an unconfigured production environment fails safely rather
    than silently creating a predictable account.
-   Preserve a convenient but isolated test setup. Test credentials must
    be generated or configured only in disposable test environments.
-   Ensure first-run bootstrap cannot be claimed by an unauthenticated
    or unauthorized person.
-   Ensure bootstrap can run only once, is concurrency-safe, and cannot
    recreate an administrator after initialization.
-   Do not make public signup or public admin registration possible.

Add tests for missing configuration, successful one-time bootstrap,
repeated bootstrap, concurrent bootstrap attempts, and unauthorized
bootstrap attempts.

### SEC-003 --- Remove CI password fallbacks

A previously identified workflow expression was:

``` yaml
SEED_ADMIN_PASSWORD: ${{ secrets.CI_ADMIN_PASSWORD || 'CiEphemeralPass!99' }}
```

If a known fallback remains:

-   Remove the fallback.
-   Require a dedicated CI secret or generate a cryptographically
    random, short-lived password inside an isolated test job.
-   Prefer generated disposable credentials where they avoid storing a
    long-lived secret.
-   Never reuse production credentials in CI.
-   Ensure generated credentials are not printed, persisted in
    artifacts, or included in test reports.
-   Ensure the test environment is isolated and destroyed after use.
-   Fail clearly if a required secret is missing; do not fall back to a
    known password.

Add a workflow or script validation that detects known credential
fallbacks and accidental secret literals.

### SEC-004 --- Verify first-run administrator provisioning

Review the full authentication and bootstrap lifecycle, including
Firebase identity verification, server-side account creation, role
assignment, and database constraints.

Verify that:

-   Only a verified identity matching an explicitly configured bootstrap
    identity can initialize the first administrator.
-   Email comparison is normalized and exact; do not trust a
    client-supplied email or role.
-   Firebase ID tokens are verified server-side with the intended
    Firebase project/audience.
-   The server does not trust frontend role claims or arbitrary user
    metadata for privileged authorization.
-   Bootstrap is atomic and protected against race conditions.
-   The bootstrap endpoint/path is disabled permanently after
    initialization.
-   No default or hidden privileged identity can be created through a
    seed route, public API, or alternate code path.
-   Initial role assignment follows least privilege. Do not
    automatically assign every role unless the business explicitly
    requires it and the decision is documented.
-   Any recovery process is authenticated, audited, and cannot be
    initiated by an arbitrary user.

Add negative tests for forged identity claims, unverified email, wrong
Firebase project, unauthorized email, repeated initialization, and
concurrent initialization.

### SEC-005 --- Verify password-reset security end to end

Inspect the complete password-reset flow, including token generation,
persistence, delivery webhook/provider, reset endpoint, and session
lifecycle.

Verify and implement as necessary:

-   Cryptographically secure, high-entropy reset tokens.
-   Store only a cryptographic hash of the reset token.
-   Short, explicit expiry.
-   Single-use semantics enforced atomically in the database.
-   Invalidate the token after successful use.
-   Prevent token replay and concurrent reuse.
-   Do not reveal whether an email/account exists in public responses.
-   Rate-limit reset requests and token verification using a shared
    store appropriate to the deployment topology.
-   Protect webhook delivery with authentication/signature verification,
    replay protection, and strict destination validation.
-   Never put reset tokens in application logs, analytics, URLs that
    third parties can observe, or test artifacts.
-   Ensure email delivery failures do not expose the raw token or leave
    a usable token in an unsafe state.
-   Notify the account owner after a successful reset where appropriate.
-   Invalidate existing sessions or token versions after a successful
    reset.
-   Require a secure, verified recovery channel. Do not treat an
    arbitrary webhook URL or client-supplied email as proof of identity.

Add tests for expired, invalid, replayed, already-used,
concurrently-used, and rate-limited tokens; webhook authentication
failure; and successful reset/session invalidation.

### SEC-006 --- Verify session invalidation and lifecycle

Inspect the token/session implementation and every
authentication-sensitive operation.

Verify that:

-   Session signing uses a strong, stable secret in production and
    startup fails when it is missing or invalid.
-   Secrets are not regenerated on each production process start.
-   Multi-instance deployments can validate the same legitimate sessions
    safely.
-   Token versioning or equivalent revocation is checked on every
    authenticated request, not only at login.
-   Password changes, password resets, account disablement, and
    security-sensitive role changes revoke sessions according to policy.
-   Token expiry, issuer, audience, signature, and algorithm are
    validated.
-   The server rejects unsigned tokens, unexpected algorithms, malformed
    claims, and expired tokens.
-   Authentication cookies, if used, have appropriate Secure, HttpOnly,
    SameSite, path, and expiry attributes.
-   Tokens are not stored in localStorage or sessionStorage unless a
    documented threat analysis justifies it. Prefer the existing safer
    design if tokens are held in memory.
-   Role changes take effect promptly; stale token claims must not
    preserve revoked permissions.

Add tests proving old sessions are rejected after password reset/change,
account disablement, and role revocation.

### SEC-007 --- Verify rate limiting across instances

Inspect all rate limiters and deployment topology.

If rate limiting is process-local (for example, an in-memory `Map`) and
the application can run multiple instances or restart independently:

-   Use a shared atomic store (for example, Redis or an existing
    database-backed mechanism) suitable for the deployment.
-   Avoid introducing a new paid service unless necessary; assess
    whether the existing database-backed implementation is safe under
    concurrency and expected load.
-   Define limits separately for login, password reset, token
    verification, bootstrap, and sensitive financial actions.
-   Use safe keys that do not expose raw passwords or tokens.
-   Handle proxy headers and client IP extraction safely. Trust
    forwarded headers only from explicitly trusted proxies.
-   Return consistent, non-sensitive rate-limit responses.
-   Ensure rate limiting cannot be bypassed trivially by changing a
    client-controlled identity field.
-   Consider denial-of-service and storage-exhaustion risks in the
    shared limiter.

Add tests for threshold behavior, expiry, concurrent requests,
multi-instance/shared-store behavior where test infrastructure permits,
and trusted-proxy handling.

### SEC-008 --- Verify RBAC, object-level authorization, and IDOR protections

This is a critical requirement for a community fund application.

Inspect every API route and service handling: - Members and member
profiles. - Contributions and contribution attachments. - Assistance
requests and supporting documents. - Committee approvals and
rejections. - Treasury transactions and payouts. - AED/INR settlements
and exchange rates. - Expenses, refunds, reversals, and ledger
entries. - Audit logs and reports. - User accounts, roles, and
administrative settings.

For each endpoint, document: - Authentication requirement. - Allowed
role(s). - Object ownership or scope restriction. - Whether the action
is read-only or mutating. - Required approval or separation-of-duties
rule.

Enforce authorization on the server for every request. Do not rely on
hiding frontend controls.

Verify at minimum: - A Member can access only their own private
contribution and profile data, unless an explicitly approved business
rule grants broader access. - A member cannot access another member's
records by changing an ID, UUID, query parameter, or request body. -
Public assistance submission cannot read member data, financial data, or
other users' assistance requests. - Only authorized Committee Members
can approve/reject assistance requests. - A user cannot approve their
own payment or transaction where separation of duties applies. - Only
authorized Treasurer roles can post treasury settlements and payouts. -
Auditor access is read-only and cannot mutate financial records or audit
history. - Role assignment and removal are restricted to authorized
administrators. - Client-supplied `role`, `userId`, `memberId`,
`ownerId`, `createdBy`, `approvedBy`, and similar fields are never
trusted without server-side verification. - Denied requests do not leak
whether another user's record exists.

Create a route-by-route authorization matrix and automated negative
tests. Include horizontal privilege escalation and vertical privilege
escalation cases.

### SEC-009 --- Verify upload content and download safety

Inspect upload parsing, storage, metadata, and every download/preview
endpoint.

Verify that:

-   File extension, declared MIME type, and actual file signature are
    checked consistently.
-   The parser safely handles malformed, truncated, oversized, and
    polyglot files.
-   File size limits are enforced before expensive processing and also
    at the reverse proxy/platform boundary where applicable.
-   Filenames are normalized and never used directly as filesystem
    paths.
-   Files are stored outside executable/public web roots or in private
    object storage.
-   Downloads require authorization and re-check the parent record's
    access policy.
-   The server sets safe `Content-Disposition` and
    `X-Content-Type-Options: nosniff` headers.
-   SVG and HTML uploads are rejected or served in a safely isolated
    manner.
-   Malware scanning is considered for public uploads and sensitive
    attachments.
-   Temporary files are cleaned up after failure.
-   Uploads cannot overwrite another user's files or escape the storage
    directory.
-   File metadata and storage keys are not accepted blindly from the
    client.

Add tests for mismatched MIME/signature, path traversal filenames,
oversized files, malformed files, unauthorized downloads, and
cross-member attachment access.

### SEC-010 --- Review security headers, CORS, CSRF, and XSS

Inspect production middleware order and actual deployment behavior.

Verify: - Content Security Policy is restrictive and does not include
unsafe directives without documented justification. - CORS allows only
explicitly configured trusted origins; do not use wildcard origins with
credentials. - Origin/Referer checks are not treated as the only CSRF
defense. - If cookies authenticate requests, implement appropriate CSRF
protections. - If bearer tokens authenticate requests, verify that token
handling and CORS configuration do not expose them. - User-generated
text is rendered as text, not unsanitized HTML. - Dangerous HTML
rendering APIs and third-party rich-text components are reviewed. -
Security headers are applied to API and frontend responses in
production. - Error responses do not reveal stack traces, SQL, internal
paths, secrets, or sensitive account details.

Add tests for disallowed origins, missing/invalid CSRF tokens where
applicable, reflected/stored XSS payload handling, and production header
values.

## Financial integrity regression checks

Do not change accounting behavior unless a verified defect is found. Add
or retain tests proving:

1.  Posted ledger entries are immutable; corrections use
    reversal/adjustment entries.
2.  Every journal entry balances (debits equal credits).
3.  Contribution submission does not affect balances until approved and
    posted.
4.  Duplicate submissions cannot create duplicate postings.
5.  Approval and posting operations are atomic.
6.  Concurrent approvals cannot exceed or bypass approval thresholds.
7.  A user cannot approve their own transaction where prohibited.
8.  AED-to-INR settlement is not counted as new contribution income.
9.  AED and INR balances remain separately represented.
10. Charges retain their currency and conversion calculation evidence.
11. Reversals and refunds are auditable.
12. Audit events and ledger posting are committed atomically where
    required.
13. Ordinary users and administrators cannot edit or delete historical
    audit events through application APIs.

## Code quality requirements

-   Keep route handlers focused; use existing project conventions for
    route/service/schema separation.
-   Prefer shared schema validation (for example, the project's existing
    validation library) over inconsistent hand-written validation.
-   Use parameterized queries/Drizzle safely; never concatenate
    untrusted values into SQL.
-   Handle errors consistently without leaking internal details.
-   Use explicit TypeScript types; avoid introducing `any` or unsafe
    casts to bypass errors.
-   Avoid unnecessary dependencies.
-   Avoid unrelated refactors, especially in financial posting code.
-   Preserve accessibility and existing English/Tamil UI behavior.
-   Do not change business rules without documenting the reason and
    obtaining confirmation.

## Required execution workflow

### Phase A --- Inspect before editing

1.  Confirm the current branch and commit.
2.  Inspect the commit diff from the stated baseline and current working
    tree.
3.  Inspect relevant workflows, package manifests, lockfiles,
    authentication modules, middleware, routes, database
    schema/migrations, upload/download code, and tests.
4.  Search for:
    -   `|| true`, `continue-on-error`, `allow_failure`, and ignored
        command exit codes in security/build/test steps.
    -   Known credential strings and fallback expressions.
    -   Hardcoded secrets and weak secret defaults.
    -   In-memory rate limiters.
    -   Authorization checks based only on frontend state or
        client-supplied roles/IDs.
    -   Unsafe HTML rendering and file path construction.
5.  Create a finding register with `Confirmed`, `Not Reproduced`, or
    `Needs Manual Verification`.

### Phase B --- Implement

1.  Fix only confirmed findings from this prompt.
2.  Add regression tests alongside each fix.
3.  Keep changes focused and reviewable.
4.  Update `.env.example` with variable names and safe descriptions
    only; never add real values.
5.  Update deployment documentation with required configuration and
    bootstrap steps.

### Phase C --- Verify

Run the repository's actual scripts for: - Formatting/linting. -
TypeScript type checking. - Unit tests. - Integration tests, if
configured. - Playwright/E2E tests, if configured. - Production build. -
Dependency audit using the project's actual package manager and
lockfile. - Secret scanning, if available. - Static security analysis,
if available.

Do not report a check as passed unless it was executed and its exit
status was observed. Include command, result, and any relevant
limitation.

### Phase D --- Final report

Create `SECOND_ROUND_SECURITY_REMEDIATION_REPORT.md` containing:

1.  Commit and branch reviewed.
2.  Executive summary.
3.  Findings table with ID, severity, status, file path, line reference,
    and evidence.
4.  Before/after explanation for every code change.
5.  Tests added and exact test results.
6.  CI workflow changes.
7.  Remaining risks and manual verification items.
8.  Deployment configuration changes required.
9.  Rollback considerations.
10. Production-readiness verdict: `Not Ready`,
    `Ready After Manual Checks`, or `Ready`.

Use these statuses: - `Fixed and tested` - `Already fixed — verified` -
`Partially fixed` - `Open` - `Not applicable` -
`Needs manual verification`

For each finding, distinguish: - Confirmed vulnerability. -
Defense-in-depth improvement. - Maintainability issue. -
Operational/configuration risk.

## Acceptance criteria

Do not mark the work complete unless all applicable criteria are met:

-   No predictable production administrator username/password/email
    fallback.
-   No hardcoded CI password fallback.
-   Production session secret is mandatory, stable, strong, and never
    logged.
-   Dependency audit failure blocks deployment.
-   Package manager and lockfile are consistent and reproducible.
-   First-run administrator provisioning is one-time, atomic, and
    restricted to the intended verified identity.
-   Password reset is delivered through a verified channel, single-use,
    expiring, rate-limited, and revokes prior sessions.
-   Session revocation is enforced on authenticated requests.
-   Rate limiting works across the actual deployment topology.
-   API authorization and object ownership are enforced server-side.
-   Upload and download paths enforce content validation and
    authorization.
-   Security headers, CORS, CSRF (where applicable), and XSS protections
    are verified.
-   Financial integrity and audit-history regression tests pass.
-   Typecheck, tests, and production build pass.
-   The final report clearly lists anything not tested or not resolved.

## Final instruction

Start by inspecting the repository at the current target branch and the
exact baseline commit. Then produce a concise inspection summary and
implement the confirmed fixes. Do not stop after generating
recommendations: make the code changes if repository editing is
available. If you cannot edit the repository directly, produce a
patch/diff and exact application instructions. Never claim that code has
been changed or tests have passed unless that actually happened.

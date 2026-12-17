# Penetration Testing Assessment & Remediation Prompt

## TMK UAE Welfare Community Fund

**Target repository:**
https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community\
**Branch to inspect:** `main`\
**Assessment date:** 17 December 2026\
**Target platform:** React 19 + TypeScript + Vite SPA, Express/Node.js
API, PostgreSQL/Drizzle, Firebase Authentication, GitHub Actions, Cloud
Run and Cloud SQL.\
**Purpose:** Use this document as the instructions and acceptance
criteria for Google AI Studio to perform a deeper, evidence-based
security review, create a safe penetration-testing plan, and remediate
confirmed findings.

------------------------------------------------------------------------

# 1. Instructions to Google AI Studio

Act as a senior application-security engineer and authorized penetration
tester specializing in web applications, REST APIs, cloud deployments,
identity, and financial systems.

You are reviewing the existing TMK UAE Welfare Community Fund
application. The application contains sensitive member information,
assistance requests, attachments, contribution/payment data, treasury
records, and financial audit history.

**Do not assume that prior security reports prove the current source
code is secure.** Inspect the actual checked-out workspace and current
`main` branch files. Existing reports are historical evidence and may be
stale or inconsistent.

## Mandatory operating rules

1.  Start with **Phase 0: read-only inspection**. Do not modify source
    code, database data, secrets, Cloud Run, Cloud SQL, Firebase, IAM,
    buckets, or GitHub settings during this phase.
2.  Do not run destructive, disruptive, high-volume, or
    denial-of-service tests.
3.  Do not test against production. Use an isolated staging environment
    with synthetic data and explicit authorization.
4.  Do not access, enumerate, download, or expose real member records,
    credentials, tokens, or private attachments.
5.  Never print secrets, tokens, session cookies, personal data, or full
    sensitive request/response bodies in reports or logs.
6.  Do not create a vulnerability by weakening authentication,
    authorization, validation, TLS, or security headers.
7.  Before changing code, present findings with evidence, severity,
    exploit preconditions, impact, proposed fix, affected files,
    regression tests, and migration/rollback impact.
8.  Make changes only after approval. Implement one logical remediation
    group at a time.
9.  Preserve the existing architecture and business workflows. Do not
    migrate frameworks, databases, authentication providers, or hosting
    platforms unless a confirmed security requirement cannot be met
    otherwise.
10. Do not claim that a penetration test was executed if only
    source-code inspection or mocked tests were performed. Clearly label
    results as **code review**, **automated test**, **staging
    verification**, or **external penetration test**.
11. Do not invent line numbers, test results, cloud configuration, IAM
    policies, or vulnerabilities. Cite exact file paths, symbols, and
    line ranges from the current workspace.
12. If an issue cannot be verified without cloud-console access, mark it
    **Not verified -- operational evidence required** and provide the
    exact safe verification steps.

# 2. Known repository context and prior findings to revalidate

The repository currently contains security-related documents
including: - `SECURITY_AUDIT_REPORT.md` - `SECURITY_TEST_PLAN.md` -
`SECOND_ROUND_SECURITY_REMEDIATION_REPORT.md` -
`CODE_QUALITY_REPORT.md` - `REMEDIATION_PLAN.md`

Prior reports describe controls such as: - Scrypt password hashing and
Firebase ID-token verification. - Session JWT validation, `tokenVersion`
revocation and privileged SSO requirements. - PostgreSQL-backed rate
limiting. - Server-side role checks and member-scoped data access. -
Upload magic-byte checks and attachment authorization. - CSRF/Origin
protections and security headers. - Double-entry ledger validation,
idempotency and transaction row locks. - Append-only audit logging and
sensitive-field redaction.

Prior reports also recorded or recommended: - Completing real Firebase
SSO staging tests for member-only read restrictions and assistance
self-vote prevention. - Database-level protection against audit-log
updates/deletes. - Restricting bootstrap account roles and enforcing
separation of duties. - Dependency/lockfile hygiene and blocking
dependency-audit failures. - Additional concurrency testing for
approvals, payouts and reversals.

**Important repository consistency check:** The GitHub `main` listing
has shown both `bun.lock` and `package-lock.json`, while earlier audit
documents describe different lockfile states. Determine which lockfiles
actually exist in the checked-out workspace and which package manager CI
and Docker use. Do not trust stale report statements.

The prior reports' test counts and pass claims are not independent proof
of current security. Re-run relevant tests and identify exact coverage
gaps.

# 3. Application security objectives and business rules

Treat the following as security requirements, and confirm the
implementation against the actual code:

## Identity and roles

-   No public self-registration.
-   Admin-controlled member/user provisioning.
-   Roles include Admin, Committee Member, Treasurer, Member and
    Auditor.
-   A user may have multiple roles; a member may exist without a login.
-   Client-supplied role names, member IDs, owner IDs or privilege flags
    must never grant authority.
-   Privileged actions require the intended strong authentication/SSO
    policy.
-   Disabling a user, changing roles, changing username, password reset
    or credential change must invalidate applicable existing
    sessions/tokens.

## Member privacy

-   Members must only access their own private member, contribution,
    payment-submission and attachment data, except explicitly authorized
    privileged roles.
-   A non-member/public visitor must not access member lists, balances,
    contributions, payment details, beneficiary identity, committee
    votes, treasury data or audit records.
-   Public assistance submission and status tracking must expose only
    the minimum intended fields.
-   Public tracking tokens must be unguessable, stored safely, compared
    safely, rate-limited, and must not reveal whether arbitrary requests
    exist.

## Financial controls

-   A member cannot approve their own payment submission.
-   A requester/creator cannot vote on their own assistance request.
-   Approval and payout are separate operations.
-   Emergency assistance requires the configured emergency approval
    rule; normal assistance uses the configured committee threshold and
    eligible-voter snapshot.
-   Treasurer-only settlement/payout actions must be enforced
    server-side.
-   Posted ledger entries are immutable; corrections use
    reversal/adjustment entries.
-   Duplicate/replayed requests must not create duplicate financial
    transactions.
-   Concurrent approvals, payouts, reversals and settlements must not
    bypass thresholds or double-spend balances.

## Data and attachments

-   Attachments are private and authorization is checked on every
    download.
-   File names, MIME types, signatures, size, object keys and storage
    metadata are untrusted input.
-   If Cloud Storage is implemented, no bucket/object should be public
    by default; the server must authorize before issuing short-lived
    signed URLs.
-   Do not leak attachment existence, storage keys, signed URLs or file
    metadata to unauthorized callers.

# 4. Penetration-testing scope and threat model

Assess the following attack surfaces in the current implementation.

## A. Authentication and account lifecycle

Inspect: - Login, logout, setup-admin/bootstrap, Firebase SSO, account
linking and token verification. - Firebase project `aud`/`iss`, token
revocation, email verification, provider constraints and UID linking. -
Password reset token generation, storage, expiry, single use, delivery,
replay and concurrent redemption. - Session JWT algorithm allowlist,
issuer, audience, expiry, `jti`, signing secret, `tokenVersion`, key
rotation and replica consistency. - Session invalidation after role
change, account disablement, username change, password change/reset and
SSO revocation. - Login and recovery enumeration, brute-force
protections and timing differences. - Recent reauthentication for
sensitive operations. - Bootstrap race conditions and setup endpoint
exposure after first admin is provisioned.

Required tests: - Tampered, expired, wrong-audience, wrong-issuer,
wrong-algorithm, missing-claim and revoked tokens are rejected. -
Unverified Firebase email cannot link an account. - A Firebase UID
already linked to a different account cannot be rebound. - Password
reset token is single-use under concurrent redemption. - Old sessions
fail after password/role/account state changes. - Public bootstrap
cannot be reclaimed after initialization. - Error responses do not
disclose account existence.

## B. Authorization, RBAC, IDOR and object-level access

Build a complete API endpoint inventory from the current router. For
every route record: - HTTP method and path. - Authentication
middleware. - Role/SSO middleware. - Object ownership/member scope. -
Input validation. - State-changing side effects. - Audit event. - Rate
limit. - Tests covering allowed and denied cases.

Test horizontal privilege escalation: - Member A changes a
URL/body/query ID to Member B's member, payment, due, attachment,
request, contribution, transaction, settlement or audit resource. -
Member A attempts to access another member's data through list filters,
export endpoints, nested routes, search, dashboards and aggregate
endpoints. - A user with multiple roles receives only the combined
privileges intentionally assigned to those roles. - A disabled user or
stale session cannot use a previously authorized route.

Test vertical privilege escalation: - Member attempts committee,
treasurer, auditor and admin routes. - Committee attempts
treasurer/admin-only actions. - Treasurer attempts admin/user/role
management. - Auditor attempts all write operations. -
Password-authenticated account attempts privileged SSO-gated
operations. - Client tampers with `roles`, `roleCodes`, `memberId`,
`createdBy`, `approvedBy`, `isAdmin`, `status`, ownership fields or
approval counts.

Use a role/action matrix and test both positive and negative cases. Do
not rely only on middleware unit tests; add route-level tests against
the actual Express router and database.

## C. Assistance workflow and approval abuse

Test: - Self-voting by requester, creator, beneficiary or linked
account. - Duplicate votes, repeated votes, vote updates and replay. -
Concurrent requests that attempt to cross the approval threshold
incorrectly. - Changes to committee membership after the eligible voter
snapshot is created. - Ineligible, disabled, removed or newly added
committee members voting on an existing round. - Emergency approval
threshold bypass. - Normal threshold rounding
(`ceil(eligible voters * 0.5)`) and zero-voter/one-voter edge cases. -
Duplicate payout, payout before approval, payout after
cancellation/rejection, and payout amount tampering. - Race between
rejection and approval/payout. - Audit event atomicity if a database
transaction rolls back.

## D. Payments, treasury, ledger and financial integrity

Test: - Duplicate payment submission and duplicate approval. -
Idempotency key reuse with a different payload. - Concurrent
payout/reversal/settlement requests. - Negative, zero, excessively
large, fractional precision, exponent notation, NaN/Infinity and
currency mismatch values. - AED/INR exchange-rate tampering, rounding
boundaries and charges in either currency. - Settlement double-counting
or treating FX conversion as new contribution income. - Reversal of a
reversal, duplicate reversal and partial reversal. - Ledger imbalance,
missing account, wrong account type and negative balance. - Unauthorized
export/download of financial data. - Whether all business mutations and
corresponding audit records commit or roll back atomically.

Use disposable test accounts and synthetic balances only. Include
database concurrency tests with parallel requests and assert exactly one
valid financial effect.

## E. Attachments and file upload/download

Inspect all upload surfaces: payment proof, assistance documents, voice
notes, avatar, site/landing images and any other file input.

Test safely: - MIME spoofing, signature mismatch, malformed/truncated
files and polyglot files. - Oversized body, Base64 expansion,
decompression bombs if archive formats exist, filename traversal,
CR/LF/header injection and Unicode normalization. - SVG/HTML/JavaScript
uploads, embedded scripts and active content. - Content-Disposition
filename sanitization and safe content type. - Unauthorized download,
cross-member download, ID enumeration and signed URL leakage. - Cache
headers, `nosniff`, CSP sandbox and `Content-Disposition`. - Upload
orphaning when DB write fails; DB metadata left behind when object
upload fails. - Object overwrite/collision, path traversal in object
keys and cross-environment bucket confusion. - Signed URL TTL, method
restriction, content type and object scope. - Whether service account
permissions are limited to required bucket/object operations.

Do not upload malware to production. Use harmless synthetic test
fixtures in isolated staging.

## F. API abuse and input validation

Inspect every API input: - JSON body, query, route parameters, headers,
cookies and multipart payloads. - Schema validation, unknown-field
rejection, type coercion and numeric/date parsing. - SQL injection
risks, raw SQL interpolation and unsafe dynamic ordering/column names. -
NoSQL injection is not relevant unless a NoSQL dependency is actually
used; do not invent it. - ReDoS, expensive regex, oversized arrays,
deeply nested JSON, pagination abuse and large exports. - Mass
assignment and property pollution. - Error handling that leaks stack
traces, SQL errors, filesystem paths or environment data. - API methods
not expected by the route and method override behavior. - Consistent
response limits and pagination caps.

Confirm Drizzle parameterization for user values and separately review
any raw SQL. Parameterized SQL does not protect unsafe dynamic SQL
identifiers or arbitrary SQL fragments.

## G. CSRF, CORS, XSS, browser and PWA security

Inspect: - Whether auth is bearer-token-only or uses cookies; assess
CSRF based on the actual credential transport. - Origin and Referer
validation, Fetch Metadata headers, CORS allowlist and preflight
behavior. - CSP directives, nonce/hash strategy, `frame-ancestors`,
`form-action`, `base-uri`, `object-src`, `connect-src`, Firebase domains
and development-only exceptions. - DOM sinks, unsafe HTML, URL handling,
Markdown rendering and user-controlled links. - Stored/reflected/DOM XSS
in member names, street names, comments, assistance reasons, filenames,
settings and audit content. - Service worker/PWA caching of
authenticated API responses, private pages, attachments and
user-specific data. - Browser storage of auth tokens and secrets. -
Logout and account switching cache cleanup. - Clickjacking, MIME
sniffing, referrer leakage and open redirects.

Do not add `unsafe-inline` or `unsafe-eval` to CSP merely to make the UI
work. If a CSP exception is needed, document the exact code path and
safer alternative.

## H. Rate limiting, abuse and availability

Review limits for: - Login, setup, forgot/reset password and SSO
callbacks. - Public assistance submissions and status checks. -
Upload/download and attachment signing. - Member search, exports, audit
queries and reports. - Votes, payment submissions/approvals, payouts,
reversals and settlements. - Expensive dashboard and aggregation APIs.

Verify distributed limits work across multiple Cloud Run instances.
Check trusted proxy configuration and whether attacker-controlled
forwarding headers can bypass IP controls. Confirm database failures do
not silently disable critical rate limits without bounded fallback and
alerting.

Do not run DoS or stress testing against production. Use bounded load
tests in staging only.

## I. Secrets, cloud IAM and deployment security

Inspect repository and deployment artifacts: - `.env*`, Git history if
available, CI logs/artifacts, Docker layers, source maps and generated
bundles for secrets. - Firebase service account credentials and private
keys. - Cloud Run runtime service account and its roles. - Cloud
Build/deploy service account and separation from runtime identity. -
Secret Manager usage and secret version pinning/rotation. - Cloud SQL
connection mode, network exposure, authorized networks, TLS and least
privilege DB user. - Cloud Storage public access prevention, uniform
bucket-level access, IAM, retention/versioning and signed URL
generation. - Cloud Run ingress, authentication, unauthenticated
invocation, min/max instances and environment separation. - GitHub
Actions `permissions`, OIDC/WIF, long-lived service-account keys, pinned
third-party actions, branch protection and environment approvals. -
Container base image pinning, non-root user, package install
reproducibility, image scanning and artifact provenance. - Whether
migration/deployment job has excessive permissions or can be triggered
from untrusted pull requests.

Do not infer cloud IAM or bucket settings from source code. Mark them
unverified until inspected in the actual GCP project.

## J. Dependency and software supply chain

-   Identify the single authoritative package manager and lockfile.
-   The repository listing has shown both `bun.lock` and
    `package-lock.json`; resolve this intentionally.
-   Verify CI and Docker use the same package manager and lockfile.
-   Run `npm ci` (or the chosen package manager's immutable/frozen
    install) from a clean environment.
-   Run production and full dependency audits, distinguish
    direct/transitive and production/dev dependencies, and map
    advisories to reachable code.
-   Ensure high/critical audit failures block release; no `|| true`,
    `continue-on-error`, or masked exit status.
-   Review `overrides` for compatibility and whether they actually
    resolve vulnerable versions.
-   Add or verify secret scanning, CodeQL/SAST, dependency review, SBOM
    generation and container scanning.
-   Pin GitHub Actions to immutable commit SHAs where practical.
-   Avoid automatically upgrading all dependencies without compatibility
    tests.

## K. Logging, audit and privacy

-   Verify passwords, reset tokens, Firebase ID tokens, Authorization
    headers, session cookies, signed URLs, file contents and personal
    data are never logged.
-   Ensure request IDs are validated/generated and propagated safely.
-   Ensure audit log entries are append-only at application and database
    privilege levels.
-   Restrict audit exports, redact secrets and neutralize spreadsheet
    formula injection.
-   Verify audit read/export actions are themselves auditable.
-   Ensure audit role snapshots represent the role at event time.
-   Confirm access to audit data is limited and retention is defined.
-   Avoid putting sensitive PII in URLs, query strings, analytics or
    exception messages.

# 5. Priority findings to validate first

Use these as hypotheses, not confirmed current vulnerabilities:

  -----------------------------------------------------------------------------------------------
  ID                Priority          Area                  Required validation
  ----------------- ----------------- --------------------- -------------------------------------
  PT-001            Critical          Horizontal/vertical   Full route-by-route role and
                                      authorization         ownership matrix; route-level
                                                            negative tests

  PT-002            Critical          Financial transaction Parallel
                                      abuse                 approval/payout/reversal/settlement
                                                            and replay/idempotency tests

  PT-003            High              SSO/account           Real Firebase staging tokens,
                                      linking/session       revoked-token behavior, account-link
                                      revocation            collision and stale-session tests

  PT-004            High              Assistance self-vote  Full SSO-backed integration tests
                                      and threshold rules   including concurrent and
                                                            membership-snapshot edge cases

  PT-005            High              Attachment            Cross-member IDOR, public object
                                      confidentiality       access, signed URL leakage/TTL and
                                                            storage IAM verification

  PT-006            High              Cloud/GitHub IAM and  Verify actual GCP IAM, Cloud Run
                                      secret exposure       ingress, SQL exposure, bucket
                                                            policies, Secret Manager and CI
                                                            identity

  PT-007            High              Public endpoint abuse Rate-limit bypass, enumeration,
                                                            tracking-token entropy and bounded
                                                            abuse tests

  PT-008            High              PWA/browser data      Service-worker cache and
                                      leakage               logout/account-switch tests for
                                                            private API data

  PT-009            Medium            Dependency/lockfile   Resolve dual lockfiles, clean
                                      integrity             reproducible build, audit gate and
                                                            action pinning

  PT-010            Medium            Audit immutability    Database-level privilege test proving
                                                            application DB identity cannot
                                                            update/delete audit rows

  PT-011            Medium            Bootstrap and role    Verify one-time setup and separate
                                      concentration         admin/committee/treasurer/auditor
                                                            accounts in staging

  PT-012            Medium            CSP/CORS/CSRF/XSS     Browser-based tests against actual
                                                            deployed staging origin and
                                                            production-equivalent headers
  -----------------------------------------------------------------------------------------------

Severity must be based on demonstrated impact, exploitability, privilege
required, data sensitivity and affected users. Do not mark every
theoretical issue High.

# 6. Required test design

Create a test matrix with columns:

`Test ID | Threat | Role/Precondition | Request/Action | Expected Result | Actual Result | Evidence | Severity | Status`

At minimum, create synthetic identities: - Anonymous visitor. - Member A
and Member B. - Committee Member A and Committee Member B. -
Treasurer. - Auditor. - Admin. - Disabled account. -
Password-authenticated privileged account. - SSO-authenticated
privileged account.

Create synthetic records owned by Member A and Member B. Use distinct
random IDs and clearly fake names. Ensure tests clean up their own data.

For each endpoint, test: 1. Anonymous request. 2. Authenticated member
with own resource. 3. Authenticated member with another member's
resource. 4. Wrong privileged role. 5. Correct role but wrong
authentication method, if SSO is required. 6. Disabled user/stale token.
7. Malformed/unknown fields and invalid identifiers. 8.
Duplicate/replayed request for state-changing operations.

Tests must assert both status code and absence of sensitive data in the
response.

# 7. Tooling and safe execution suggestions

Use tools already present in the project where possible: - Vitest for
unit/security tests. - Playwright for browser and route-level
integration tests. - PostgreSQL test database for transaction, lock and
IDOR tests. - `npm audit` or the actual selected package manager's audit
command. - GitHub CodeQL or equivalent SAST if available. - Secret
scanning and dependency review. - Container image scanning in CI. -
OWASP ZAP baseline/passive scan against isolated staging only, with
explicit scope and no active destructive rules. - Manual review of GCP
IAM and Firebase console configuration.

Do not add expensive paid products or infrastructure by default.
Recommend no-cost or low-cost controls first.

# 8. Required deliverables

Produce the following files in the repository (or provide complete
contents for them):

1.  `PENETRATION_TEST_ASSESSMENT.md`
    -   Executive summary and risk posture.
    -   Exact branch/commit and date reviewed.
    -   Scope, exclusions and limitations.
    -   Findings with severity, evidence, affected code, exploit
        preconditions, impact, remediation and status.
    -   Clear distinction between verified vulnerabilities,
        defense-in-depth gaps and items requiring cloud-console
        verification.
    -   No claim of external penetration testing unless actually
        performed by an authorized tester.
2.  `PENETRATION_TEST_MATRIX.md`
    -   Endpoint/role/object ownership matrix.
    -   Test IDs, test cases, expected results and actual outcomes.
    -   Explicit gaps in test coverage.
3.  `PENETRATION_TEST_REMEDIATION_PROMPT.md`
    -   Prioritized remediation tasks suitable for implementation.
    -   Acceptance criteria and regression tests.
    -   Rollback/migration notes.
    -   No unrelated refactoring.
4.  `GCP_SECURITY_CONFIGURATION_CHECKLIST.md`
    -   Cloud Run, Cloud SQL, Cloud Storage, IAM, Secret Manager,
        Firebase and GitHub Actions checklist.
    -   Mark every item `Verified`, `Failed`, or `Not verified`.
    -   Provide safe console/CLI verification instructions without
        exposing secrets.

# 9. Remediation workflow

## Phase 0 -- Read-only baseline

-   Confirm current branch and commit SHA.
-   List all source files, routes, middleware, schemas, tests and
    workflows.
-   Read all existing security reports and compare them against current
    source.
-   Identify stale/contradictory claims.
-   Generate endpoint inventory and role matrix.
-   Run only non-destructive baseline tests and report exact
    commands/results.
-   Do not modify files.

## Phase 1 -- Confirmed critical/high issues

Prioritize: 1. Authentication/session/account-linking defects. 2.
Cross-member IDOR and role escalation. 3. Unauthorized financial actions
and transaction race conditions. 4. Attachment/object authorization and
storage exposure. 5. Bootstrap takeover and secret leakage. 6. Public
endpoint abuse with practical data exposure or financial impact.

For each issue, propose a minimal patch and regression test. Wait for
approval before implementation.

## Phase 2 -- Medium and defense-in-depth

Address: - Rate-limit coverage and fail-safe behavior. -
CSP/CORS/CSRF/XSS gaps. - PWA caching/privacy. - Database audit
immutability. - Cloud IAM and deployment least privilege. -
Dependency/lockfile and CI supply-chain controls. - Logging and privacy.

## Phase 3 -- Verification

-   Run typecheck/lint, unit tests, integration tests, Playwright E2E
    and build.
-   Run dependency audit and verify CI blocks on high/critical
    advisories.
-   Execute bounded staging-only security tests.
-   Verify actual GCP configuration separately.
-   Provide before/after evidence and list remaining risks.
-   Confirm rollback procedure.

# 10. Release acceptance criteria

Do not recommend production release until all are true:

-   No unresolved Critical or High findings in tested application scope.
-   Every API route has documented authentication, authorization and
    object-level ownership rules.
-   Member A cannot access Member B's private records, files, payments,
    assistance or balances.
-   Wrong roles and wrong auth methods are denied server-side.
-   Disabled users and revoked/stale tokens cannot continue privileged
    access.
-   No self-approval/self-voting or threshold bypass.
-   Concurrent/replayed financial operations cannot duplicate or corrupt
    ledger effects.
-   Posted ledger transactions remain balanced and immutable;
    corrections use reversals.
-   Unauthorized callers cannot download attachments or access public
    bucket objects.
-   Public tracking endpoints do not reveal PII or request existence.
-   Rate limits are effective across Cloud Run instances.
-   No secrets or sensitive tokens appear in source, bundles, logs,
    reports or CI artifacts.
-   Dependency audit failures are not masked; clean installs are
    reproducible.
-   Database audit-log update/delete is denied to the runtime DB
    identity, or a documented compensating control is approved.
-   GCP IAM, Cloud Run ingress, Cloud SQL exposure, Storage bucket
    access and Secret Manager configuration are verified.
-   Security tests run in CI and block deployment on failures.
-   All remaining Medium/Low risks are documented with owner and
    mitigation.

# 11. Final response format required from Google AI Studio

At the end, provide: 1. **Overall risk rating**: Critical / High /
Moderate / Low, with rationale. 2. **Top 10 findings**, sorted by risk.
3. **Confirmed vulnerabilities vs unverified risks**. 4. **Files and
exact code locations affected**. 5. **Exploit scenario** described
safely, without targeting real users or production. 6. **Fix
recommendation** and why it is minimal. 7. **Tests added or missing**.
8. **Commands executed and actual results**. 9. **Cloud-console checks
still required**. 10. **Production release decision**: Block /
Conditional / Ready, with explicit blockers. 11. **No false assurance**:
state clearly that a code review and automated test suite are not a
substitute for an independent professional penetration test.

Start now with **Phase 0 only**. Do not change code until the read-only
assessment and remediation plan are presented and approved.

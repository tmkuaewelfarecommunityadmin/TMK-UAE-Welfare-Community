# Third-Round Security Review & Google AI Studio Prompt

## TMK UAE Welfare Community Fund

Repository:
https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community\
Review target: current checked-out `main` branch and exact commit SHA\
Date: 19 December 2026

## Role and rules

Act as a senior application security engineer and authorized penetration
tester. Review the existing welfare fund app for vulnerabilities
remaining after previous AI-assisted remediation. Prioritize actual
exploitability, proof, regression risk and operational controls.

**Start with Phase 0 read-only inspection.** Do not edit code, modify
database data, change cloud resources/IAM/secrets, deploy, or run
intrusive tests until the assessment is presented and approved. Use
synthetic data and isolated staging only. No production exploitation,
member-data access, destructive tests, malware uploads or unbounded load
testing.

Read prior security audit, remediation, test-plan and code-quality
reports, then independently verify their claims against current source
and tests. Do not invent vulnerabilities, source locations, cloud
configuration or test results. Clearly distinguish Confirmed, Suspected,
Not verified and False positive. Report exact branch/commit. Never claim
an external penetration test was performed if it was not.

## 1. Revalidate prior remediation

Compare current source to previous reports. Identify implemented
controls, incomplete/bypassable controls, documentation-only controls,
tests that don't prove the security property, regressions, new attack
surfaces and fixes claimed without sufficient evidence. Cite exact
files, routes/functions, code evidence and tests.

## 2. Priority security review

### Authentication, Firebase SSO and sessions

Review Firebase signature, issuer, audience, expiry, UID, email
verification, provider restrictions, environment separation, account
linking/collision, token revocation, session JWT
algorithm/issuer/audience/expiry, tokenVersion, key rotation, password
hash strength, reset token entropy/hash/expiry/single use, concurrent
redemption, login/recovery enumeration, brute-force protection,
privileged reauthentication and first-admin bootstrap races/replay.
Verify sessions invalidate after password reset/change, role change,
disablement and identity changes.

### Authorization, IDOR/BOLA and role escalation

Inventory every API endpoint with method/path, auth, role check,
ownership/member scope, validation, mutation, audit behavior and test
coverage. Test Member A accessing Member B's member, payment,
contribution, assistance, attachment, transaction, settlement, audit and
export data by changing IDs. Test list/search/dashboard/export leakage,
client-supplied role/owner/member/approver/status/amount fields,
wrong-role direct calls, disabled/stale accounts, route ordering,
alternate mounts, encoding and error paths. Build an
endpoint-by-role/object matrix. UI hiding is not authorization; test
actual Express routes and database behavior.

### Financial and assistance logic

Test self-voting/self-approval, requester/creator/beneficiary conflicts,
committee eligibility snapshots, member changes after snapshot,
threshold rounding, duplicate/replayed/concurrent votes,
approval/rejection races, payout before approval, duplicate payout,
amount/currency tampering, idempotency-key reuse, concurrent
settlement/payout/reversal, negative/zero/huge/fractional/NaN/Infinity
values, AED-INR rate/charge tampering, FX double-counting, ledger
imbalance, negative balances, partial/duplicate reversals and audit
atomicity. Use PostgreSQL integration tests and bounded concurrency with
synthetic data; assert exactly one valid financial effect and balanced
immutable ledger entries.

### Audit log integrity

Verify runtime DB identity cannot update/delete audit records at DB
privilege level---not just absence of API routes. Check append-only
controls, role snapshot at event time, coverage of sensitive actions,
atomicity, audit-read/export permission, spreadsheet formula injection,
log injection and redaction of tokens, passwords, cookies, reset links,
signed URLs and PII.

### File uploads and downloads

Inspect payment proof, assistance documents, voice notes, avatars and
images. Verify per-object authorization on every download and before
signed URL issuance; private bucket/IAM; signed URL TTL/scope/method;
MIME/signature validation; size caps; active content handling; filename
traversal/Unicode/CRLF; safe content disposition, `nosniff` and cache
headers; object collision/overwrite; cross-environment bucket confusion;
upload/database failure cleanup; legacy Base64 migration verification.
Use harmless staging fixtures only.

### API/input and resource abuse

Review body/query/path/header/cookie/multipart validation, unknown-field
rejection, mass assignment, SQL parameterization and unsafe dynamic SQL,
coercion/date/currency precision, oversized bodies/arrays/deep JSON,
expensive regex, pagination/export abuse, malformed content types,
unsupported methods, error leakage, open redirects and SSRF only if
actual server-side fetching exists. Do not claim injection without
concrete vulnerable code.

### CSRF, CORS, XSS, PWA/browser

Determine actual auth transport before assessing CSRF. Review exact CORS
allowlist, Origin/Referer/Fetch Metadata, proxy behavior, CSP
(`frame-ancestors`, `base-uri`, `form-action`, `object-src`),
script/style exceptions, stored/reflected/DOM XSS in user text and
files, unsafe HTML/Markdown/URLs, SVG, service-worker caching of private
APIs/files, token storage, logout/account-switch cleanup, clickjacking,
MIME sniffing, referrer leakage and redirects. Do not add broad
`unsafe-eval`/CSP exceptions without a specific justified need.

### Rate limits and public endpoints

Check login, setup, reset, SSO, public assistance/status, search,
dashboards, exports, audit, uploads/downloads, signed URL issuance,
voting, payments, approvals, payouts and settlement. Verify distributed
limits across Cloud Run instances, trusted proxy/IP handling,
attacker-controlled forwarding headers and bounded fail-safe behavior.
No production DoS; staging tests must be bounded.

### GCP, Firebase, IAM and secrets

Create an operational checklist for Cloud Run ingress/unauthenticated
invocation, runtime service account, region/scaling/concurrency, Cloud
SQL connector/network/public IP/TLS/DB privileges/backups/PITR/deletion
protection, Storage public access prevention/uniform bucket-level
access/IAM/retention/signed URLs, Firebase authorized
domains/providers/MFA/admin policies, Secret Manager/rotation,
separation of runtime/deploy/migration identities, environment isolation
and recovery. Source code alone cannot prove cloud configuration; mark
each Verified/Failed/Not verified and provide safe console/CLI
verification instructions. Never print secrets.

### GitHub Actions and supply chain

Determine authoritative package manager and lockfile (previous
repository state showed both `bun.lock` and `package-lock.json`; verify
current state). Ensure CI/Docker/local install use the same immutable
lock. Check audit exit status for `|| true` or masked failures,
production/dev advisories separately, overrides, action SHA pinning,
least-privilege workflow permissions, OIDC/WIF vs long-lived keys, PR
secret exposure, branch protection/reviews, secret scanning,
CodeQL/SAST, dependency review, SBOM/container scanning, reproducible
build and Docker non-root/secret leakage.

## 3. Test personas and matrix

Use synthetic Anonymous, Member A/B, Committee A/B, Treasurer, Auditor,
Admin, disabled user, privileged password-auth user and privileged
SSO-auth user. For each endpoint test anonymous, own object, other
member's object, wrong role, wrong auth method, disabled/stale token,
malformed ID/unknown fields, duplicate/replay and concurrent state
changes. Assert response status, no sensitive data and no unauthorized
side effect.

Create test matrix columns:
`Test ID | Endpoint | Persona | Scenario | Expected | Actual | Evidence | Status`

## 4. Findings format

For each issue: ID/title, severity, confidence, CWE/OWASP mapping where
relevant, exact code evidence, preconditions, safe synthetic scenario,
CIA/financial impact, why current control/test missed it, minimal fix,
regression test, migration/rollback impact and status. Severity must
reflect demonstrated impact/exploitability; do not label theoretical
concerns confirmed High.

## 5. Deliverables

Create these files in the workspace: 1. `THIRD_ROUND_SECURITY_REVIEW.md`
--- commit/date/scope, executive summary/risk, verified findings, prior
remediation validation, tests actually run, limitations, cloud checks,
production release decision and remaining risk. 2.
`THIRD_ROUND_SECURITY_TEST_MATRIX.md` --- endpoint/role/object matrix,
test IDs/results/evidence and coverage gaps. 3.
`THIRD_ROUND_GOOGLE_AI_STUDIO_REMEDIATION_PROMPT.md` --- prioritized
minimal fixes, acceptance criteria, tests, migration/rollback notes, no
unrelated refactoring. 4. `GCP_SECURITY_VERIFICATION_CHECKLIST.md` ---
Cloud Run, Cloud SQL, Storage, IAM, Firebase, Secret Manager and GitHub
controls marked Verified/Failed/Not verified.

## 6. Workflow

**Phase 0 only now:** confirm branch/SHA; read prior reports; enumerate
routes/middleware; build role/ownership matrix; review auth, financial
workflows, attachments, audit, public routes and deployment; identify
coverage gaps/regressions; run only non-destructive tests and report
exact commands/results; create the four artifacts; present findings and
proposed changes. Do not modify application code.

After approval, remediate confirmed Critical/High issues in small groups
with regression tests. Then run clean install, typecheck, lint, unit,
integration, Playwright, build, dependency audit and bounded staging
security tests. State actual results only.

## Release criteria

Do not recommend production release while confirmed Critical/High
findings remain; route auth/role/object scope is undocumented;
cross-member access succeeds; stale/revoked accounts retain access;
self-vote/threshold bypass or financial replay/races exist; audit is
mutable by runtime DB identity; files are accessible without
authorization; public endpoints leak PII; CI masks security failures;
secrets appear in code/logs/artifacts; or cloud
IAM/ingress/storage/database exposure is unverified. Document remaining
accepted risks.

Final report must say clearly: code review and automated tests are not
equivalent to a professional independent penetration test.

**Begin Phase 0 read-only inspection now. Do not edit code or production
infrastructure until approval.**

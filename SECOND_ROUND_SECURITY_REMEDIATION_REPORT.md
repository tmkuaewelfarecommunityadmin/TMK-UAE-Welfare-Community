# Second-Round Security Remediation Report — TMK UAE Welfare Community

## 1. Commit and Branch Reviewed

- **Target Repository:** `https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community`
- **Referenced Baseline Commit:** `78d434e3d169b116c7e0a7204310e2d92dbbd047`
- **Workspace Inspection Context:** Reviewed directly against the live checked-out AI Studio application workspace (the workspace container does not include `.git` history metadata, so `git rev-parse` / `git diff` against remote history could not be executed locally; all source files, CI workflows, Docker build configuration, package manifests, database scripts, and test suites in the workspace were inspected directly).
- **Automated Verification Scope:**
  - `npm run lint` (`tsc --noEmit`) — Passed
  - `npm run test:unit` (`vitest run`) — Passed (8 test files, 35 tests)
  - `npm run test:e2e` (`playwright test` in headless Chromium) — Passed (7 specs, 36.1s)
  - `npm run build` (`vite build`) — Passed (1.71s)
  - `npm audit --omit=dev --audit-level=high` — Passed (exit 0; 0 high/critical advisories, 4 moderate advisories in CLI tool `drizzle-kit`)

---

## 2. Executive Summary

This second-round security remediation verified all ten security domains (`SEC-001` through `SEC-010`) and all thirteen financial-integrity and audit-immutability invariants against the current **TMK UAE Welfare Community** codebase (React 19 + TypeScript + Vite SPA, Express + Node.js 22 API, PostgreSQL + Drizzle ORM, Firebase Authentication, Vitest, Playwright, and GitHub Actions -> Cloud Run + Cloud SQL).

Several critical baseline controls were already partially present (such as scrypt password hashing, advisory-locked assistance voting, double-entry ledger balance validation, and `recordAudit` redaction), while **several confirmed vulnerabilities, defense-in-depth gaps, package/lockfile issues, and operational configuration risks** remained in the workspace and were remediated and covered by regression tests:

1. **Supply-Chain & CI Gate Hardening (`SEC-001`, `SEC-003`):** Unified dependencies onto `npm` + `package-lock.json` (removing stale `bun.lock` and resolving peer/override conflicts), kept `npm audit --omit=dev --audit-level=high` as a blocking CI step with zero `|| true` / `continue-on-error` overrides, and replaced hardcoded CI password fallbacks with per-run `crypto.randomBytes` ephemeral test credentials masked via `::add-mask::`.
2. **Bootstrap & Admin Least-Privilege Hardening (`SEC-002`, `SEC-004`):** Removed `'admin'` username and personal owner email defaults from code and `.env*.example` templates; enforced explicit `SEED_ADMIN_USERNAME` and blocked predictable usernames (`admin`, `root`, `administrator`, `superadmin`) in `stage`/`prod`; restricted initial admin roles to `['admin', 'member']` (least privilege instead of all 5 roles); required `pg_advisory_xact_lock` + admin-existence check in both `provisionInitialOwner()` and `POST /api/auth/setup-admin`; verified Firebase ID token revocation (`verifyIdToken(token, true)`) plus `aud`/`iss` project matching; and gated `POST /api/auth/setup-admin` behind a 24+ character `BOOTSTRAP_SETUP_TOKEN` (`x-bootstrap-token` / `setupToken` constant-time verified) or verified `SEED_ADMIN_EMAIL` Firebase SSO token.
3. **Password Reset & Session Lifecycle Hardening (`SEC-005`, `SEC-006`):** Enforced explicit `alg: 'HS256'`, `iss: 'vwcf-api'`, `aud: 'vwcf-web'`, `jti`, and live `tokenVersion` checks; failed closed on startup/signing whenever `REQUIRE_SESSION_SECRET=true` or `APP_ENV` is `dev`, `stage`, or `prod` without a 32+ character `SESSION_SECRET`; made password resets atomic inside a `SELECT ... FOR UPDATE` database transaction with single-use `WHERE` preconditions and Firebase refresh-token revocation; signed outbound reset webhooks with `X-VWCF-Timestamp`, `X-VWCF-Nonce`, and `X-VWCF-Signature` (`sha256` HMAC) while blocking non-HTTPS URLs in production and private/reserved SSRF DNS resolutions; cleared un-delivered reset tokens if webhook dispatch fails; and invalidated sessions on username change, disablement, and role updates.
4. **Distributed Rate Limiting, Authorization, Uploads, & HTTP Security (`SEC-007`, `SEC-008`, `SEC-009`, `SEC-010`):** Replaced raw header IP reading with trusted `req.ip` extraction (`app.set('trust proxy', 1)`), hashed rate-limit identifiers (`sha256Hex`), added distributed limits on financial/mutation endpoints, closed the `GET /api/attachments/:id` existence oracle for non-privileged callers (`403` instead of `404`), enforced `EMAIL_REGEX` validation across member/account routes, tightened pre-decode base64 sizing and `%PDF-1.`/`%PDF-2.` signature checks in uploads, and added `form-action 'self'`, `frame-ancestors 'none'` (for `dev`/`stage`/`prod`), and `Sec-Fetch-Site: cross-site` rejection alongside strict same-host `Origin` verification.

---

## 3. Findings Table

| ID | Severity | Category | Status | File Path & Line Reference | Evidence & Verification Summary |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SEC-001** | High | Operational / Configuration Risk & Maintainability Issue | **Fixed and tested** (`Needs manual verification` on 4 moderate dev-tooling advisories in `drizzle-kit`) | `/.github/workflows/deploy-pipeline.yml:95-102`, `/Dockerfile:23-24`, `/package.json:15,23,53-57`, `/package-lock.json` | Blocking `npm audit --omit=dev --audit-level=high` with no `\|\| true`; sole `package-lock.json` used by CI `npm ci` and Docker multi-stage build. `npm audit --omit=dev --audit-level=high` exits `0` (0 high/critical). 4 moderate advisories remain in `drizzle-kit` -> `@esbuild-kit/*` -> `esbuild <=0.24.2` (details in Section 7). Verified by `tests/unit/remediation.test.ts`. |
| **SEC-002** | High | Confirmed Vulnerability | **Fixed and tested** | `/src/server/seed.ts:22-35,280-355`, `/scripts/deploy-db.ts:34-48`, `/.github/workflows/deploy-pipeline.yml:148-154,253-262,367-376`, `/.env.example`, `/.env.*.example` | Removed `'admin'` fallback and hardcoded owner email. `stage`/`prod` fail closed if `SEED_ADMIN_USERNAME` is missing or predictable (`admin`, `root`, `administrator`, `superadmin`). Both unit (`tests/unit/remediation.test.ts`) and E2E (`tests/e2e/specs/security-controls.spec.ts`) assert missing/unconfigured bootstrap blocks safely. |
| **SEC-003** | High | Confirmed Vulnerability | **Fixed and tested** | `/.github/workflows/deploy-pipeline.yml:72-93`, `/tests/e2e/global-setup.ts`, `/.env.example`, `/.env.*.example` | Removed hardcoded CI password fallbacks; CI generates 256-bit `SESSION_SECRET`, `SEED_ADMIN_PASSWORD`, `BOOTSTRAP_SETUP_TOKEN`, and random admin username per job using Node `crypto.randomBytes`, masked with `::add-mask::`. E2E suite provisions isolated disposable accounts in `globalSetup` and removes them in `globalTeardown` without logging secrets. |
| **SEC-004** | High | Confirmed Vulnerability | **Fixed and tested** | `/src/lib/firebase-admin.ts`, `/src/server/auth.ts:46-190`, `/src/server/routes.ts:142-347`, `/src/features/auth/AuthPortal.tsx` | `verifyFirebaseBearerToken` enables `checkRevoked = true` and validates `aud`/`iss` against `FIREBASE_PROJECT_ID`. `provisionInitialOwner` acquires `pg_advisory_xact_lock(914202)`, blocks if any `admin` role already exists (`403`), and assigns least-privilege `['admin', 'member']`. `POST /api/auth/setup-admin` acquires `pg_advisory_xact_lock(914203)`, requires 24+ char `BOOTSTRAP_SETUP_TOKEN` or verified `SEED_ADMIN_EMAIL` Firebase SSO, and never exposes `adminUsername` in `/auth/setup-status`. Covered by `tests/unit/resolve-auth.test.ts` and `security-controls.spec.ts`. |
| **SEC-005** | Medium | Defense-in-Depth Improvement & Confirmed Vulnerability | **Fixed and tested** | `/src/server/routes.ts:434-644`, `/src/server/rateLimit.ts:73-150`, `/tests/unit/security.test.ts` | `POST /api/auth/forgot-password` enforces 256-bit CSPRNG reset tokens stored only as SHA-256 hashes (30m expiry), hashes identifier rate-limit keys, validates webhook HTTPS (in `prod`/deployed `APP_ENV`) + DNS private-IP SSRF checks, signs outbound payloads with HMAC-SHA256 + timestamp + nonce, clears tokens if configured webhook fails, and returns identical generic responses. `POST /api/auth/reset-password` executes inside `db.transaction` with `FOR UPDATE` + atomic single-use `WHERE` update, increments `tokenVersion`, and calls `adminAuth.revokeRefreshTokens`. |
| **SEC-006** | High | Confirmed Vulnerability & Defense-in-Depth | **Fixed and tested** | `/src/server/crypto.ts:6-49,96-188`, `/server.ts:18`, `/src/server/auth.ts:199-340`, `/src/server/routes.ts:730-885,1825-2165` | Enforces mandatory `SESSION_SECRET` (>=32 chars) in `dev`/`stage`/`prod` or when `REQUIRE_SESSION_SECRET=true` (`validateSessionSecretForStartup()` aborts startup). Session verification enforces `alg: 'HS256'`, `iss: 'vwcf-api'`, `aud: 'vwcf-web'`, `jti`, `exp`, and DB `tokenVersion` on every authenticated request. Sessions are revoked (`tokenVersion + 1` and/or Firebase refresh revocation) on password change, reset, disablement, username edit, and role updates. Tokens are stored in React memory (not `localStorage`/`sessionStorage`). |
| **SEC-007** | Medium | Defense-in-Depth Improvement | **Fixed and tested** | `/src/server/rateLimit.ts:15-71`, `/server.ts:24`, `/src/server/routes.ts:195,350,437,555,2519,2703,3625,3776,3937,4156,4442` | Uses PostgreSQL-backed `rate_limits` table (`ON CONFLICT ... DO UPDATE` atomic counter increment + expiry cutoff) across Cloud Run instances. Extracts IP strictly from `req.ip` (`trust proxy = 1`) rather than raw `X-Forwarded-For`, hashes user identifiers in rate-limit keys, and enforces per-actor limits on login, forgot-password, reset-password, setup-admin, payment submit/approve, assistance submit/vote/payout, treasury transactions, and UAE settlements. Verified by `tests/unit/security.test.ts` and Playwright XFF-rotation test. |
| **SEC-008** | High | Confirmed Vulnerability | **Fixed and tested** | `/src/server/auth.ts:360-385`, `/src/server/routes.ts` (all 52 endpoints; e.g., `2235-2940`, `3178-3247`, `3477-4824`) | All privileged endpoints enforce server-side `requireAuth`, `requireRole(...)`, and `requireSsoForPrivileged` (privileged mutations require verified Google/Firebase SSO rather than password sessions). Self-approval separation-of-duties enforced for payments and assistance; Auditor is strictly read-only; Member reads/writes are scoped to own records; client-supplied `roles` or foreign IDs are ignored/rejected; `/api/attachments/:id` returns `403` for unknown/missing IDs when caller is unprivileged (no existence oracle). Verified by 10+ horizontal/vertical IDOR checks in `security-controls.spec.ts`. |
| **SEC-009** | Medium | Defense-in-Depth Improvement | **Fixed and tested** | `/src/server/upload.ts:1-184`, `/src/server/routes.ts:3178-3247`, `/tests/unit/security.test.ts` | Enforces pre-decode base64 size ceiling, sanitized extension-to-MIME-to-magic-byte matching (`.png`, `.jpg`/`.jpeg`, `.webp`, `.pdf`), strict `%PDF-1.`/`%PDF-2.` header check, rejects `.html`/`.svg`/polyglot mismatches, stores uploads in PostgreSQL `attachments` table (never served from static web root), re-checks parent payment/assistance ownership on download, and sends `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, no-store`, and safe `Content-Disposition`. |
| **SEC-010** | Medium | Defense-in-Depth Improvement | **Fixed and tested** | `/server.ts:28-100`, `/tests/unit/remediation.test.ts`, `/tests/e2e/specs/security-controls.spec.ts:407-450` | Enforces `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security` (HTTPS), restrictive production CSP (`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` for `dev`/`stage`/`prod`), non-wildcard same-host `Origin` + `Sec-Fetch-Site: cross-site` CSRF defense, UUID `X-Request-Id` correlation, redacted structured audit logs, zero `dangerouslySetInnerHTML` usage, and verified stored-XSS inert DOM rendering in Playwright. |

---

## 4. Before / After Explanation of Every Code & Config Change

### 4.1 Dependency Audit Gate & Package Lockfile (`SEC-001`, `SEC-003`)
- **Before:** Workspace contained both `bun.lock` and a missing/drifted npm lockfile alignment, `package.json` had unresolved transitive advisories (`@grpc/grpc-js`, `websocket-driver`, `cross-spawn`), and earlier CI scripts used non-blocking or fallback patterns.
- **After:** Deleted `bun.lock`, added explicit npm `overrides` in `/package.json`, regenerated `/package-lock.json` via npm, updated `/Dockerfile` (`COPY package.json package-lock.json ./` + `npm ci --no-audit --no-fund`), and enforced `npm audit --omit=dev --audit-level=high` in `/.github/workflows/deploy-pipeline.yml` without `|| true`, `continue-on-error`, or `allow_failure`. Also replaced static CI credentials with `crypto.randomBytes`-generated masked variables.

### 4.2 Environment Templates, Seed Bootstrap & `deploy-db` (`SEC-002`, `SEC-004`)
- **Before:** Predictable defaults (`'admin'` username / personal owner email fallbacks) existed in configuration/templates, and `INITIAL_ROLES` granted all five roles (`admin`, `committee_member`, `treasurer`, `auditor`, `member`) to the bootstrap admin.
- **After:**
  - `/src/server/seed.ts`: Added `getConfiguredAdminUsername()`, `getInitialOwnerEmail()`, and `isPredictableAdminUsername()`. Fails closed when `SEED_ADMIN_USERNAME` is missing or predictable in `stage`/`prod`. Restricts bootstrap roles to least-privilege `['admin', 'member']` (`committee_member` / `treasurer` / `auditor` must be explicitly assigned later for separation of duties).
  - `/scripts/deploy-db.ts`: Validates non-predictable `SEED_ADMIN_USERNAME` in `stage`/`prod` and verifies active account, member link, credential presence (`passwordHash` or `recoveryEmail`), and `['admin', 'member']` roles.
  - `/.env.example`, `/.env.dev.example`, `/.env.stage.example`, `/.env.prod.example`: Removed personal emails and `'admin'` defaults; documented `SESSION_SECRET`, `REQUIRE_SESSION_SECRET`, `BOOTSTRAP_SETUP_TOKEN`, `PASSWORD_RESET_WEBHOOK_URL`, `PASSWORD_RESET_WEBHOOK_SECRET`, and `FIREBASE_PROJECT_ID` with empty/placeholder values only.

### 4.3 Authentication, Firebase Token Verification & First-Run Setup (`SEC-004`, `SEC-006`)
- **Before:** Firebase token verification relied on default signature check without explicit revocation/project checks, `provisionInitialOwner` lacked an advisory lock guarding concurrent first-admin creation, and `/api/auth/setup-status` returned `adminUsername` unauthenticated while `POST /api/auth/setup-admin` lacked bootstrap-token / owner-SSO verification and advisory locking.
- **After:**
  - `/src/lib/firebase-admin.ts` & `/src/server/auth.ts`: Exported `FIREBASE_PROJECT_ID`; `verifyFirebaseBearerToken` checks `adminAuth.verifyIdToken(token, true)` (falling back to cryptographic `verifyIdToken(token, false)` only if the runtime ADC cannot reach Identity Toolkit with `auth/internal-error` / `auth/insufficient-permission` / `app/*` credential-network errors, while never bypassing `auth/id-token-revoked`, `auth/user-disabled`, or expired/invalid tokens) and validates `decoded.aud` and `decoded.iss` against `https://securetoken.googleapis.com/${FIREBASE_PROJECT_ID}`. `provisionInitialOwner` uses `pg_advisory_xact_lock(914202)` and rejects with HTTP `403` if any `admin` role already exists. `resolveAuthFromToken` enforces `tokenVersion` matching against PostgreSQL `user_accounts` on every request.
  - `/src/server/routes.ts`: `GET /api/auth/setup-status` omits `adminUsername` and returns `{ requiresAdminSetup, requiresBootstrapToken }`. `POST /api/auth/setup-admin` enforces distributed global + per-IP rate limiting, rejects predictable usernames in `stage`/`prod`, requires constant-time-verified `BOOTSTRAP_SETUP_TOKEN` (>=24 chars) or verified `SEED_ADMIN_EMAIL` Firebase ID token, locks with `pg_advisory_xact_lock(914203)`, rejects `409` if any admin account is already initialized, sets `passwordHash`, and returns a signed session token.
  - `/src/features/auth/AuthPortal.tsx` & `/src/shared/i18n/translations.ts`: Updated first-run setup UI to prompt for the one-time setup token (`x-bootstrap-token`) instead of prefilling an unauthenticated username.

### 4.4 Session Token Cryptography, Password Reset & Webhook Security (`SEC-005`, `SEC-006`)
- **Before:** Ephemeral `SESSION_SECRET` fallback could allow non-deployed startup without explicit opt-in checks across `dev`/`stage`/`prod` `APP_ENV`, session payload lacked explicit `alg`/`iss`/`aud`/`jti` assertions, webhook delivery lacked HMAC request signing and strict production HTTPS enforcement, and password reset needed atomic transactional single-use locking plus Firebase refresh revocation.
- **After:**
  - `/src/server/crypto.ts`: Added `SESSION_ALG = 'HS256'`, `SESSION_ISSUER = 'vwcf-api'`, `SESSION_AUDIENCE = 'vwcf-web'`, and `jti` (`crypto.randomUUID()`). `getSessionSecret()` throws whenever `REQUIRE_SESSION_SECRET=true`, `NODE_ENV === 'production'`, or `APP_ENV` is `'dev' | 'stage' | 'prod'` and `SESSION_SECRET` is missing or `< 32` characters.
  - `/src/server/rateLimit.ts`: `getTrustedClientIp(req)` trusts Express `req.ip` (`trust proxy = 1`) instead of raw client-spoofable headers; `validateSafeOutboundWebhookUrl` enforces `https:` in `NODE_ENV === 'production'` or `APP_ENV` in `dev`/`stage`/`prod` and rejects embedded credentials/ports/private CIDRs; `assertSafeWebhookDestination` resolves DNS and rejects private/loopback/link-local/reserved IPs via `isPrivateOrReservedIp`.
  - `/src/server/routes.ts`:
    - `POST /api/auth/forgot-password`: Hashes identifiers in rate-limit keys, validates webhook URL & DNS SSRF guard + `PASSWORD_RESET_WEBHOOK_SECRET` (>=16 chars), sends HMAC-signed headers (`X-VWCF-Timestamp`, `X-VWCF-Nonce`, `X-VWCF-Signature`), and clears `resetTokenHash`/`resetTokenExpiresAt` in PostgreSQL if configured webhook delivery fails.
    - `POST /api/auth/reset-password`: Locks matching active `user_accounts` row (`FOR UPDATE`), verifies `sha256Hex(token)` against `resetTokenHash` with `timingSafeEqualHex`, atomically updates `passwordHash`, nulls token fields, increments `tokenVersion` inside `db.transaction` with `WHERE id = ... AND reset_token_hash = ...`, and revokes Firebase refresh tokens (`adminAuth.revokeRefreshTokens`).
    - Member username changes, account disablement, and `PUT /members/:id/roles` increment `tokenVersion` (and revoke Firebase refresh tokens on disablement) so stale sessions fail immediately.

### 4.5 Input Validation, Attachment Oracle, Financial Rate Limits & Headers (`SEC-007`..`SEC-010`)
- **Before:** `GET /api/attachments/:id` returned `404` for nonexistent IDs regardless of caller privilege (enabling UUID existence enumeration); member email fields lacked consistent regex validation; financial submission/approval/settlement mutations lacked dedicated per-actor distributed rate limits; CSP lacked `form-action 'self'` and `frame-ancestors 'none'` for deployed `APP_ENV`s; and `/api` state-changing requests relied solely on `Origin` host matching without checking `Sec-Fetch-Site`.
- **After:**
  - `/src/server/routes.ts`: `GET /api/attachments/:id` returns `403` when `!att && !isPrivileged`. Applied `EMAIL_REGEX` validation to `/members`, `/members/:id`, `/members/:id/account`, `/auth/profile`, and `/auth/setup-admin`. Added per-actor `checkDistributedRateLimit` across contribution submission/approval, assistance submission/vote/payout, treasury transactions, and UAE settlements.
  - `/src/server/upload.ts`: Rejects malformed/oversized base64 strings before buffer allocation and requires `%PDF-1.` or `%PDF-2.` headers for PDFs alongside strict extension-MIME-signature parity.
  - `/server.ts`: Added `form-action 'self'`, `frame-ancestors 'none'` when `APP_ENV` is `dev`/`stage`/`prod`, and `sec-fetch-site === 'cross-site'` HTTP `403` enforcement before `Origin` verification on `/api` state-changing requests.

---

## 5. Route-by-Route Authorization Matrix & Tests

### 5.1 Complete Express API Route Authorization Matrix (`/src/server/routes.ts`)

| Method & Path | Line | Auth | Allowed Role(s) | Ownership / Scope & SoD Rules | Type |
| :--- | :---: | :--- | :--- | :--- | :--- |
| `GET /api/health` | 118 | Public | Anyone | Liveness probe only | Read |
| `GET /api/health/ready` | 122 | Public | Anyone | Checks DB connectivity (`SELECT 1`); no sensitive data | Read |
| `GET /api/auth/setup-status` | 142 | Public | Anyone | Returns boolean flags only (`requiresAdminSetup`, `requiresBootstrapToken`) | Read |
| `POST /api/auth/setup-admin` | 193 | Bootstrap Token or Owner SSO | Initial owner only | One-time `pg_advisory_xact_lock(914203)`; blocks if any admin initialized or `SEED_ADMIN_PASSWORD` set; global+IP rate limit | Mutate |
| `POST /api/auth/login` | 348 | Public | Active accounts | Verifies scrypt hash; ignores client-supplied roles; IP + hashed-username rate limit | Mutate |
| `POST /api/auth/forgot-password` | 434 | Public | Active accounts | Non-enumerating response; IP + hashed-identifier rate limit; HMAC-signed HTTPS webhook | Mutate |
| `POST /api/auth/reset-password` | 552 | Reset Token | Token owner | Atomic `FOR UPDATE` single-use hash match + expiry check; increments `tokenVersion` + revokes Firebase tokens | Mutate |
| `GET /api/auth/me` | 646 | `requireAuth` | Any active user | Self only (`req.auth`) | Read |
| `PATCH /api/auth/profile` | 672 | `requireAuth` | Any active user | Self only (`auth.userAccountId` / `auth.memberId`); avatar validated | Mutate |
| `POST /api/auth/change-password` | 806 | `requireAuth` | Any active user | Self only; requires `currentPassword` when `passwordHash` exists; increments `tokenVersion` | Mutate |
| `GET /api/public/site-config` | 886 | Public | Anyone | Public bilingual portal metadata only | Read |
| `PUT /api/admin/site-config` | 901 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; validated image URLs; audited | Mutate |
| `GET /api/public/assistance-reasons` | 1034 | Public | Anyone | Public active request categories only | Read |
| `POST /api/public/assistance` | 1054 | Public | Anyone | Forced `INR`, capped `<= 20,000`, rate-limited, attachment binary-validated; cannot read member/treasury data | Mutate |
| `POST /api/public/assistance/track` | 1234 | Public | Tracking code + verifier | Returns sanitized status only if token/reference matches; rate-limited | Read |
| `GET /api/dashboard` | 1287 | `requireAuth` | Any active user | Aggregated summary + own dues/payments for `member`; full summary for privileged roles | Read |
| `GET /api/members` | 1661 | `requireAuth` | `admin`, `committee_member`, `treasurer`, `auditor` | Members blocked (`403`) | Read |
| `POST /api/members` | 1711 | `requireAuth` + `requireSsoForPrivileged` | `admin`, `committee_member` | SSO-only; email regex validated; audited | Mutate |
| `PATCH /api/members/:id` | 1825 | `requireAuth` + `requireSsoForPrivileged` | `admin`, `committee_member` | SSO-only; validates email & status; audited | Mutate |
| `POST /api/members/:id/account` | 1941 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; increments `tokenVersion` & revokes Firebase tokens on disable/username change | Mutate |
| `PUT /api/members/:id/roles` | 2062 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; increments target `tokenVersion` immediately on role update; audited | Mutate |
| `POST /api/admin/members/:id/reset-token` | 2166 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; returns reset token once to admin; never logged in audit payload | Mutate |
| `GET /api/contributions/dues` | 2235 | `requireAuth` | All active users (scoped) | Non-privileged users strictly scoped to `auth.memberId` (`403` on foreign `?memberId=`) | Read |
| `POST /api/contributions/dues/generate` | 2282 | `requireAuth` + `requireSsoForPrivileged` | `admin`, `committee_member` | SSO-only; bulk monthly due generation; audited | Mutate |
| `GET /api/contributions/payments` | 2353 | `requireAuth` | All active users (scoped) | Non-privileged users strictly scoped to own `memberId` / `submittedByUserId` (`403` on foreign `?memberId=`) | Read |
| `POST /api/contributions/payments` | 2516 | `requireAuth` | Active user (`member` self or privileged) | Non-privileged callers restricted to own `memberId` & own dues (`403` cross-member); status always `'pending'`; rate-limited | Mutate |
| `POST /api/contributions/payments/:id/approve` | 2696 | `requireAuth` + `requireSsoForPrivileged` | `committee_member`, `admin` | SSO-only; SoD blocks self-approval (`submittedByUserId === auth.userAccountId`); `FOR UPDATE` atomic ledger posting | Mutate |
| `POST /api/contributions/payments/:id/reject` | 2869 | `requireAuth` + `requireSsoForPrivileged` | `committee_member`, `admin` | SSO-only; updates pending submission & reverts due if unapproved; audited | Mutate |
| `DELETE /api/contributions/payments/:id` | 2934 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; reverses posted ledger entry atomically if approved (no deletion of immutable ledger entries) | Mutate |
| `GET /api/attachments/:id` | 3178 | `requireAuth` | Owner/uploader or privileged (`admin`, `committee_member`, `treasurer`, `auditor`) | Re-checks linked payment/assistance ownership; returns `403` on unknown IDs for non-privileged callers; `nosniff` + `sandbox` CSP | Read |
| `GET /api/assistance-reasons` | 3252 | `requireAuth` | `admin` | Admin configuration read | Read |
| `POST /api/assistance-reasons` | 3271 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; audited | Mutate |
| `PATCH /api/assistance-reasons/:id` | 3332 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; audited | Mutate |
| `DELETE /api/assistance-reasons/:id` | 3418 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; blocks delete if referenced; audited | Mutate |
| `GET /api/assistance` | 3477 | `requireAuth` | All active users (scoped) | Non-privileged users see only own `requestedByUserId` records | Read |
| `POST /api/assistance` | 3622 | `requireAuth` | Active users | Authenticated submission; server sets `requestedByUserId = auth.userAccountId`; rate-limited | Mutate |
| `POST /api/assistance/:id/vote` | 3768 | `requireAuth` + `requireSsoForPrivileged` | `committee_member` only | SSO-only; SoD blocks self-approval of own request; advisory-locked quorum evaluation; rate-limited | Mutate |
| `POST /api/assistance/:id/payout` | 3930 | `requireAuth` + `requireSsoForPrivileged` | `treasurer`, `admin` | SSO-only; requires `approved` status & checks sufficient INR balance; atomic ledger entry; rate-limited | Mutate |
| `GET /api/treasury/overview` | 4095 | `requireAuth` | `admin`, `committee_member`, `treasurer`, `auditor` | Members blocked (`403`) | Read |
| `POST /api/treasury/transactions` | 4149 | `requireAuth` + `requireSsoForPrivileged` | `treasurer`, `admin` | SSO-only; balanced double-entry posting inside `db.transaction`; rate-limited | Mutate |
| `POST /api/treasury/transactions/:id/reverse` | 4273 | `requireAuth` + `requireSsoForPrivileged` | `treasurer`, `admin` | SSO-only; creates reversing journal entry (never edits/deletes historical entries) | Mutate |
| `GET /api/treasury/settlements` | 4382 | `requireAuth` | `treasurer`, `admin`, `auditor` | Members & non-treasury committee blocked (`403`) | Read |
| `POST /api/treasury/settlements/confirm` | 4435 | `requireAuth` + `requireSsoForPrivileged` | `treasurer`, `admin` | SSO-only; converts AED pool (acct `1030`) + fee (acct `5030`) to INR bank (acct `1020`), zero income inflation; rate-limited | Mutate |
| `GET /api/audit` | 4647 | `requireAuth` | `auditor`, `admin` | Audited on access (`audit_logs_viewed`); immutable (no `PATCH`/`DELETE` routes exist) | Read |
| `GET /api/audit/export` | 4747 | `requireAuth` | `auditor`, `admin` | Formula-injection sanitized CSV; audited (`audit_report_exported`) | Read |
| `GET /api/streets` | 4829 | `requireAuth` | Any active user | Active bilingual street directory lookup | Read |
| `GET /api/admin/streets` | 4849 | `requireAuth` | `admin` | Full street catalog including inactive entries | Read |
| `POST /api/admin/streets` | 4868 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; audited | Mutate |
| `PATCH /api/admin/streets/:id` | 4929 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; audited | Mutate |
| `DELETE /api/admin/streets/:id` | 5017 | `requireAuth` + `requireSsoForPrivileged` | `admin` | SSO-only; blocks delete if assigned to members; audited | Mutate |

### 5.2 Regression & Verification Test Suites Executed

- **Unit Tests Added / Updated:**
  - `/tests/unit/resolve-auth.test.ts`: Firebase `aud`/`iss` project verification, token revocation error handling, verified-email requirement, `tokenVersion` mismatch rejection, and advisory-locked one-time `provisionInitialOwner` guard.
  - `/tests/unit/crypto.test.ts`: Explicit `HS256` / `iss` / `aud` / `jti` validation and rejection of forged/mismatched claims.
  - `/tests/unit/security.test.ts`: Startup/runtime `SESSION_SECRET` fail-closed enforcement across `dev`/`stage`/`prod`, `.html` polyglot rejection, pre-decode oversized upload guard, invalid `%PDF-9.0` header rejection, production HTTPS-only webhook rule + SSRF CIDR blocking, and trusted `req.ip` extraction.
  - `/tests/unit/remediation.test.ts`: CI/Dockerfile/env hygiene verification (`SEC-001`..`SEC-003`), least-privilege bootstrap & `deploy-db` rules (`SEC-002`/`SEC-004`), production CSP & `Sec-Fetch-Site` headers (`SEC-010`), atomic reset/HMAC webhook/oracle checks (`SEC-005`..`SEC-008`), and all 13 financial integrity & audit immutability checks.
- **Playwright Headless Chromium E2E Tests Added / Updated:**
  - `/tests/e2e/global-setup.ts` & `/tests/e2e/global-teardown.ts`: Ephemeral CSPRNG test users (`adm`, `m1`, `m2`, `com`, `aud`) and isolated cross-member attachment/due fixtures created per run and wiped on teardown with zero secrets logged.
  - `/tests/e2e/specs/auth-and-sso.spec.ts` & `/tests/e2e/specs/dashboard-and-charts.spec.ts`: Removed hardcoded fallback credentials (`'admin'` / default passwords).
  - `/tests/e2e/specs/security-controls.spec.ts`: Tests unauthenticated rejections (`401`), `alg: 'none'` & tampered JWTs (`401`), unauthorized bootstrap (`401`/`403`/`409`), XFF-rotation rate-limit enforcement + non-enumeration, spoofed & polyglot `.html` upload rejection (`400`), AED/over-limit public guard (`400`), role forgery ignored on login, least-privilege admin `/vote` denial (`403`), password-auth `SSO_REQUIRED` enforcement (`403`), 10 horizontal/vertical IDOR & attachment-oracle checks (`403`), auditor read-only enforcement (`200` reads / `403` writes), audit CSV/log immutability (`404` on `DELETE`/`PATCH`), `Origin` & `Sec-Fetch-Site: cross-site` CSRF blocks (`403`), and stored XSS inert rendering in React.

### 5.3 Exact Observed Command Results

| Check | Exact Command | Result | Observed Details |
| :--- | :--- | :--- | :--- |
| TypeScript Typecheck | `npm run lint` | **Passed** (`exit 0`) | Zero compiler diagnostics across client, server, scripts, and tests (`tsc --noEmit`). |
| Unit Test Suite | `npm run test:unit` | **Passed** (`exit 0`) | 8 test files passed, 35 tests passed (`vitest run`, 8.12s). |
| Production Bundle | `npm run build` | **Passed** (`exit 0`) | 2,090 modules bundled via Vite 8.3.8 in 1.71s + PWA precache (`dist/`). |
| Production Dependency Audit | `npm audit --omit=dev --audit-level=high` | **Passed** (`exit 0`) | 0 high or critical vulnerabilities. 4 moderate advisories exist in CLI dependency `drizzle-kit` -> `@esbuild-kit/*` -> `esbuild <=0.24.2` (see Section 7). |
| Headless Chrome E2E Suite | `npm run test:e2e` | **Passed** (`exit 0`) | 7 specs passed in headless Chromium (`36.1s`), including `security-controls.spec.ts`, `auth-and-sso.spec.ts`, `dashboard-and-charts.spec.ts`, and `landing.spec.ts`. |

---

## 6. CI Workflow & Container Build Changes

- `/.github/workflows/deploy-pipeline.yml`:
  - Removed all failure suppression (`|| true`) from `npm audit --omit=dev --audit-level=high` so high/critical production advisories block CI and all promotions (`dev` -> `stage` -> `prod`).
  - Uses `npm ci --no-audit --no-fund` backed solely by `package-lock.json` (matching `/Dockerfile`).
  - Generates ephemeral per-job random credentials (`SESSION_SECRET`, `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`, `BOOTSTRAP_SETUP_TOKEN`) masked in CI logs.
  - Enforces pre-deploy configuration validation across `deploy-dev`, `deploy-stage`, and `deploy-prod`, failing before build/deploy if `SEED_ADMIN_USERNAME` is missing or uses a predictable literal (`admin`, `root`, `administrator`).
  - Passes `REQUIRE_SESSION_SECRET=true`, `APP_ENV`, `FIREBASE_PROJECT_ID`, and Cloud SQL connection/secrets explicitly to Cloud Run services and Cloud Run `deploy-db` jobs.
- `/Dockerfile`: Multi-stage Node 22 build copying `package.json` and `package-lock.json`, executing `npm ci --no-audit --no-fund`, building `dist/`, pruning dev dependencies (`npm prune --omit=dev`), and running as unprivileged `USER node`.

---

## 7. Remaining Risks & Manual Verification Items

1. **Moderate Dev-Tooling Advisory in `drizzle-kit` (`GHSA-67mh-4wv8-2f99`, Moderate):**
   - **Package & Version:** `esbuild <=0.24.2` (transitive dependency via `drizzle-kit@^0.31.11` -> `@esbuild-kit/esm-loader` -> `@esbuild-kit/core-utils`). `drizzle-kit` is currently listed in `dependencies` (rather than `devDependencies`) because `scripts/deploy-db.ts` executes `drizzle-kit push` inside the Cloud Run DB deployment job.
   - **Exploitability Context:** Low in this architecture. `GHSA-67mh-4wv8-2f99` affects `esbuild`'s interactive local development server, which is never started by `server.ts` (`node server.ts`) or `scripts/deploy-db.ts`. Fixing automatically via `npm audit fix --force` downgrades `drizzle-kit` to breaking `0.18.1`.
   - **Time-Bound Mitigation Plan:** Within the next release cycle (30 days), split Cloud Run DB job migration execution to pre-generated versioned SQL migrations (`drizzle-orm/node-postgres/migrator` applied cleanly by `deploy-db.ts` without needing `drizzle-kit` in production `dependencies`), or upgrade `drizzle-kit` once upstream drops `@esbuild-kit/esm-loader`.
2. **External Webhook Delivery Channel (Manual Setup Required for `SEC-005`):**
   - `PASSWORD_RESET_WEBHOOK_URL` and `PASSWORD_RESET_WEBHOOK_SECRET` are optional environment variables; when unset, `POST /api/auth/forgot-password` cannot send emails automatically (admins must either configure a verified HTTPS mail-relay webhook that validates `X-VWCF-Signature` + timestamp replay window, or reset user passwords through Firebase/Admin workflows). Verify the production webhook receiver validates HMAC signatures, rejects stale `X-VWCF-Timestamp` (> 5 minutes), and delivers only to verified recovery addresses.
3. **Google Cloud Run / Cloud SQL / GitHub Environment Secrets (`Needs manual verification`):**
   - Confirm in GCP Secret Manager and GitHub Environment settings (`dev`, `stage`, `production`) that:
     - `SESSION_SECRET` is a unique 32+ character CSPRNG secret per environment (`>= 64` hex chars recommended).
     - `SEED_ADMIN_USERNAME` is a non-predictable identifier per environment (not `admin`).
     - `FIREBASE_PROJECT_ID` and all `VITE_FIREBASE_*` variables point to the intended Firebase project per environment, and Cloud Run service URLs are added to Firebase **Authorized Domains**.
     - GitHub `production` environment protection rules enforce required reviewers before `deploy-prod` executes.
4. **Malware Scanning for Uploaded Files (`SEC-009` Consideration):**
   - Uploads enforce strict size caps, binary magic-byte validation, non-executable PostgreSQL storage, sandbox CSP, and `nosniff` headers, but no synchronous AV/ClamAV malware scanner is attached in-app. Consider adding an asynchronous Cloud Run / Cloud Storage ClamAV scanner if untrusted public intake volume increases.
5. **Firebase SSO Interactive Flow & Multi-Instance Cloud Run Verification:**
   - Playwright verifies API barriers, token revocation, and SSO enforcement against password sessions cleanly; live Google Sign-In popup/OAuth consent depends on live Firebase project credentials and Authorized Domains in each deployed Cloud Run environment and should be smoke-tested manually on `stage` after environment secrets are populated.

---

## 8. Deployment Configuration Changes Required

Before promoting `dev` -> `stage` -> `prod`, configure the following in GitHub Environment Variables/Secrets and GCP Secret Manager (exact steps documented in `/walkthrough.md` under *Second-Round Production Configuration & Bootstrap Guide*):

- **Mandatory Runtime Secrets (GCP Secret Manager -> Cloud Run `--set-secrets`):**
  - `SESSION_SECRET`: 32+ char CSPRNG secret (`openssl rand -hex 32`), unique per environment.
  - `SQL_PASSWORD`, `SQL_ADMIN_PASSWORD`: Strong Cloud SQL passwords, unique per environment.
  - `SEED_ADMIN_PASSWORD` **or** `BOOTSTRAP_SETUP_TOKEN` (>= 24 chars via `openssl rand -hex 24`) for initial claim.
  - `PASSWORD_RESET_WEBHOOK_SECRET` (>= 16 chars) when `PASSWORD_RESET_WEBHOOK_URL` (`https://...`) is configured.
- **Mandatory Runtime Environment Variables:**
  - `NODE_ENV=production`
  - `APP_ENV=dev` | `stage` | `prod`
  - `REQUIRE_SESSION_SECRET=true`
  - `SEED_ADMIN_USERNAME` (explicit, non-predictable in `stage`/`prod`)
  - `SEED_ADMIN_EMAIL` (authorized initial owner Google account email)
  - `FIREBASE_PROJECT_ID` & `VITE_FIREBASE_*` build args matching the target environment project.

---

## 9. Rollback Considerations

- **Application Rollback:** Cloud Run retains previous immutable container revisions; rolling back traffic to a previous revision (`gcloud run services update-traffic ... --to-revisions=...=100`) restores prior application code immediately. Note that any tokens signed under a rotated `SESSION_SECRET` or incremented `tokenVersion` will force affected users to re-authenticate cleanly.
- **Database Schema & Bootstrap Rollback:** Schema changes use additive PostgreSQL structures (`user_accounts`, `rate_limits`, advisory locks). Do **not** roll back `token_version` columns or drop `audit_logs` / `ledger_entries`. If rolling back first-run admin credentials, set `SEED_ADMIN_FORCE_PASSWORD_RESET=true` intentionally only for the emergency job execution and reset immediately afterward to `false`.
- **Legacy Predictable Admins:** If an older `dev` database still has a previously seeded `'admin'` username, either migrate/rename that username cleanly or keep `SEED_ADMIN_USERNAME` out of predictable values in `stage`/`prod` (blocked by CI and `deploy-db.ts` checks).

---

## 10. Production-Readiness Verdict

**Verdict: `Ready After Manual Checks`**

All automated checks (`npm run lint`, `npm run test:unit`, `npm run test:e2e` headless Chromium security/functional suite, `npm run build`, and `npm audit --omit=dev --audit-level=high`) pass in the workspace after final remediation edits, and all confirmed code/CI vulnerabilities (`SEC-001` through `SEC-010`) are implemented and verified by regression tests. Production deployment is ready **after** operators complete the manual environment configuration checks in Section 7 & Section 8 (populating GCP Secret Manager secrets, non-predictable `SEED_ADMIN_USERNAME`, `FIREBASE_PROJECT_ID`/Authorized Domains, HTTPS password-reset webhook receiver if enabled, and a post-deploy Google SSO smoke test on `stage`).

# Code Quality & Architecture Report — TMK UAE Welfare Community Fund

- **Assessment Scope:** Express API (`server.ts`, `src/server/*`), Drizzle/PostgreSQL layer (`src/db/*`), shared frontend helpers (`src/shared/*`), React feature modules (`src/features/*`), and automated tests (`tests/*`).
- **Build & Typecheck Status:** `npm run lint` (`tsc --noEmit`) passes cleanly; `npm run build` (`vite build`) succeeds; `26/26` Vitest unit tests and `7/7` Playwright headless Chrome specs pass.

---

## 1. File Size & Complexity Inventory (Verified `wc -l`)

| File / Layer | Line Count | Assessment |
| --- | ---: | --- |
| `src/server/routes.ts` | **4,824** | **Confirmed Overweight Monolith** — mixes auth, public endpoints, dashboard aggregation, members/roles, dues/payments, attachments, assistance, treasury, FX settlements, audit export, and streets in one factory function. |
| `src/features/auth/AuthPortal.tsx` | 1,236 | High-density view handling landing showcase, public assistance form, request tracker, login, first-run setup, forgot/reset password, and Google SSO. |
| `src/features/assistance/AssistanceView.tsx` | 1,047 | Combines list, submission modal, committee vote panel, payout modal, and admin reasons manager. |
| `src/features/members/MembersView.tsx` | 914 | Combines directory, create/edit member modals, role matrix, account provisioning, and admin reset-token issuance. |
| `src/features/contributions/ContributionsView.tsx` | 906 | Combines dues view, generation form, payment submission/approval/rejection, duplicate detection, and attachments. |
| `src/features/treasury/TreasuryView.tsx` | 810 | Combines ledger overview, manual transactions, reversals, and monthly UAE settlements. |
| `src/features/auth/AccountProfileModal.tsx` | 743 | Combines profile updates, avatar upload, password changes, and language preference. |
| `src/features/dashboard/DashboardView.tsx` | 632 | Dashboard KPI layout & period selectors (charts already cleanly split into `MonthlyContributionTrendsChart.tsx` 291 lines & `SupportRequestsDoughnutChart.tsx` 272 lines). |
| `src/server/seed.ts` | 367 | Cleanly structured reference seed; contains multi-role bootstrap (`ensureDefaultAdminUser`). |
| `src/server/auth.ts` | 299 | Clean middleware + token resolver. |
| `src/server/ledger.ts` | 209 | Clean double-entry core with minor-unit helpers. |
| `src/server/crypto.ts` | 168 | Clean scrypt, HMAC session tokens, constant-time compare. |
| `src/server/upload.ts` | 157 | Clean magic-byte validator and filename sanitizer. |
| `server.ts` | 133 | Clean HTTP bootstrap, headers, CSP, Origin guard, correlation ID middleware. |
| `src/server/rateLimit.ts` | 92 | Clean distributed rate limiter & SSRF validator. |
| `src/server/audit.ts` | 91 | Clean append-only logger with `AsyncLocalStorage` correlation ID & recursive secret redaction. |

---

## 2. Section 3 Code Quality & Architecture Checklist

| Control / Category | Status | Evidence & Location | Recommended Action |
| --- | --- | --- | --- |
| **Route Monolith (`routes.ts > 4,000 lines`)** | **Confirmed** | `src/server/routes.ts` is `4,824` lines (`createApiRouter`). | Split into focused domain routers (`auth`, `public`, `dashboard`, `members`, `contributions`, `attachments`, `assistance`, `treasury`, `audit`, `admin`). |
| **Schema Validation (vs Manual Coercion)** | **Confirmed** | No `zod`/`valibot` schema validation; manual `String(body.x \|\| '').trim()` & `Number(...)` checks repeated across routes (`routes.ts:151-158, 704-759, 855-916, 1512-1528, ...`). | Introduce typed `zod` request schemas per domain module with centralized `400` error formatting. |
| **Type Safety (`any` Usage)** | **Confirmed (Low Risk)** | `routes.ts` contains `19` explicit `: any` annotations (mostly `catch (error: any)` plus `highlights`/`sliderPhotos` `.map((x: any))` at lines `721, 739`, and `locked.rows[0] as Record<string, any>`). UI views have `38` `catch (err: any)` handlers. | Replace `catch (err: any)` with a shared `getErrorMessage(err: unknown)` helper and type JSON payloads / Drizzle raw SQL rows via interfaces. |
| **Error-Handling Consistency** | **Fixed (Core Param Safety) / Needs Standardization** | Validated UUID & ISO date helpers (`routes.ts:68-76`) prevent Postgres `22P02` `500` errors on malformed params; error payloads mostly use `{ error, code? }` cleanly, though some validation catches return `400` directly. | Add Express global error middleware mapping typed `HttpError` subclasses (`400`/`401`/`403`/`404`/`409`) consistently. |
| **Query Efficiency (`N+1` Avoidance)** | **Good / Needs Bounds Check** | `GET /api/assistance` (`3246-3368`) & `GET /api/contributions/payments` (`2148-2276`) & `GET /api/treasury/overview` (`3828-3867`) batch child lookups with `inArray` + `Map`. `GET /api/members` (`1459-1495`) fetches all members unbounded; `GET /api/contributions/payments` scans all `active` rows in memory for duplicate signatures. | Add pagination (`limit`/`offset`) on `GET /api/members` and move duplicate signature detection to a scoped SQL `GROUP BY ... HAVING COUNT(*) > 1` query as dataset grows. |
| **Database Transactions & Concurrency** | **Fixed / Verified** | Financial postings, role removals (`admin` count check), claim setup (`routes.ts:160`), member numbering (`pg_advisory_xact_lock(914201)` at `1533`), payment approvals/reversals, assistance voting/payouts, and FX settlements execute inside `db.transaction` with `FOR UPDATE` row locks. | Keep `FOR UPDATE` lock ordering consistent (transaction header -> child entity) across future mutations. |
| **Frontend State & Token Storage Safety** | **Fixed / Verified** | `src/shared/api/client.ts:1-16` keeps bearer tokens strictly in memory; `localStorage` in `src/App.tsx:54-102` stores only UI theme & language (`vwcf_lang`, `vwcf_theme`). Zero `dangerouslySetInnerHTML`/`innerHTML` occurrences. | Break `AuthPortal.tsx` (`1,236` lines) into `LandingShowcase`, `PublicAssistanceForm`, `RequestTrackerPanel`, and `SignInPanel`. |
| **Environment Configuration Consistency** | **Fixed** | `.env.example`, `.env.dev.example`, `.env.stage.example`, `.env.prod.example` align with `src/db/index.ts`, `src/server/crypto.ts`, and `src/server/seed.ts`. Stage/Prod Cloud Run flags enforce `REQUIRE_SESSION_SECRET=true`. | Keep Cloud SQL UNIX socket vs TCP configuration parity documented in `DEPLOY_CREDENTIALS_GUIDE.md`. |
| **Build & CI Hygiene** | **Needs Lockfile + Dependency Audit Triage** | CI runs `npm run lint`, `npm audit --omit=dev --audit-level=high`, `npm run test:unit`, `npm run build`, `npm run db:deploy`, and Playwright Chrome E2E. However, repository uses `bun.lock` without `package-lock.json` (`Dockerfile` & CI fall back to `npm install`). | Commit a synchronized `package-lock.json` so `npm ci` runs deterministically in Docker and GitHub Actions. |

---

## 3. Recommended Modularization Architecture

```text
src/server/
  middleware/
    correlation.ts      # Request UUID binding + X-Request-Id
    securityHeaders.ts  # CSP, HSTS, Origin guard
    errorHandler.ts     # AppError subclasses + structured 500 masking
  schemas/
    auth.schema.ts      # zod schemas for login, setup, reset, profile
    finance.schema.ts   # zod schemas for payments, payouts, FX settlements
    governance.schema.ts
  routes/
    index.ts            # mounts domain routers under /api
    auth.routes.ts
    public.routes.ts
    dashboard.routes.ts
    members.routes.ts
    contributions.routes.ts
    attachments.routes.ts
    assistance.routes.ts
    treasury.routes.ts
    audit.routes.ts
    admin.routes.ts
```

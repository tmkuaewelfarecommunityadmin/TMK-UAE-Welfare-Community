# GCP, GitHub & Infrastructure Security Verification Checklist

- **Date:** 19 December 2026
- **Note:** Source code alone cannot prove live cloud or GitHub configuration. Run the safe read-only commands below against `dev`, `stage`, and `prod` and record **Verified** / **Failed** / **Not verified**. **Never print or commit secret values.**

---

## 1. Repository & GitHub Supply Chain

| Control | Status | Safe Verification Method |
|---|---|---|
| Exact `main` commit SHA matches reviewed build | `Not verified` (`.git` absent in container) | `git rev-parse HEAD` & compare to Cloud Run image tag |
| Single authoritative lockfile (`package-lock.json`, no `bun.lock`) | `Verified` | Confirmed `/bun.lock` deleted; `Dockerfile` & CI run `npm ci --no-audit --no-fund` |
| Blocking prod `npm audit --omit=dev --audit-level=high` (no `\|\| true`) | `Verified` | `.github/workflows/deploy-pipeline.yml:101–106` |
| GitHub Actions pinned to full commit SHAs (not `@v2`/`@v4`) | `Failed` (uses major tags) | Inspect `uses:` lines in `/.github/workflows/deploy-pipeline.yml`; pin via Dependabot/Renovate |
| Workflow least-privilege `permissions` (`contents: read`, `id-token: write`) | `Verified` | `.github/workflows/deploy-pipeline.yml:24–26` |
| WIF/OIDC used instead of long-lived SA JSON keys | `Verified` (workflow) / `Not verified` (GCP IAM) | Verify `workload_identity_provider` condition restricts repo + environment ref |
| Branch protection on `main` + required reviews + status checks | `Not verified` | GitHub Settings -> Branches -> Rulesets |
| GitHub Environments (`stage`, `production`) require manual reviewers | `Not verified` | GitHub Settings -> Environments |
| Secret scanning, Push protection, CodeQL/SAST & Dependency Review | `Not verified` | GitHub Settings -> Code security and analysis |

## 2. Cloud Run Service & Jobs

| Control | Status | Safe Verification Command (read-only) |
|---|---|---|
| Runs as non-root `USER node` on port `3000` | `Verified` (Dockerfile) | `Dockerfile:39–40` |
| Base images pinned to SHA256 digest | `Failed` (uses `node:22-slim`) | `docker buildx imagetools inspect node:22-slim` and pin digest |
| Dedicated least-privilege runtime service account (not default compute SA) | `Not verified` | `gcloud run services describe vwcf-prod --region=REGION --format='value(spec.template.spec.serviceAccountName)'` |
| Separation of runtime, deploy, and DB-migration service accounts | `Not verified` | Compare IAM bindings on `vwcf-prod`, `vwcf-db-deploy-prod`, and WIF deploy SA |
| Ingress policy, HTTPS redirect, max/min instances & concurrency | `Not verified` | `gcloud run services describe vwcf-prod --region=REGION --format='yaml(metadata.annotations,spec.template.spec.containerConcurrency)'` |
| Required env vars set (`NODE_ENV=production`, `APP_ENV=prod`, `APP_URL`, `REQUIRE_SESSION_SECRET=true`, `GOOGLE_CLIENT_ID`, optional `SEED_SUPER_ADMIN_EMAIL`) | `Not verified` | `gcloud run services describe vwcf-prod --region=REGION --format='yaml(spec.template.spec.containers[0].env)'` *(check names only, never print secret values)* |

## 3. Cloud SQL (PostgreSQL)

| Control | Status | Safe Verification Method |
|---|---|---|
| Connected via Cloud SQL Auth Proxy / Unix socket (`/cloudsql/...`) | `Verified` (workflow) / `Not verified` (instance) | `gcloud sql instances describe INSTANCE --format='yaml(settings.ipConfiguration)'` |
| Public IP disabled or tightly restricted; TLS enforced if TCP used | `Not verified` | Check `ipv4Enabled` and `requireSsl` / `sslMode` |
| Automated daily backups, PITR enabled, deletion protection enabled | `Not verified` | `gcloud sql instances describe INSTANCE --format='yaml(settings.backupConfiguration,settings.deletionProtectionEnabled)'` |
| Runtime `SQL_USER` cannot `UPDATE`/`DELETE`/`TRUNCATE` `audit_logs` or `ledger_entries` | `Not verified` (script fixed) | Connect as runtime `SQL_USER` in **staging** and verify `has_table_privilege(current_user, 'public.audit_logs', 'DELETE')` = `false` and `has_table_privilege(current_user, 'public.ledger_entries', 'UPDATE')` = `false` |
| Runtime `SQL_USER` only has `UPDATE (status)` on `fund_transactions` | `Not verified` (script fixed) | Verify `has_column_privilege(current_user, 'public.fund_transactions', 'status', 'UPDATE')` = `true` and `'transaction_date'` = `false` |
| Separate DB instances/databases for `dev`, `stage`, `prod` | `Not verified` | Compare `SQL_DB_NAME` and `CLOUDSQL_INSTANCE_CONNECTION_NAME` per GitHub Environment |

## 4. Google Cloud Storage (Private Attachments)

| Control | Status | Safe Verification Command (read-only) |
|---|---|---|
| Public access prevention enforced (`enforced`) | `Not verified` | `gcloud storage buckets describe gs://BUCKET --format='value(iamConfiguration.publicAccessPrevention)'` |
| Uniform bucket-level access enabled (`true`) | `Not verified` | `gcloud storage buckets describe gs://BUCKET --format='value(iamConfiguration.uniformBucketLevelAccess.enabled)'` |
| No `allUsers` or `allAuthenticatedUsers` IAM bindings | `Not verified` | `gcloud storage buckets get-iam-policy gs://BUCKET` |
| Runtime SA scoped strictly to own environment bucket (`objectAdmin` or minimal create/read/delete) | `Not verified` | Inspect bucket-level IAM policy per env (`dev`, `stage`, `prod`) |
| Separate bucket per environment (no cross-env confusion) | `Not verified` | Verify `GCS_BUCKET_NAME` differs across `dev`, `stage`, `prod` |
| Object versioning / retention / soft-delete / lifecycle rules configured | `Not verified` | `gcloud storage buckets describe gs://BUCKET --format='yaml(versioning,retentionPolicy,softDeletePolicy)'` |
| Object key traversal guard (`validateGcsObjectKey`) | `Verified` | `src/server/gcs.ts:19–35` & `tests/unit/security.test.ts` |

## 5. Google OAuth (formerly Firebase Auth) & Secret Manager

| Control | Status | Safe Verification Method |
|---|---|---|
| OAuth Authorized JavaScript Origins match exact `dev`/`stage`/`prod` URLs only | `Not verified` | Google Cloud Console -> APIs & Services -> Credentials -> OAuth 2.0 Client ID |
| Separate OAuth Client IDs per environment (recommended) | `Not verified` | Compare `GOOGLE_CLIENT_ID` per GitHub Environment |
| Secret Manager holds unique `SESSION_SECRET` (>= 32 chars), `SQL_PASSWORD`, `SQL_ADMIN_PASSWORD`, `SEED_ADMIN_PASSWORD`, optional `PASSWORD_RESET_WEBHOOK_SECRET` per env | `Not verified` | `gcloud secrets list --project=PROJECT` *(metadata only; never print payloads)* |
| Rotation policy configured for `SESSION_SECRET`, DB passwords & webhook secret | `Not verified` | Inspect Secret Manager rotation schedules & document re-login impact |
| Legacy Firebase project disabled/cleaned up if no longer used | `Not verified` | Confirm no active Firebase Hosting/Auth rules remain exposed |

## 6. Post-Deploy Smoke Checks (Stage Only, Synthetic Accounts)

- Verify `GET /api/health/ready` returns `200`.
- Verify response headers on `/` and `/api/health` include `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, `Content-Security-Policy` with `frame-ancestors 'none'`.
- Smoke-test live Google SSO sign-in, cross-member `403`, and password-session `403 SSO_REQUIRED` on privileged actions.
- Confirm runtime `SQL_USER` is denied `UPDATE`/`DELETE` on `audit_logs` and `ledger_entries`.
- Confirm Cloud Run logs contain no secrets, tokens, passwords, or full base64 attachments.

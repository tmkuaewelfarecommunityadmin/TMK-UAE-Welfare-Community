# Google AI Studio Implementation Prompt

## TMK UAE Welfare Community --- Google Cloud Cost and Architecture Optimization

### Role

Act as a Senior Google Cloud Architect, Staff Backend Engineer,
PostgreSQL Performance Engineer, and Application Security Engineer.

You are working on the existing repository:

`https://github.com/tmkuaewelfarecommunityadmin/TMK-UAE-Welfare-Community`

Your task is to optimize the current Google Cloud architecture with
**minimal changes and no unnecessary migration**.

Do not redesign the application, replace its framework, change its
business workflows, or introduce new infrastructure unless the
repository evidence proves it is necessary.

------------------------------------------------------------------------

# 1. Existing architecture and constraints

The current deployment is understood to be:

-   Frontend: React + TypeScript + Vite.
-   Backend: Node.js + Express.
-   Database: PostgreSQL on Google Cloud SQL.
-   Database instance: `db-f1-micro`.
-   Backend hosting: Google Cloud Run.
-   Cloud SQL and Cloud Run region: expected to be `asia-south1`
    (Mumbai); verify actual deployment configuration before changing
    anything.
-   High Availability: currently disabled or not confirmed.
-   Authentication: Firebase Authentication is used by the application.
-   File types: documents, images and voice notes.
-   Expected stored files: approximately 1--5 GB.
-   Download frequency: occasional.
-   Expected community size: fewer than 100 members.
-   The application handles member information, contributions,
    assistance requests, approvals, settlements, expenses and audit
    records.

The application must continue to support its existing roles,
permissions, workflows, API contracts, data model relationships and user
experience.

### Important constraints

1.  Do not migrate away from Cloud Run.
2.  Do not migrate away from Cloud SQL/PostgreSQL.
3.  Do not introduce Kubernetes, Redis, a separate file server, or
    another database without a demonstrated requirement.
4.  Do not enable Cloud SQL High Availability automatically. Explain the
    availability trade-off and leave the decision to the owner.
5.  Do not delete or overwrite existing user data.
6.  Do not remove legacy columns or tables until a verified, reversible
    migration is complete and the owner explicitly approves destructive
    cleanup.
7.  Do not hardcode credentials, project IDs, bucket names, secrets or
    service-account keys.
8.  Never make the Cloud Storage bucket public.
9.  Preserve all existing authentication, authorization, RBAC, audit and
    financial-integrity controls.
10. Do not claim a deployment, test, migration or cost saving succeeded
    unless it was actually executed and verified.

------------------------------------------------------------------------

# 2. Repository inspection --- mandatory before coding

Inspect the current branch and record the commit SHA.

Inspect at least:

-   `src/db/index.ts`
-   `src/db/schema.ts`
-   `src/server/upload.ts`
-   Attachment upload and download routes/controllers
-   User avatar upload and retrieval paths
-   Landing-page image/settings upload and retrieval paths
-   Cloud Run deployment workflow under `.github/workflows/`
-   Dockerfile and build configuration
-   Environment variable examples and configuration validation
-   Existing tests for uploads, downloads, permissions and database
    behavior
-   Any database migration scripts and seed/bootstrap logic

Search the entire repository for:

-   `SQL_POOL_MAX`
-   `file_data_base64`
-   `avatar_data_url`
-   Base64 conversion and data URLs
-   `ensureReferenceData`
-   `new Pool`
-   Cloud SQL Unix socket paths
-   Cloud Run max/min instances, CPU, memory and concurrency settings
-   Attachment routes and signed URL handling

### Baseline report

Before making changes, create `ARCHITECTURE_BASELINE.md` containing:

-   Current architecture and verified regions.
-   Current Cloud Run settings, if discoverable.
-   Current Cloud SQL settings, if discoverable.
-   Current database pool configuration.
-   All database columns that store file bytes or Base64 data.
-   All upload and download code paths.
-   Existing authentication and authorization checks.
-   Existing tests relevant to the changes.
-   Unknown settings that require owner confirmation.

Clearly distinguish repository facts from assumptions. Do not invent
values that are only configured in the Google Cloud Console.

------------------------------------------------------------------------

# 3. Workstream A --- Cloud Run and PostgreSQL connection optimization

## Objective

Prevent Cloud Run scaling from opening too many PostgreSQL connections
against the small `db-f1-micro` Cloud SQL instance.

### Current finding to verify

The current `src/db/index.ts` reportedly uses:

``` ts
max: Number(process.env.SQL_POOL_MAX) || 10
```

Verify this exact code and all pool creation paths before changing it.

### Required changes

1.  Make the pool size configurable through `SQL_POOL_MAX`.
2.  Set the recommended initial deployment value to `3`, not an
    unconditional hardcoded value.
3.  Keep pool creation at application/process scope; never create a new
    pool for every HTTP request.
4.  Configure reasonable idle and connection timeouts, based on the
    existing driver and library versions.
5.  Ensure graceful shutdown closes the pool when the Cloud Run instance
    receives a termination signal.
6.  Ensure startup failures are logged safely and do not leak connection
    strings or credentials.
7.  Do not add a connection pool proxy unless metrics demonstrate it is
    required.
8.  Confirm the Cloud SQL Unix socket / Cloud SQL integration remains
    supported.

### Cloud Run initial configuration recommendation

Where deployment configuration is managed by this repository, propose or
implement the following conservative initial settings:

  Setting                                                                Initial value
  -------------------------------- ---------------------------------------------------
  Minimum instances                                                                  0
  Maximum instances                                                                  3
  CPU                                                                           1 vCPU
  Memory                                              512 MiB, subject to actual usage
  Concurrency                                                                       20
  Database pool max per instance                                                     3
  Billing                            Request-based, if supported by current deployment

Do not silently overwrite existing production settings. If the
deployment workflow does not own a setting, document the exact Console
or `gcloud` change for owner approval.

### Connection budget

Document the expected application connection ceiling:

`maximum Cloud Run instances × SQL_POOL_MAX`

For the proposed starting values:

`3 × 3 = 9 application connections`

Leave capacity for migrations, administration and other database
clients. Verify Cloud SQL connection limits rather than assuming a
limit.

### Startup reference data

Inspect `ensureReferenceData()` and similar startup initialization.
Avoid repeated expensive writes or race conditions every time Cloud Run
scales out. Preserve correctness and idempotency. Do not move essential
initialization into a background process without a safe deployment
strategy.

------------------------------------------------------------------------

# 4. Workstream B --- Move attachment bytes from PostgreSQL to Cloud Storage

## Objective

Store actual documents, images and voice-note bytes in a private Google
Cloud Storage bucket, while keeping metadata and authorization
relationships in PostgreSQL.

### Current finding to verify

The current schema reportedly contains `file_data_base64` in the
attachments table. Other possible Base64 fields include
`avatar_data_url` and landing-page image settings. Verify all of them
and every code path before implementing.

### Target architecture

-   Cloud Storage: actual file bytes.
-   Cloud SQL: metadata, ownership, entity association, object key,
    size, MIME type and audit information.
-   Cloud Run: authentication, authorization, validation, upload
    orchestration and download authorization.
-   React client: continue using the existing API unless a carefully
    justified signed-URL flow is approved.

### Bucket requirements

Recommend one private regional bucket in `asia-south1`, with:

-   Uniform bucket-level access.
-   Public access prevention enabled.
-   Least-privilege service account IAM.
-   No service-account JSON keys stored in the repository.
-   Object names generated by the backend, not trusted from user
    filenames.
-   Lifecycle rules only where retention policy permits.
-   No automatic deletion of financial evidence or welfare-request
    attachments without an approved retention policy.

Use a configurable environment variable such as:

`GCS_BUCKET_NAME`

Do not invent a production bucket name. Update `.env.example` with a
placeholder only.

### Metadata schema

Design the smallest safe additive schema change. Reuse existing IDs and
relationships wherever possible.

The target metadata should include, as appropriate:

-   Existing attachment ID.
-   Entity type and entity ID.
-   Original display filename.
-   Validated MIME type.
-   File size in bytes.
-   Storage object key.
-   Uploader user ID.
-   Created timestamp.
-   Existing audit/ownership fields.

Prefer a nullable `storage_object_key` while legacy Base64 records still
exist. Do not make a destructive schema change in the first migration.

### Upload requirements

1.  Preserve existing authentication and entity-level authorization.
2.  Validate maximum file size.
3.  Validate extension, declared MIME type and actual file
    signature/magic bytes.
4.  Do not trust client-provided filename, content type or object key.
5.  Generate unpredictable object keys.
6.  Upload bytes to the private bucket.
7.  Insert metadata into PostgreSQL only after successful object upload.
8.  If the database insert fails, attempt to delete the just-uploaded
    object.
9.  Prevent duplicate or orphaned uploads where practical.
10. Preserve existing API response contracts unless a versioned change
    is necessary.
11. Do not log file contents, signed URLs, tokens or personal
    information.

### Download requirements

1.  Authenticate the requester.
2.  Re-run existing entity-level RBAC/ownership checks.
3.  Do not expose public object URLs.
4.  Either stream the file through the existing Express route or
    generate a short-lived signed URL after authorization.
5.  Set safe `Content-Type` and `Content-Disposition` headers.
6.  Use safe filename encoding and prevent header injection.
7.  Do not allow a user to download another member's private document by
    changing an attachment ID.
8.  Keep audit logging consistent with current policy.
9.  Ensure signed URLs have short expiration and are never written to
    logs.

Prefer the approach that makes the smallest safe change to the current
frontend and API. Explain the trade-offs between proxy streaming and
signed URLs. Signed URLs do not remove internet egress charges.

### File categories

Inspect and plan for:

-   Assistance request attachments.
-   Contribution/payment evidence.
-   Voice notes.
-   Member avatars.
-   Landing-page or configuration images.

Do not assume every Base64 field should be migrated in the same release.
Prioritize attachments first; move avatars and landing images in a later
phase if safe.

------------------------------------------------------------------------

# 5. Workstream C --- Safe migration of existing Base64 attachments

Implement a non-destructive, restartable migration.

### Required migration phases

**Phase 1 --- Additive schema**

-   Add nullable object-key metadata.
-   Keep legacy Base64 columns.
-   Ensure old and new records can be read during transition.

**Phase 2 --- New uploads**

-   New uploads use Cloud Storage.
-   Existing Base64 attachments remain downloadable.

**Phase 3 --- Backfill utility**

Create an idempotent migration script that:

1.  Reads records with Base64 content and no storage object key.
2.  Validates Base64 and file signature.
3.  Uploads the bytes to a deterministic or safely generated object key.
4.  Verifies object existence, size and preferably checksum.
5.  Updates the corresponding database record only after successful
    verification.
6.  Supports dry-run mode.
7.  Supports batching and restart/resume.
8.  Does not print file contents or sensitive data.
9.  Records counts of success, skipped and failed records.
10. Does not delete legacy Base64 data.

**Phase 4 --- Verification**

Provide a report comparing:

-   Total legacy attachment records.
-   Migrated records.
-   Failed records.
-   Missing objects.
-   Size/checksum mismatches.
-   Records still using legacy Base64.

**Phase 5 --- Cleanup**

Do not implement destructive cleanup in this task. Provide a separate
migration proposal and require explicit owner approval after backups and
restore testing.

------------------------------------------------------------------------

# 6. Workstream D --- Security and financial data protection

These changes must not weaken existing controls.

Verify and preserve:

-   Firebase authentication verification on backend routes.
-   RBAC and entity-level ownership checks.
-   Committee approval rules.
-   Treasurer-only settlement/payout permissions.
-   Auditor access restrictions.
-   Audit trail behavior.
-   Immutable/append-only financial records where implemented.
-   Safe handling of member and beneficiary personal information.

For Cloud Storage:

-   Use a dedicated runtime service account with minimum required
    permissions.
-   Do not use Owner or Editor roles for the application service
    account.
-   Do not expose bucket access to unauthenticated users.
-   Never trust object keys submitted by the client.
-   Validate file signatures and size server-side.
-   Avoid logging personal data or signed URLs.

Do not change financial calculations, approval thresholds, ledger
semantics or audit behavior as part of this infrastructure optimization.

------------------------------------------------------------------------

# 7. Workstream E --- Observability and operational safety

Add or document practical monitoring for:

### Cloud Run

-   Request count.
-   Request latency (p50, p95 and p99 where available).
-   4xx and 5xx rates.
-   Instance count.
-   CPU utilization.
-   Memory utilization.
-   Container restarts and startup failures.

### Cloud SQL

-   CPU utilization.
-   Memory utilization.
-   Active connections.
-   Connection saturation.
-   Storage utilization.
-   Query latency and slow queries.
-   Backup success and retention.
-   Database errors.

### Cloud Storage

-   Stored bytes.
-   Object count.
-   Upload/download failures.
-   Egress volume.
-   Operation counts.

Use structured logs and avoid sensitive values. Do not introduce a paid
third-party monitoring platform.

Create `OPERATIONS_RUNBOOK.md` with:

-   How to inspect Cloud Run and Cloud SQL metrics.
-   How to investigate connection exhaustion.
-   How to investigate slow requests.
-   How to restore a Cloud SQL backup.
-   How to verify a Cloud Storage object.
-   How to respond to a failed file migration.
-   How to roll back application code safely.

------------------------------------------------------------------------

# 8. Workstream F --- Cost estimate and cost controls

Create `CLOUD_COST_ESTIMATE.md`.

Use the following planning assumptions, and clearly label them as
estimates rather than guaranteed prices:

-   Region: `asia-south1`.
-   Cloud SQL: `db-f1-micro`.
-   Cloud SQL SSD storage: 10 GB assumption, unless actual configuration
    is discoverable.
-   Used backups: 5 GB assumption.
-   Cloud Storage: 1--5 GB Standard regional storage.
-   Monthly downloads: 5--10 GB.
-   Cloud Run: low traffic, request-based billing, minimum instances 0,
    maximum instances 3.
-   Currency: show USD and approximate INR, with exchange-rate date and
    source if using a live rate.

Previously calculated indicative planning figures:

  Component                                              Indicative monthly cost
  ----------------------------------------------- ------------------------------
  Cloud SQL `db-f1-micro` compute                                       \~\$7.67
  10 GB SSD storage                                                     \~\$1.70
  5 GB used backups                                                     \~\$0.40
  Cloud SQL subtotal                                                    \~\$9.77
  Cloud Storage, 5 GB plus occasional downloads                 \~\$0.70--\$1.30
  Cloud Run                                         \$0--\$5+ planning allowance
  Indicative total                                           \~\$10.47--\$16.07+

These figures are not a billing quote. Re-check current official Google
Cloud regional pricing and free-tier eligibility. Do not assume the
Cloud Storage free tier applies to `asia-south1`. Clearly list
exclusions such as taxes, logging, networking, PITR/backup growth,
Firebase services and additional egress.

### Cost controls

Recommend:

-   Cloud Billing budget and alert thresholds.
-   Cloud Run min instances 0 unless cold-start requirements justify
    otherwise.
-   Cloud Run max instances initially 3, after verifying expected load.
-   Database pool max initially 3.
-   Standard regional storage for infrequently but occasionally accessed
    files.
-   No Nearline/Coldline/Archive for active welfare evidence unless
    access and retention patterns justify it.
-   Avoid unnecessary VPC connectors and always-on services.
-   Monitor egress rather than assuming signed URLs make downloads free.

Do not change database machine size or enable HA without presenting the
cost and operational trade-off for owner approval.

------------------------------------------------------------------------

# 9. Testing requirements

Add or update automated tests for:

### Database pool

-   Configurable pool size.
-   Invalid environment values.
-   Pool initialized once.
-   Graceful shutdown.
-   No pool creation per request.

### Uploads

-   Authenticated authorized upload succeeds.
-   Unauthenticated upload rejected.
-   Unauthorized entity upload rejected.
-   Oversized upload rejected.
-   Invalid MIME/signature rejected.
-   Object upload succeeds and metadata is stored.
-   Database failure triggers object cleanup.
-   Duplicate/retry behavior is safe.

### Downloads

-   Authorized user can download.
-   Unauthorized user cannot download.
-   Member cannot access another member's private attachment.
-   Unknown attachment returns safe not-found response.
-   Signed URL, if used, is short-lived and generated only after
    authorization.
-   No signed URL or secret is logged.

### Migration utility

-   Dry-run makes no changes.
-   Valid legacy record migrates.
-   Invalid Base64 is reported safely.
-   Existing object is not duplicated on retry.
-   Database update occurs only after object verification.
-   Failed upload leaves legacy data intact.
-   Batch restart resumes safely.

Run the repository's actual scripts for:

-   Type checking.
-   Unit tests.
-   Integration tests.
-   Playwright/e2e tests if configured.
-   Production build.
-   Linting.

Report exact commands, exit codes and test counts. Do not claim tests
passed unless executed.

------------------------------------------------------------------------

# 10. Delivery phases and approval gates

Work incrementally. Do not make all changes in one unreviewable patch.

## Phase 0 --- Inspect and report

-   Inspect the current repository and commit.
-   Create `ARCHITECTURE_BASELINE.md`.
-   Identify exact files and proposed changes.
-   List risks and unknown Cloud Console settings.
-   Do not modify code yet.

## Phase 1 --- Low-risk connection and Cloud Run improvements

-   Implement configurable pool size and safe lifecycle.
-   Update deployment configuration only where the repository owns it.
-   Add tests.
-   Provide exact Google Cloud Console or `gcloud` instructions for
    settings outside the repository.

## Phase 2 --- Cloud Storage integration

-   Add Cloud Storage client integration.
-   Add configuration validation.
-   Add private object upload and authorized download.
-   Keep existing API compatibility where possible.
-   Add tests.

## Phase 3 --- Additive schema and backfill

-   Add nullable object key.
-   Implement restartable dry-run-capable migration utility.
-   Keep legacy data.
-   Produce migration verification report.

## Phase 4 --- Documentation and release readiness

Create:

-   `ARCHITECTURE_BASELINE.md`
-   `CLOUD_COST_ESTIMATE.md`
-   `OPERATIONS_RUNBOOK.md`
-   `CLOUD_STORAGE_MIGRATION_GUIDE.md`
-   `IMPLEMENTATION_REPORT.md`

`IMPLEMENTATION_REPORT.md` must include:

-   Commit SHA reviewed.
-   Files changed.
-   Summary of code changes.
-   Database migration details.
-   Environment variables added/changed.
-   IAM permissions required.
-   Tests executed and exact results.
-   Deployment steps.
-   Rollback steps.
-   Known limitations.
-   Owner decisions still required.

### Approval gates

Stop and request approval before:

-   Applying production database migrations.
-   Creating or changing production Cloud Storage buckets.
-   Changing production Cloud Run scaling or resources.
-   Changing Cloud SQL machine type, storage, backups or HA.
-   Deleting legacy Base64 data.
-   Changing public API contracts or authentication behavior.

------------------------------------------------------------------------

# 11. Acceptance criteria

The work is complete only when:

1.  Existing application features and workflows remain functional.
2.  No unnecessary platform or database migration is introduced.
3.  Database pool size is configurable and safely bounded.
4.  Cloud Run scaling cannot create an uncontrolled number of database
    connections.
5.  New attachment bytes are stored in private Cloud Storage, not
    PostgreSQL.
6.  PostgreSQL retains the metadata and authorization relationships.
7.  Existing Base64 attachments remain accessible during migration.
8.  Migration is restartable, verifiable and non-destructive.
9.  Object access always passes backend authorization.
10. Existing RBAC, audit and financial integrity behavior is preserved.
11. Tests and production build are executed and reported truthfully.
12. Cost estimates distinguish verified configuration from assumptions.
13. Rollback instructions are documented.

------------------------------------------------------------------------

# 12. Final instruction

Start with **Phase 0 only**. Inspect the repository and produce the
baseline report and implementation plan first. Do not change code, run
production migrations, create cloud resources or deploy anything until
the plan is presented for review.

When approved, proceed phase by phase. Prefer the smallest safe diff,
reuse existing libraries and patterns, and explain every new dependency
and recurring cloud cost.

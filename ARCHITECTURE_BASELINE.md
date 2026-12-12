# Architecture Baseline Report — TMK UAE Welfare Community

## 1. Project Overview & Region
- **Repository:** TMK UAE Welfare Community (React + TypeScript + Vite frontend, Node.js + Express backend)
- **Database:** PostgreSQL on Google Cloud SQL (`db-f1-micro`)
- **Hosting:** Google Cloud Run (`asia-south1` Mumbai region planned / verified)
- **Authentication:** Firebase Auth / Session Token Auth (multi-role RBAC: Admin, Committee Member, Treasurer, Member, Auditor)

## 2. Database Connection Pool Configuration (`src/db/index.ts`)
- Currently uses `pg.Pool` with `max: Number(process.env.SQL_POOL_MAX) || 10`.
- Connection timeout: `15000ms`.
- Supports both `DATABASE_URL` connection strings and explicit `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_PORT`.
- Supports Cloud SQL Unix sockets when `SQL_HOST` starts with `/`.

## 3. Database Schema & File Storage (`src/db/schema.ts`)
- **Attachments table (`attachments`):**
  - Columns: `id` (uuid PK), `entity_type` (text), `entity_id` (uuid), `file_name` (text), `mime_type` (text), `size_bytes` (integer), `file_data_base64` (text — **stores actual Base64 bytes in PostgreSQL**), `uploaded_by_user_id` (uuid), `created_at` (timestamp).
- **User Accounts (`user_accounts`):**
  - Column: `avatar_data_url` (text — stores base64 avatar images).
- **Site Settings (`site_settings`):**
  - Columns: `logo_data_url` (text), `slider_photos` (jsonb array containing base64 images).

## 4. Upload & Download Paths (`src/server/upload.ts` & `src/server/routes.ts`)
- **Upload validators:** Strict magic-byte/binary signature detection for PNG, JPEG, WEBP, PDF, and audio recordings (WebM, Ogg, MP4/M4A, MP3, WAV).
- **Attachment retrieval:** `/api/attachments/:id` streams decrypted base64 bytes directly from PostgreSQL with strict RBAC / entity ownership checks and `X-Content-Type-Options: nosniff`.

## 5. Summary of Proposed Optimizations
1. **Connection Pool Optimization:** Make `SQL_POOL_MAX` default to `3` for small `db-f1-micro` instances to prevent connection exhaustion under Cloud Run scaling.
2. **Cloud Storage Integration (GCS):** Add private bucket support (`GCS_BUCKET_NAME`) for storing actual attachment files while keeping metadata and auth checks in PostgreSQL.
3. **Non-destructive Migration:** Keep legacy `file_data_base64` columns intact while supporting GCS storage, with a backfill script for phased migration.

# Cloud Storage Migration Guide — TMK UAE Welfare Community

## 1. Overview
This guide documents the architecture and operational steps for migrating attachment storage from PostgreSQL base64 columns (`attachments.file_data_base64`) to a private Google Cloud Storage (GCS) bucket, while preserving database metadata, entity associations, and RBAC security controls.

## 2. Target GCS Bucket Configuration
- **Region:** `asia-south1` (Mumbai)
- **Access Control:** Uniform bucket-level access enabled.
- **Public Access Prevention:** Enforced (public access blocked).
- **Service Account IAM:** Least privilege (`roles/storage.objectAdmin` for the runtime service account).

## 3. Migration Phases
1. **Phase 1 (Additive Schema):** Add optional `storage_object_key` columns while keeping `file_data_base64` active for zero-downtime transition.
2. **Phase 2 (Dual Support):** New uploads write directly to GCS and store the object key in metadata; legacy records continue to stream from base64 columns.
3. **Phase 3 (Backfill Script):** Run an idempotent background batch script to stream legacy base64 records into GCS objects and update database object keys upon verification.
4. **Phase 4 (Cleanup):** After full verification and backup restoration testing, drop legacy base64 columns.

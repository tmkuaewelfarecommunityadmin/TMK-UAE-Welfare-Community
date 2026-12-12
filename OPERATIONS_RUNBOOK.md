# Operations Runbook — TMK UAE Welfare Community

## 1. Inspecting Cloud Run & Cloud SQL Metrics
- **Cloud Run:** Monitor request count, container CPU/memory utilization, and p95/p99 latency via Google Cloud Console -> Cloud Run -> Metrics.
- **Cloud SQL:** Monitor active database connections, CPU/memory saturation, and slow queries via Google Cloud Console -> Cloud SQL -> Insights.

## 2. Investigating Connection Exhaustion
- If Cloud SQL connection errors occur (`remaining connection slots are reserved for roles with SUPERUSER`), check active Cloud Run instances and verify `SQL_POOL_MAX` is set to `3` per instance.
- Run `SELECT count(*), client_addr FROM pg_stat_activity GROUP BY client_addr;` to inspect active client connections.

## 3. Cloud SQL Backup & Restore
- Automated daily backups are configured on Cloud SQL.
- To restore a backup: Go to Cloud SQL -> Backups -> Restore instance and select the target point in time.

## 4. Rollback & Emergency Procedures
- **Application Rollback:** Revert the Cloud Run service revision in Cloud Run -> Revisions to roll back to a stable container image instantly.
- **Database Rollback:** Use Cloud SQL point-in-time recovery (PITR) if an accidental data corruption event occurs.

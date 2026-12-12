# Cloud Cost Estimate — TMK UAE Welfare Community

## 1. Planning Assumptions & Region
- **Region:** `asia-south1` (Mumbai, India)
- **Currency:** USD (approximate INR equivalents based on prevailing exchange rates)

## 2. Estimated Monthly Costs (Planning Estimates)

| Component | Resource / Configuration | Estimated Monthly Cost (USD) |
| :--- | :--- | :--- |
| **Cloud SQL** | `db-f1-micro` shared-core instance | ~$7.67 |
| **Cloud SQL Storage** | 10 GB SSD Persistent Disk | ~$1.70 |
| **Cloud SQL Backups** | 5 GB automated backups | ~$0.40 |
| **Cloud Storage** | 5 GB Standard Regional Bucket + Egress | ~$0.70 – $1.30 |
| **Cloud Run** | Min instances 0, Max instances 3 (low traffic) | $0.00 – $5.00+ |
| **Estimated Total** | | **~$10.47 – $16.07+ / month** |

*Note: These figures are indicative planning estimates and exclude taxes, Cloud Logging ingestion charges, network egress beyond free tier allowances, and Firebase services.*

## 3. Recommended Cost Controls
- Set `SQL_POOL_MAX=3` and Cloud Run max instances to `3` to limit active connections against `db-f1-micro`.
- Configure Google Cloud Billing budgets and email alerts.
- Keep Cloud Run minimum instances at `0` to avoid idle charges while scaling to zero.

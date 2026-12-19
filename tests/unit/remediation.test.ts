import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { getAccountBalances, postBalancedTransaction, toMinorUnits } from '../../src/server/ledger.ts';
import {
  getConfiguredAdminUsername,
  getInitialOwnerEmail,
  isPredictableAdminUsername,
} from '../../src/server/seed.ts';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('Second-Round Security Remediation & Financial Integrity Checks', () => {
  it('enforces lockfile, package manager hygiene, and blocking vulnerability audit across CI and Dockerfile (SEC-001)', () => {
    expect(fs.existsSync(path.resolve(process.cwd(), 'package-lock.json'))).toBe(true);
    expect(fs.existsSync(path.resolve(process.cwd(), 'bun.lock'))).toBe(false);
    const dockerignore = readRepoFile('.dockerignore');
    expect(dockerignore).toContain('bun.lock');

    const workflow = readRepoFile('.github/workflows/deploy-pipeline.yml');
    expect(workflow).toContain('npm ci --no-audit --no-fund');
    expect(workflow).toContain('npm audit --omit=dev --audit-level=high');
    expect(workflow).toContain('continue-on-error: true');
    expect(workflow).toContain('npm audit --audit-level=high');
    expect(workflow).not.toMatch(/npm audit[^\n]*\|\|\s*true/);
    expect(workflow).not.toContain('bun install');
    expect(workflow).not.toContain('CiEphemeralPass');
    expect(workflow).not.toContain("|| 'admin'");
    expect(workflow).not.toContain('SEED_ADMIN_USERNAME: admin');
    expect(workflow).toContain("SEED_ADMIN_USERNAME cannot be predictable default");

    const dockerfile = readRepoFile('Dockerfile');
    expect(dockerfile).toContain('COPY package.json package-lock.json ./');
    expect(dockerfile).toContain('npm ci --no-audit --no-fund');
    expect(dockerfile).toContain('npm prune --omit=dev');
    expect(dockerfile).toContain('/app/src/shared ./src/shared');
    expect(dockerfile).not.toContain('bun.lock');
  });

  it('contains zero predictable admin defaults or leaked owner emails across env templates and seed config (SEC-002 / SEC-003)', () => {
    expect(fs.existsSync(path.resolve(process.cwd(), '.env.example'))).toBe(true);
    const envFiles = ['.env.example', '.env.dev.example', '.env.stage.example', '.env.prod.example'].filter((file) =>
      fs.existsSync(path.resolve(process.cwd(), file))
    );
    for (const file of envFiles) {
      const content = readRepoFile(file);
      expect(content).not.toMatch(/^SEED_ADMIN_USERNAME=admin$/m);
      expect(content).not.toContain('admin@54321');
      expect(content).not.toContain('tmkuaewelfarecommunityadmin@gmail.com');
      expect(content).toContain('SESSION_SECRET=');
      expect(content).toContain('BOOTSTRAP_SETUP_TOKEN=');
      expect(content).toContain('PASSWORD_RESET_WEBHOOK_SECRET=');
    }

    const workflow = readRepoFile('.github/workflows/deploy-pipeline.yml');
    expect(workflow).toContain('APP_ENV=dev,REQUIRE_SESSION_SECRET=true');
    expect(workflow).toContain('APP_ENV=stage,REQUIRE_SESSION_SECRET=true');
    expect(workflow).toContain('APP_ENV=prod,REQUIRE_SESSION_SECRET=true');

    expect(isPredictableAdminUsername('admin')).toBe(true);
    expect(isPredictableAdminUsername('ROOT')).toBe(true);
    expect(isPredictableAdminUsername('administrator')).toBe(true);
    expect(isPredictableAdminUsername('tmk_council_lead')).toBe(false);

    const origUser = process.env.SEED_ADMIN_USERNAME;
    const origEmail = process.env.SEED_ADMIN_EMAIL;
    try {
      delete process.env.SEED_ADMIN_USERNAME;
      delete process.env.SEED_ADMIN_EMAIL;
      expect(getConfiguredAdminUsername()).toBe('');
      expect(getInitialOwnerEmail()).toBe('');
    } finally {
      if (origUser === undefined) delete process.env.SEED_ADMIN_USERNAME;
      else process.env.SEED_ADMIN_USERNAME = origUser;
      if (origEmail === undefined) delete process.env.SEED_ADMIN_EMAIL;
      else process.env.SEED_ADMIN_EMAIL = origEmail;
    }
  });

  it('enforces least-privilege initial role assignment and fail-closed deploy-db verification (SEC-002 / SEC-004)', () => {
    const seedSrc = readRepoFile('src/server/seed.ts');
    expect(seedSrc).toContain("const bootstrapRoleCodes = ['admin', 'member'];");
    expect(seedSrc).not.toContain("console.warn('SEED_ADMIN_USERNAME not");

    const deployDbSrc = readRepoFile('scripts/deploy-db.ts');
    expect(deployDbSrc).toContain('SEED_ADMIN_USERNAME must be explicitly configured');
    expect(deployDbSrc).toContain('isPredictableAdminUsername');
    expect(deployDbSrc).toContain("const requiredBootstrapRoles = ['admin', 'member'];");
    expect(deployDbSrc).toContain('grantRuntimePrivileges');
  });

  it('enforces production CSP hardening, Sec-Fetch-Site guard, and non-wildcard CORS (SEC-010)', () => {
    const serverSrc = readRepoFile('server.ts');
    expect(serverSrc).toContain("form-action 'self'");
    expect(serverSrc).toContain("frame-ancestors 'none'");
    expect(serverSrc).toContain("req.headers['sec-fetch-site'] === 'cross-site'");
    expect(serverSrc).toContain('https://accounts.google.com');
    expect(serverSrc).not.toContain('firebaseio.com');
    expect(serverSrc).not.toContain("Access-Control-Allow-Origin: '*'");

    const pkg = readRepoFile('package.json');
    expect(pkg).toContain('"google-auth-library"');
    expect(pkg).not.toContain('"firebase"');
    expect(pkg).not.toContain('"firebase-admin"');
  });

  it('verifies routes implement atomic reset, webhook HMAC signing, session revocation, and attachment oracle protection (SEC-005 / SEC-006 / SEC-007 / SEC-008)', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    expect(routesSrc).toContain('X-VWCF-Signature');
    expect(routesSrc).toContain('password_reset_delivery_failed');
    expect(routesSrc).toContain("'/auth/google'");
    expect(routesSrc).toContain('authenticateGoogleCredential');
    expect(routesSrc).toContain('tokenVersion: sql`${userAccounts.tokenVersion} + 1`');
    expect(routesSrc).toContain('setup-admin:global');
    expect(routesSrc).toContain('x-bootstrap-token');
    // Role update bumps tokenVersion
    expect(routesSrc).toContain("action: 'roles_updated'");
    // Unprivileged attachment miss returns 403 without leaking existence
    expect(routesSrc).toContain('if (!att) {\n        if (!isPrivileged) {');
    // Financial routes enforce distributed rate limits
    expect(routesSrc).toContain('pay-submit:');
    expect(routesSrc).toContain('pay-approve:');
    expect(routesSrc).toContain('asst-submit:');
    expect(routesSrc).toContain('asst-vote:');
    expect(routesSrc).toContain('asst-payout:');
    expect(routesSrc).toContain('treasury-txn:');
    expect(routesSrc).toContain('uae-settle:');
  });

  it('preserves all 13 financial integrity & immutable ledger/audit invariants', async () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const ledgerSrc = readRepoFile('src/server/ledger.ts');
    const auditSrc = readRepoFile('src/server/audit.ts');

    // 1. Ledger entries immutable (reversals only) & no DELETE/UPDATE on ledger_entries
    expect(routesSrc).not.toMatch(/\.delete\(ledgerEntries\)/);
    expect(routesSrc).not.toMatch(/\.update\(ledgerEntries\)/);
    // 2. Debits == Credits enforced in postBalancedTransaction
    const stubTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    } as any;
    await expect(
      postBalancedTransaction(stubTx, {
        transactionType: 'inflow',
        transactionDate: '2026-12-01',
        referenceType: 'treasury_manual',
        description: 'Unbalanced rejection check',
        idempotencyKey: 'check-unbalanced',
        lines: [
          {
            accountCode: '1010',
            side: 'debit',
            transactionAmountMinor: toMinorUnits(100),
            functionalAmountInrMinor: toMinorUnits(100),
            exchangeRateToInr: 1,
          },
          {
            accountCode: '4010',
            side: 'credit',
            transactionAmountMinor: toMinorUnits(90),
            functionalAmountInrMinor: toMinorUnits(90),
            exchangeRateToInr: 1,
          },
        ],
      })
    ).rejects.toThrow(/Unbalanced journal entry/i);

    // 3-7: Contribution submission stays pending without posting; duplicates rejected; approval atomic & SoD
    expect(routesSrc).toContain("status: 'pending'");
    expect(routesSrc).toContain("code: 'POTENTIAL_DUPLICATE'");
    expect(routesSrc).toContain('SELECT * FROM payment_submissions WHERE id = ${submissionId} FOR UPDATE');
    expect(routesSrc).toContain('SELECT * FROM assistance_requests WHERE id = ${requestId} FOR UPDATE');
    expect(routesSrc).toContain("action: 'payment_self_approval_blocked'");
    expect(routesSrc).toContain("action: 'assistance_self_approval_blocked'");

    // 8-10: UAE settlement credits asset 1030 (never income 4010/4020), preserves INR/AED separation & charge currencies
    expect(routesSrc).toContain("accountCode: '1030'");
    expect(routesSrc).toContain("accountCode: '5030'");
    expect(routesSrc).toContain('getAccountBalances(db');
    expect(routesSrc).toContain('getAccountBalances(tx)');
    expect(ledgerSrc).toContain('functionalAmountInr');
    expect(getAccountBalances).toBeTypeOf('function');

    // 11-13: Reversals auditable, audit committed inside tx, and audit_logs cannot be updated/deleted via routes
    expect(routesSrc).toContain("action: 'transaction_reversed'");
    expect(routesSrc).not.toMatch(/\.delete\(auditLogs\)/);
    expect(routesSrc).not.toMatch(/\.update\(auditLogs\)/);
    expect(auditSrc).toContain('recordAudit');
  });

  it('enforces committee treasury exclusion, member-only dues scope, notifications, request-number tracking, and voice note CSP', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const serverSrc = readRepoFile('server.ts');
    const appSrc = readRepoFile('src/App.tsx');
    const dashboardSrc = readRepoFile('src/features/dashboard/DashboardView.tsx');
    const authPortalSrc = readRepoFile('src/features/auth/AuthPortal.tsx');

    // Committee members strictly excluded from treasury endpoints, settlement attachments, and UI
    expect(routesSrc).toContain("'/treasury/overview',\n    requireAuth,\n    requireRole('admin', 'treasurer', 'auditor')");
    expect(routesSrc).toContain("if (att.entityType === 'settlement') {\n        isAuthorized = canViewTreasury");
    expect(appSrc).not.toContain('canViewTreasury = isAdmin || isTreasurer || isAuditor || isCommittee');
    expect(dashboardSrc).not.toContain("r === 'committee_member'");

    // Notifications & Member details endpoints exist with role and ownership protections
    expect(routesSrc).toContain("'/notifications'");
    expect(routesSrc).toContain("'/notifications/:id/read'");
    expect(routesSrc).toContain("'/members/:id/details'");
    expect(routesSrc).toContain("eq(notifications.recipientUserId, auth.userAccountId)");

    // Dues generation strictly scoped to 'member' role
    expect(routesSrc).toContain("eq(roles.code, 'member')");

    // Public assistance uses requestNumber only (no trackingToken leak)
    expect(authPortalSrc).not.toContain('Private Tracking Token');

    // Voice recording & playback CSP / Permissions-Policy
    expect(serverSrc).toContain('microphone=(self)');
    expect(serverSrc).toContain("media-src 'self' blob:");
  });

  it('enforces non-contributor exclusions, payment handover notifications, admin edits/bulk-approval, prioritized alerts, and treasurer payout push', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const authPortalSrc = readRepoFile('src/features/auth/AuthPortal.tsx');
    const membersViewSrc = readRepoFile('src/features/members/MembersView.tsx');
    const contribViewSrc = readRepoFile('src/features/contributions/ContributionsView.tsx');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');
    const appSrc = readRepoFile('src/App.tsx');

    // Non-contributor exclusion from dues and analytics
    expect(routesSrc).toContain("'non_contributor'");
    expect(routesSrc).toContain("isNonContributor: isOwnNonContributor");
    expect(membersViewSrc).toContain("mFreq !== 'non_contributor'");

    // Self-payment recipient directory + collection notification + bulk admin approval
    expect(routesSrc).toContain("'/contributions/recipients'");
    expect(routesSrc).toContain("'payment_collection_assigned'");
    expect(routesSrc).toContain("'/contributions/payments/approve-all'");
    expect(contribViewSrc).toContain('paid-to-select');
    expect(contribViewSrc).toContain('other-member-select');

    // Prioritized unread assistance notifications + Web Push endpoints + Treasurer payout alerts
    expect(routesSrc).toContain("WHEN ${notifications.isRead} = false AND ${notifications.entityType} = 'assistance_request' THEN 0");
    expect(routesSrc).toContain("'/push/vapid-public-key'");
    expect(routesSrc).toContain("'/push/subscribe'");
    expect(routesSrc).toContain("'/push/unsubscribe'");
    expect(routesSrc).toContain('assistance_payout_ready');
    expect(routesSrc).toContain('all_payouts_completed');
    expect(appSrc).toContain("r === 'treasurer'");
    expect(fs.existsSync(path.resolve(process.cwd(), 'public/sw-push.js'))).toBe(true);

    // Admin & committee member edit assistance request endpoint + modal
    expect(routesSrc).toContain("'/assistance/:id',\n    requireAuth,\n    requireRole('admin', 'committee_member'),\n    requireSsoForPrivileged");
    expect(assistanceViewSrc).toContain('openEditAssistanceModal');
    expect(assistanceViewSrc).toContain("canEditRequests && isSso && item.status !== 'cancelled'");
    expect(assistanceViewSrc).toContain('VoiceRecorderField');

    // Admin or committee member urgent request selection + voice explanation attachment
    expect(routesSrc).toContain("isAdminOrCommittee && body.requestType === 'emergency' ? 'emergency' : 'normal'");
    expect(routesSrc).toContain('Only administrators or committee members can attach voice explanations to assistance requests.');

    // Public assistance forces normal request type and enforces <= admin-defined limit
    expect(routesSrc).toContain("const requestType = 'normal' as const;");
    expect(routesSrc).toContain('if (amountNum > maxPublicAssistanceInr)');
    expect(authPortalSrc).toContain('parsedAmount > maxPublicAssistanceInr');

    // Public assistance dedicated confirmation state hides form cleanly
    expect(authPortalSrc).toContain('public-assistance-confirmation');

    // Super Admin exclusive reservation, role UI exclusion, and modification lock
    const seedSrc = readRepoFile('src/server/seed.ts');
    const authSrc = readRepoFile('src/server/auth.ts');
    const rolesSrc = readRepoFile('src/shared/roles.ts');
    expect(seedSrc).not.toContain('tmkuaewelfarecommunityadmin@gmail.com');
    expect(seedSrc).toContain("process.env.SEED_SUPER_ADMIN_EMAIL || ''");
    expect(authSrc).toContain("r === 'super_admin' && allowedRoles.includes('admin')");
    expect(authSrc).not.toContain('!isSuperAdmin');
    expect(routesSrc).not.toContain('INITIAL_SUPER_ADMIN_EMAIL');
    expect(routesSrc).toContain('validateSuperAdminMutation(');
    expect(rolesSrc).toContain('Forbidden: Super Admin user can only be modified by themselves.');
    expect(rolesSrc).toContain('Forbidden: Super Admin user roles cannot be modified by another user.');
    expect(rolesSrc).toContain('Forbidden: The Super Admin role cannot be assigned to any user.');
    expect(membersViewSrc).not.toContain("ALL_ROLE_CODES = ['super_admin'");

    // Simple <YEAR><MONTH><DATE><sixdigitsequencenumber> tracking
    expect(routesSrc).toContain('generateNextAssistanceRequestNumber');
    expect(authPortalSrc).toContain('track-date-input');
    expect(authPortalSrc).toContain('track-sequence-input');

    // Production schema push ensures super_admin role exists in roles table & revokes mutation on append-only tables
    const pkgJson = readRepoFile('package.json');
    const deployDbSrc = readRepoFile('scripts/deploy-db.ts');
    const googleAuthSrc = readRepoFile('src/lib/google-auth.ts');
    const serverSrc = readRepoFile('server.ts');
    const pushSrc = readRepoFile('src/server/push.ts');
    const swPushSrc = readRepoFile('public/sw-push.js');
    const gcsSrc = readRepoFile('src/server/gcs.ts');
    expect(pkgJson).toContain('"db:push": "drizzle-kit push --config=src/db/drizzle.config.ts && tsx src/db/seed.ts"');
    expect(deployDbSrc).toContain('verifySystemRoles');
    expect(deployDbSrc).toContain("'super_admin'");
    expect(deployDbSrc).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs');
    expect(deployDbSrc).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.ledger_entries');
    expect(deployDbSrc).toContain('GRANT UPDATE (status) ON TABLE public.fund_transactions');
    expect(googleAuthSrc).not.toContain('187598253016-r6fd7vkljnh9k3564ia26h60lbf31bq3.apps.googleusercontent.com');
    expect(serverSrc).toContain("limit: '100kb'");
    expect(serverSrc).toContain("limit: '5mb'");
    expect(pushSrc).toContain('ALLOWED_PUSH_EXACT_HOSTS');
    expect(swPushSrc).toContain('sanitizeNotificationUrl');
    expect(gcsSrc).toContain('validateGcsObjectKey');

    // User profile pictures exposed in member details & assistance votes and rendered in WhatsApp poll UI
    expect(routesSrc).toContain('avatarUrl: userAccounts.avatarDataUrl');
    expect(routesSrc).toContain('memberAvatarUrl: userAccounts.avatarDataUrl');
    expect(membersViewSrc).toContain('member-details-avatar');
    expect(assistanceViewSrc).toContain('poll-option-approved-');
    expect(assistanceViewSrc).toContain('view-votes-btn-');
    expect(assistanceViewSrc).toContain('whatsapp-poll-details-modal');
  });

  it('enforces Third-Round security remediation safeguards (R3-001 through R3-011)', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const pkgSrc = readRepoFile('package.json');
    const ledgerSrc = readRepoFile('src/server/ledger.ts');
    const auditSrc = readRepoFile('src/server/audit.ts');
    const cryptoSrc = readRepoFile('src/server/crypto.ts');

    // R3-001: Bulk approval skips self-submitted pending payments with audit log
    expect(routesSrc).toContain('skippedSelfSubmitted');
    expect(routesSrc).toContain('Separation of duties violation in bulk approval');

    // R3-002: Payout enforces parity with approved amount & currency + server-derived idempotency key
    expect(routesSrc).toContain('const idempotencyKey = `asst-payout-${requestId}`;');
    expect(routesSrc).toContain('must match approved request currency');
    expect(routesSrc).toContain('must match approved request amount');

    // R3-003: Vote decision must strictly be 'approved' or 'rejected'
    expect(routesSrc).toContain("if (rawDecision !== 'approved' && rawDecision !== 'rejected')");

    // R3-004: Settlement enforces finite bounds, advisory lock, 23505->409, and server-derived idempotency key
    expect(routesSrc).toContain('const idempotencyKey = `uae-settle-${month}`;');
    expect(routesSrc).toContain('pg_advisory_xact_lock(hashtext(');
    expect(routesSrc).toContain("if (pgCode === '23505')");
    expect(routesSrc).toContain('must be a finite number between 0 and 10,000,000.');

    // R3-005: Committee vote voice deletion requires SSO and masks unexpected 500 errors
    expect(routesSrc).toContain("att.entityType === 'assistance_approval' && auth.authMethod !== 'sso'");
    expect(routesSrc).toContain("console.error('Delete voice recording error:', error);");

    // R3-006: Outbound password reset webhook forbids HTTP redirects
    expect(routesSrc).toContain("redirect: 'error'");

    // R3-007: GCS upload rollback cleanup & post-commit deletion queue
    expect(routesSrc).toContain('uploadedKeysTracker?: string[]');
    expect(routesSrc).toContain('replacedVoiceStorageKeys');
    expect(routesSrc).toContain('deletedVoiceStorageKeys');

    // R3-008: Case-insensitive expanded audit redaction
    expect(auditSrc).toContain('SENSITIVE_KEYS.has(k.toLowerCase())');
    expect(auditSrc).toContain("'webhooksecret'");
    expect(auditSrc).toContain("'vapidprivatekey'");
    expect(auditSrc).toContain("'signedurl'");

    // R3-009: 256-bit CSPRNG password reset tokens
    expect(cryptoSrc).toContain('export function generateSecureResetToken');
    expect(cryptoSrc).toContain('crypto.randomBytes(32)');
    expect(routesSrc).toContain("generateSecureResetToken('RST')");

    // R3-010: Unused @google/genai removed from runtime dependencies
    expect(pkgSrc).not.toContain('"@google/genai"');

    // R3-011: Rate limits on notifications/push + exact decimal string parsing in ledger
    expect(routesSrc).toContain('notif-list:');
    expect(routesSrc).toContain('notif-read-all:');
    expect(routesSrc).toContain('notif-read:');
    expect(routesSrc).toContain('push-vapid:');
    expect(routesSrc).toContain('push-sub:');
    expect(routesSrc).toContain('push-unsub:');
    expect(ledgerSrc).toContain('decimalStringToMinorUnits(row.total)');
  });
});

import 'dotenv/config';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { db, pool } from '../src/db/index.ts';
import { memberRoles, members, roles, userAccounts } from '../src/db/schema.ts';
import {
  SYSTEM_ROLES,
  ensureReferenceData,
  getConfiguredAdminUsername,
  getInitialOwnerEmail,
  getInitialSuperAdminEmail,
  isPredictableAdminUsername,
} from '../src/server/seed.ts';

function quotePgIdentifier(identifier: string): string {
  if (!identifier || identifier.includes('\0')) {
    throw new Error('Invalid PostgreSQL role identifier.');
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

function formatPgErrorDetails(err: unknown): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const rec = current as Record<string, unknown>;
    const prefix = depth === 0 ? '' : `cause${depth}_`;
    if (typeof rec.message === 'string') details[`${prefix}message`] = rec.message;
    if (typeof rec.code === 'string') details[`${prefix}code`] = rec.code;
    if (typeof rec.detail === 'string') details[`${prefix}detail`] = rec.detail;
    if (typeof rec.hint === 'string') details[`${prefix}hint`] = rec.hint;
    if (typeof rec.severity === 'string') details[`${prefix}severity`] = rec.severity;
    current = rec.cause;
  }
  return details;
}

function runSchemaPush(): void {
  const localBin = path.resolve(
    process.cwd(),
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'drizzle-kit.cmd' : 'drizzle-kit'
  );
  const cmd = fs.existsSync(localBin) ? localBin : 'npx';
  const args = fs.existsSync(localBin)
    ? ['push', '--config=src/db/drizzle.config.ts', '--force']
    : ['drizzle-kit', 'push', '--config=src/db/drizzle.config.ts', '--force'];

  console.log('[db:deploy] Applying Drizzle schema to PostgreSQL...');
  execFileSync(cmd, args, {
    stdio: 'inherit',
    env: process.env,
  });
}

async function grantRuntimePrivileges(): Promise<void> {
  if (process.env.DATABASE_URL) return;
  const sqlUser = (process.env.SQL_USER || '').trim();
  const sqlAdminUser = (process.env.SQL_ADMIN_USER || '').trim();
  const sqlAdminPassword = process.env.SQL_ADMIN_PASSWORD || '';
  const host = process.env.SQL_HOST;
  const database = process.env.SQL_DB_NAME;

  if (!sqlUser || !sqlAdminUser || !sqlAdminPassword || sqlUser === sqlAdminUser) {
    return;
  }

  const isUnixSocket = Boolean(host && host.startsWith('/'));
  const ssl =
    process.env.SQL_SSL === 'true'
      ? { rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED === 'true' }
      : undefined;

  const adminPool = new Pool({
    host,
    port: isUnixSocket ? undefined : Number(process.env.SQL_PORT) || 5432,
    user: sqlAdminUser,
    password: sqlAdminPassword,
    database,
    ssl,
    max: 2,
    connectionTimeoutMillis: 15000,
  });

  const quotedUser = quotePgIdentifier(sqlUser);
  console.log(`[db:deploy] Ensuring runtime privileges for ${sqlUser} on schema public...`);

  try {
    try {
      await adminPool.query(`GRANT USAGE ON SCHEMA public TO ${quotedUser}`);
    } catch (schemaErr) {
      // PG 15+ defaults schema public usage to PUBLIC; only superuser/owner can alter schema ACL directly.
      console.warn(
        '[db:deploy] Skipping explicit GRANT USAGE ON SCHEMA public:',
        JSON.stringify(formatPgErrorDetails(schemaErr))
      );
    }
    await adminPool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${quotedUser}`
    );
    await adminPool.query(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${quotedUser}`
    );
    await adminPool.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${quotedUser}`
    );
    await adminPool.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${quotedUser}`
    );
    // Enforce immutability for append-only audit & ledger tables while allowing reversal status updates on fund_transactions
    await adminPool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.audit_logs') IS NOT NULL THEN
          EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM %I', '${sqlUser.replace(/'/g, "''")}');
        END IF;
        IF to_regclass('public.ledger_entries') IS NOT NULL THEN
          EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.ledger_entries FROM %I', '${sqlUser.replace(/'/g, "''")}');
        END IF;
        IF to_regclass('public.fund_transactions') IS NOT NULL THEN
          EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.fund_transactions FROM %I', '${sqlUser.replace(/'/g, "''")}');
          EXECUTE format('GRANT UPDATE (status) ON TABLE public.fund_transactions TO %I', '${sqlUser.replace(/'/g, "''")}');
        END IF;
      END $$;
    `);
  } finally {
    await adminPool.end();
  }
}

async function verifyDefaultAdmin(): Promise<void> {
  const adminUsername = getConfiguredAdminUsername();
  const ownerEmail = getInitialOwnerEmail();
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase();

  if (!adminUsername) {
    throw new Error(
      'Bootstrap configuration error: SEED_ADMIN_USERNAME must be explicitly configured before running db:deploy.'
    );
  }
  if ((appEnv === 'prod' || appEnv === 'stage') && isPredictableAdminUsername(adminUsername)) {
    throw new Error(
      `Bootstrap configuration error: SEED_ADMIN_USERNAME ("${adminUsername}") is disallowed in ${appEnv}.`
    );
  }

  const accountCondition = ownerEmail
    ? sql`LOWER(${userAccounts.username}) = ${adminUsername} OR LOWER(${userAccounts.recoveryEmail}) = ${ownerEmail}`
    : sql`LOWER(${userAccounts.username}) = ${adminUsername}`;

  const [account] = await db.select().from(userAccounts).where(accountCondition).limit(1);

  if (!account) {
    throw new Error(
      `Verification failed: configured admin account (${adminUsername}) was not created.`
    );
  }
  if (account.status !== 'active') {
    throw new Error(
      `Verification failed: admin account (${account.username}) status is '${account.status}', expected 'active'.`
    );
  }
  if (!account.passwordHash && !account.recoveryEmail) {
    throw new Error(
      `Verification failed: admin account (${account.username}) has neither passwordHash nor recoveryEmail configured. Set SEED_ADMIN_PASSWORD or SEED_ADMIN_EMAIL.`
    );
  }
  if (!account.memberId) {
    throw new Error(
      `Verification failed: admin account (${account.username}) is not linked to a member record.`
    );
  }

  const [member] = await db
    .select()
    .from(members)
    .where(eq(members.id, account.memberId))
    .limit(1);

  if (!member || member.status !== 'active') {
    throw new Error(
      `Verification failed: linked admin member record (${account.memberId}) is missing or inactive.`
    );
  }

  const assignedRows = await db
    .select({ code: roles.code })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(eq(memberRoles.memberId, member.id));

  const assignedCodes = assignedRows.map((r) => r.code).sort();
  const requiredBootstrapRoles = ['admin', 'member'];
  const superAdminEmail = getInitialSuperAdminEmail();
  if (
    superAdminEmail &&
    (ownerEmail === superAdminEmail ||
      account.recoveryEmail?.trim().toLowerCase() === superAdminEmail ||
      member.email?.trim().toLowerCase() === superAdminEmail)
  ) {
    requiredBootstrapRoles.push('super_admin');
  }
  const missingRoles = requiredBootstrapRoles.filter(
    (code) => !assignedCodes.includes(code)
  );

  if (missingRoles.length > 0) {
    throw new Error(
      `Verification failed: admin member (${member.memberNumber}) is missing required roles: ${missingRoles.join(', ')}`
    );
  }

  console.log('[db:deploy] Default admin verification passed:', {
    env: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    username: account.username,
    hasRecoveryEmail: Boolean(account.recoveryEmail),
    memberNumber: member.memberNumber,
    status: account.status,
    hasPasswordHash: Boolean(account.passwordHash),
    roles: assignedCodes,
  });
}

async function main(): Promise<void> {
  const skipPush = process.argv.includes('--skip-push');
  const forceAdminPasswordReset =
    process.argv.includes('--force-password') ||
    process.env.SEED_ADMIN_FORCE_PASSWORD_RESET === 'true';

  if (!skipPush) {
    runSchemaPush();
  }

  await grantRuntimePrivileges();

  console.log('[db:deploy] Seeding reference data and ensuring default admin user...');
  await ensureReferenceData({ forceAdminPasswordReset });
  await verifySystemRoles();
  await verifyDefaultAdmin();
  console.log('[db:deploy] Deployment database bootstrap completed successfully.');
}

async function verifySystemRoles(): Promise<void> {
  const rows = await db.select({ code: roles.code }).from(roles);
  const presentCodes = new Set(rows.map((r) => r.code));
  const missingSystemRoles = SYSTEM_ROLES.map((r) => r.code).filter(
    (code) => !presentCodes.has(code)
  );
  if (missingSystemRoles.length > 0 || !presentCodes.has('super_admin')) {
    throw new Error(
      `Verification failed: missing system role(s) in roles table: ${missingSystemRoles.join(', ')}`
    );
  }
  console.log('[db:deploy] System roles verified in roles table:', Array.from(presentCodes).sort());
}

main()
  .catch((err) => {
    console.error('[db:deploy] Failed:', JSON.stringify(formatPgErrorDetails(err)));
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });

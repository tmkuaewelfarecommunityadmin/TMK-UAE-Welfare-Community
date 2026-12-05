import 'dotenv/config';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import { memberRoles, members, roles, userAccounts } from '../src/db/schema.ts';
import {
  ensureReferenceData,
  getConfiguredAdminUsername,
  getInitialOwnerEmail,
  isPredictableAdminUsername,
} from '../src/server/seed.ts';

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

  console.log('[db:deploy] Seeding reference data and ensuring default admin user...');
  await ensureReferenceData({ forceAdminPasswordReset });
  await verifyDefaultAdmin();
  console.log('[db:deploy] Deployment database bootstrap completed successfully.');
}

main()
  .catch((err) => {
    console.error('[db:deploy] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const ssl =
      process.env.SQL_SSL === 'true'
        ? { rejectUnauthorized: process.env.SQL_SSL_REJECT_UNAUTHORIZED === 'true' }
        : undefined;

    const host = process.env.SQL_HOST;
    const isUnixSocket = Boolean(host && host.startsWith('/'));

    global._postgresPool = process.env.DATABASE_URL
      ? new Pool({
          connectionString: process.env.DATABASE_URL,
          ssl,
          max: Number(process.env.SQL_POOL_MAX) || 3,
          connectionTimeoutMillis: 15000,
          idleTimeoutMillis: 30000,
        })
      : new Pool({
          host,
          port: isUnixSocket ? undefined : Number(process.env.SQL_PORT) || 5432,
          user: process.env.SQL_USER || process.env.SQL_ADMIN_USER,
          password: process.env.SQL_PASSWORD || process.env.SQL_ADMIN_PASSWORD,
          database: process.env.SQL_DB_NAME,
          ssl,
          max: Number(process.env.SQL_POOL_MAX) || 3,
          connectionTimeoutMillis: 15000,
          idleTimeoutMillis: 30000,
        });

    global._postgresPool.on('error', (err, client) => {
      console.warn('PostgreSQL idle client connection terminated unexpectedly:', err?.message || err);
      if (client && typeof client.release === 'function') {
        try {
          client.release(true);
        } catch {}
      }
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
export { pool };

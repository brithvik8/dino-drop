import { neon } from '@neondatabase/serverless';

let cachedSql: ReturnType<typeof neon> | null = null;
let rateLimitTableChecked = false;

export function getSql() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is not configured.');
  }
  if (!cachedSql) {
    cachedSql = neon(databaseUrl);
  }
  return cachedSql;
}

export async function ensureRateLimitTable() {
  if (rateLimitTableChecked) return;
  const sql = getSql();
  await sql`
    CREATE TABLE IF NOT EXISTS public.rate_limits (
      key text PRIMARY KEY,
      count integer NOT NULL DEFAULT 1,
      reset_at timestamptz NOT NULL
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS rate_limits_reset_at_idx
      ON public.rate_limits (reset_at)
  `;
  rateLimitTableChecked = true;
}

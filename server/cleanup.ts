import { getSql } from './db.js';
import { deleteStorageObject, deleteStorageObjects } from './storage.js';

let lastCleanupAt = 0;
const CLEANUP_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes

export interface CleanupResult {
  deletedFiles: number;
  deletedStorageObjects: number;
  deletedRateLimits: number;
}

export async function cleanupExpiredFiles(options?: {
  force?: boolean;
  limit?: number;
}): Promise<CleanupResult> {
  const now = Date.now();
  if (!options?.force && now - lastCleanupAt < CLEANUP_THROTTLE_MS) {
    return { deletedFiles: 0, deletedStorageObjects: 0, deletedRateLimits: 0 };
  }
  lastCleanupAt = now;

  const sql = getSql();
  const limit = options?.limit ?? 100;

  // Delete files past 24h expiration AND stale abandoned pending uploads older than 1 hour
  const expiredRows = (await sql`
    SELECT id, storage_path
    FROM public.shared_files
    WHERE expires_at <= now()
       OR (status = 'pending' AND created_at <= now() - interval '1 hour')
    ORDER BY expires_at ASC
    LIMIT ${limit}
  `) as Array<{ id: string; storage_path: string }>;

  let deletedStorageObjects = 0;
  let deletedFiles = 0;

  if (expiredRows.length > 0) {
    const keys = expiredRows.map((r) => r.storage_path).filter(Boolean);
    if (keys.length > 0) {
      await deleteStorageObjects(keys);
      deletedStorageObjects = keys.length;
    }

    const ids = expiredRows.map((r) => r.id);
    const deleted = (await sql`
      DELETE FROM public.shared_files
      WHERE id = ANY(${ids}::uuid[])
      RETURNING id
    `) as Array<{ id: string }>;
    deletedFiles = deleted.length;
  }

  let deletedRateLimits = 0;
  try {
    const rl = (await sql`
      DELETE FROM public.rate_limits
      WHERE reset_at <= now() - interval '1 hour'
      RETURNING key
    `) as Array<{ key: string }>;
    deletedRateLimits = rl.length;
  } catch {
    // Rate limit table may not exist yet on first run
  }

  return { deletedFiles, deletedStorageObjects, deletedRateLimits };
}

export async function purgeSingleFileRecord(id: string, storagePath: string): Promise<void> {
  const sql = getSql();
  try {
    if (storagePath) {
      await deleteStorageObject(storagePath);
    }
  } catch {
    // Ignore missing object in storage so DB cleanup still proceeds
  }
  await sql`
    DELETE FROM public.shared_files
    WHERE id = ${id}::uuid
  `;
}
